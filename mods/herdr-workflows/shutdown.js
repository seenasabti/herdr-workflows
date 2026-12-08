import { spaces, panes, terminals } from "herdr";
import { MAX_PARALLEL_STEPS } from "./graph.js";
import { statusIs } from "./status.js";
import { json, message, absent, machineOf, parentOf, machineTerminals } from "./core.js";
import { workflowLabel } from "./identity.js";

// Runner methods that stop a step's agent and every helper it started.
export const shutdown = {
  // A launch interrupted before Herdr returned its terminal still left a tab
  // with the step's unique name. Record that tab's terminal on the step.
  adoptStepTab(run, step, fields = {}) {
    if (step.terminal || !step.tabName) return step;
    const tab = spaces().find(space => space.id === run.space)?.tabs.find(tab => tab.name === step.tabName);
    const pane = tab && panes().find(p => p.tab === tab.id && p.terminal);
    if (!pane) return step;
    this.update(run.id, step.id, { terminal: pane.terminal, tab: tab.id, launchUnresolved: false, ...fields });
    return this.get(run.id).steps.find(s => s.id === step.id);
  },
  cancel(id, cx) {
    const r = this.get(id);
    if (!r) return;
    this.update(id, null, { cancelled: true, paused: false, cancelError: null });
    for (const s of r.steps) if (s.status === "queued") this.update(id, s.id, { status: "cancelled", detail: "Cancelled before launch" });
    if (this.cancelBusy.has(id)) return;
    this.cancelBusy.add(id);
    cx.spawn(async cx => {
      try {
        const steps = this.get(id).steps.filter(s => s.terminal || s.launchPending || s.launchUnresolved || statusIs(s.status, "working") || ["failed", "timeout"].includes(s.status));
        const stop = async s => {
          const completed = s.status === "complete";
          if (!completed) this.update(id, s.id, { status: "cancelling" });
          if (!s.terminal && s.launchPending) { this.update(id, s.id, { detail: "Waiting for the starting tab so its agents can be stopped." }); return; }
          await this.stopStepAgents(r, s);
          const current = this.get(id)?.steps.find(step => step.id === s.id);
          if (current && !completed) this.update(id, s.id, { status: "cancelled", detail: "Cancelled", fileBaseline: null });
        };
        // Stop live branches first. Long workflows can also have many finished tabs.
        steps.sort((a, b) => Number(a.status === "complete") - Number(b.status === "complete"));
        const errors = [];
        for (let i = 0; i < steps.length; i += MAX_PARALLEL_STEPS) {
          const stopped = await Promise.allSettled(steps.slice(i, i + MAX_PARALLEL_STEPS).map(stop));
          for (const result of stopped) if (result.status === "rejected") errors.push(message(result.reason));
        }
        if (errors.length) throw new Error(errors.join("; "));
      } catch (e) { this.update(id, null, { cancelError: `Could not stop agent: ${message(e)}. Open its tab and stop it manually, then Cancel again.` }); }
      finally { this.cancelBusy.delete(id); cx.notify(); }
    });
  },
  async stopStepAgents(run, original) {
    let step = this.get(run.id)?.steps.find(s => s.id === original.id);
    if (!step || step.attempt !== original.attempt) return;
    step = this.adoptStepTab(run, step);
    if (!step.terminal) {
      if (step.launchPending || step.launchUnresolved) throw new Error("The previous launch is unresolved. Inspect its tab before retrying shutdown.");
      return;
    }
    const root = step.terminal, machine = machineOf(root) ?? run.machine ?? null;
    const targets = new Map((step.stopTargets ?? []).map(t => [t.address, t]));
    if (!targets.has(root)) targets.set(root, { address: root });
    const owned = terminal => {
      const labels = terminal.labels ?? {};
      if (workflowLabel(labels, "run") && workflowLabel(labels, "run") !== run.id
          || workflowLabel(labels, "workflow") && workflowLabel(labels, "workflow") !== run.workflow
          || workflowLabel(labels, "step") && workflowLabel(labels, "step") !== step.id
          || workflowLabel(labels, "attempt") != null && String(workflowLabel(labels, "attempt")) !== String(step.attempt)) {
        throw new Error(`Agent ${terminal.address ?? root} no longer belongs to this attempt; it was left untouched.`);
      }
    };
    // Verify the root before adopting its descendants, including after a failed stop.
    try { owned(await json("hc", ["get", root], 3000)); } catch (e) { if (!absent(e)) throw e; }
    const expand = snapshot => {
      let added = true;
      while (added) {
        added = false;
        for (const terminal of snapshot) {
          const parent = parentOf(terminal);
          if (terminal.address && parent && targets.has(parent) && !targets.has(terminal.address)) {
            targets.set(terminal.address, { address: terminal.address, parent, created: terminal.created_ms }); added = true;
          }
        }
      }
      this.update(run.id, step.id, { stopTargets: [...targets.values()] });
    };
    let snapshot = terminals(), discoveryError;
    try { snapshot = [...snapshot, ...await machineTerminals(machine)]; } catch (e) { discoveryError = e; }
    expand(snapshot);
    // A final discovery catches children spawned while their parents were stopping.
    for (let pass = 0; pass < 3; pass++) {
      const results = await Promise.allSettled([...targets.values()].map(async target => {
        let terminal;
        try { terminal = await json("hc", ["get", target.address], 3000); } catch (e) { if (absent(e)) return; throw e; }
        owned(terminal);
        if (target.parent && (parentOf({ ...terminal, address: target.address }) !== target.parent || target.created != null && terminal.created_ms !== target.created)) {
          throw new Error(`Agent ${target.address} changed ownership; it was left untouched.`);
        }
        if (!["live", "finished"].includes(terminal.state)) throw new Error(`Could not verify agent ${target.address}.`);
        if (terminal.state !== "finished") { try { await json("hc", ["kill", target.address], 6000); } catch (e) { if (!absent(e) && !/finished/i.test(message(e))) throw e; } }
        try {
          const stopped = await json("hc", ["get", target.address], 3000);
          if (stopped.state !== "finished") throw new Error(`Agent ${target.address} is still live.`);
        } catch (e) { if (!absent(e)) throw e; }
      }));
      const errors = results.filter(result => result.status === "rejected").map(result => message(result.reason));
      if (errors.length) throw new Error(errors.join("; "));
      if (discoveryError) throw new Error(`Could not verify child-agent shutdown: ${message(discoveryError)}`);
      const current = await machineTerminals(machine); expand(current);
      if (!current.some(t => targets.has(t.address) && t.state !== "finished")) return;
    }
    throw new Error("Child agents are still starting or stopping. Retry shutdown before continuing.");
  },
};
