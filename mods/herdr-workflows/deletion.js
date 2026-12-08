import { checking, shared, setShared, terminals, machines } from "herdr";
import { RUNS, LIBRARY, DRAFT, DELETIONS } from "./keys.js";
import { json, message, absent, machineOf, parentOf, machineTerminals } from "./core.js";
import { OWNERSHIP, artifactLocations, pendingArtifactWrites, removeArtifactNotes, removeCreationRequests } from "./artifacts.js";
import { label, workflowLabel } from "./identity.js";

async function discoverDeletionChildren(targets) {
  const machines = new Set(Object.keys(targets).map(machineOf));
  if (!machines.size) return false;
  const snapshot = (await Promise.all([...machines].map(machineTerminals))).flat();
  const initialSize = Object.keys(targets).length;
  let added;
  do {
    added = false;
    for (const t of snapshot) {
      const parent = parentOf(t);
      if (parent && targets[parent] && !targets[t.address]) {
        targets[t.address] = { address: t.address, parent, created: t.created_ms };
        added = true;
      }
    }
  } while (added);
  return Object.keys(targets).length !== initialSize;
}

// Runner methods that delete a workflow with its runs, agents and saved notes.
export const deletion = {
  deletion(id) { return (shared(DELETIONS) ?? {})[id]; },
  // A finished deletion keeps only what blocks the id from being saved or
  // created again and names it in the confirmation notice.
  completeDeletion(id) {
    const jobs = shared(DELETIONS) ?? {}, job = jobs[id] ?? {};
    jobs[id] = { id, name: job.name || "Workflow", state: "complete", detail: "Workflow, runs, agents and all their data deleted", finished: job.finished ?? Date.now(), updated: Date.now() };
    setShared(DELETIONS, jobs);
  },
  updateDeletion(id, patch) {
    const jobs = shared(DELETIONS) ?? {};
    if (jobs[id]?.state === "complete" && patch.state !== "complete") return jobs[id];
    jobs[id] = { ...jobs[id], ...patch, updated: Date.now() }; setShared(DELETIONS, jobs);
    return jobs[id];
  },
  deleteWorkflow(id, cx, name) {
    if (checking()) return;
    const old = this.deletion(id);
    if (old?.state === "complete" || old && old.state !== "failed") return;
    const runs = this.all().filter(r => r.workflow === id);
    const ownership = (shared(OWNERSHIP) ?? {})[id] ?? [];
    const definition = (shared(LIBRARY) ?? []).find(w => w.id === id);
    this.updateDeletion(id, { ...old, id, name: name || definition?.name || runs[0]?.name || "Workflow", state: "queued", error: null,
      owner: this.owner, lease: Date.now(), targets: old?.targets ?? {},
      machines: [...new Set([...(old?.machines ?? []), ...ownership.map(r => r.machine), ...runs.map(r => r.machine)])],
      runIds: [...new Set([...(old?.runIds ?? []), ...ownership.map(r => r.id), ...runs.map(r => r.id)])],
      artifactRoots: artifactLocations(old?.artifactRoots, [...ownership, ...runs]) });
    for (const r of runs) {
      r.cancelled = true; r.deleting = true;
      r.steps.forEach(s => {
        if (s.status === "queued" || s.status === "launching" && s.launchPending === false && !s.terminal && !s.launchUnresolved) s.status = "cancelled";
      }); this.save(r);
    }
    this.processDeletion(id, cx);
  },
  processDeletion(id, cx) {
    if (this.deleteBusy.has(id)) return;
    this.deleteBusy.add(id); this.updateDeletion(id, { state: "running", owner: this.owner, lease: Date.now() });
    cx.spawn(async cx => {
      try {
        const job = this.deletion(id), runs = this.all().filter(r => r.workflow === id);
        for (const on of job.machines ?? []) {
          if (on && !machines().some(m => m.name === on && m.layout === "ready")) throw new Error(`Machine ${on} is offline. Connect it to remove its workflow agents.`);
        }
        const runIds = [...new Set([...job.runIds, ...runs.map(r => r.id)])], targets = { ...job.targets };
        let artifactRoots = artifactLocations(job.artifactRoots, [...((shared(OWNERSHIP) ?? {})[id] ?? []), ...runs]);
        for (const r of runs) {
          r.cancelled = true; r.deleting = true; this.save(r);
          for (const original of r.steps) {
            const s = this.adoptStepTab(r, original, { launchPending: false });
            if (s.terminal) targets[s.terminal] = { ...targets[s.terminal], address: s.terminal, tab: s.tab, space: r.space };
          }
        }
        // Filter on Core labels, rather than names: also finds retired retry attempts
        // and agents from runs no longer present in the displayed history.
        for (const [key, value] of [["workflow", id], ...runIds.map(rid => ["run", rid])]) {
          const list = await json("hc", ["ls", "--all", "--label", `${label(key)}=${value}`]);
          if (!Array.isArray(list?.terminals)) throw new Error("Core did not return its agent list. Reconnect the machine and retry deletion.");
          for (const t of list.terminals) targets[t.address] = { ...targets[t.address], address: t.address, removed: false };
        }
        await discoverDeletionChildren(targets);
        this.updateDeletion(id, { targets, runIds });
        for (const target of Object.values(targets)) {
          if (target.removed) continue;
          let t;
          try { t = await json("hc", ["get", target.address]); } catch (e) { if (!absent(e)) throw e; target.removed = true; continue; }
          const labels = t.labels ?? {};
          const owned = workflowLabel(labels, "workflow") === id || runIds.includes(workflowLabel(labels, "run"));
          const unlabeled = !workflowLabel(labels, "workflow") && !workflowLabel(labels, "run");
          const adopted = unlabeled && target.tab && target.space
            && labels["herdr.tab"] === target.tab.split("/").pop() && labels["herdr.space"] === target.space.split("/").pop();
          const child = target.parent && targets[target.parent] && parentOf({ ...t, address: target.address }) === target.parent
            && target.created === t.created_ms && !workflowLabel(labels, "workflow") && !workflowLabel(labels, "run");
          if (!owned && !adopted && !child) throw new Error(`Agent ${target.address} no longer belongs to this workflow. It was left untouched; inspect its tab before retrying deletion.`);
          // A labeled agent can name a run that history no longer lists.
          const labeledRun = workflowLabel(labels, "workflow") === id && workflowLabel(labels, "run");
          if (labeledRun && !runIds.includes(labeledRun)) {
            runIds.push(labeledRun);
            artifactRoots = artifactLocations(artifactRoots, [{ id: labeledRun }]);
            this.updateDeletion(id, { artifactRoots, runIds });
          }
          if (t.state !== "finished") { try { await json("hc", ["kill", target.address]); } catch (e) { if (!absent(e)) throw e; } }
          try { await json("hc", ["rm", target.address]); } catch (e) { if (!absent(e)) throw e; }
          target.removed = true; this.updateDeletion(id, { targets });
        }
        const current = this.all().filter(r => r.workflow === id);
        const pending = current.flatMap(r => r.steps).filter(s => s.launchPending || s.launchUnresolved);
        if (pending.length) {
          if (pending.some(s => Date.now() - s.launched > 100000)) throw new Error("An agent launch is unresolved. Inspect the tabs, then retry deletion.");
          this.updateDeletion(id, { state: "queued", targets, detail: "Waiting for a starting agent so it can be removed…" }); return;
        }
        // A tab may have appeared while discovery was in flight. Sweep it next tick.
        if (current.some(r => r.steps.some(s => s.terminal && !targets[s.terminal]?.removed)) || await discoverDeletionChildren(targets)) {
          this.updateDeletion(id, { state: "queued", targets }); return;
        }
        if (pendingArtifactWrites(id).length) {
          this.updateDeletion(id, { state: "queued", artifactRoots, detail: "Waiting for a report write to finish before removing its notes…" }); return;
        }
        artifactRoots = artifactLocations(artifactRoots, [...((shared(OWNERSHIP) ?? {})[id] ?? []), ...current]);
        this.updateDeletion(id, { artifactRoots, detail: "Removing workflow notes, handoffs and progress reports…" });
        for (const location of artifactRoots) {
          if (location.cleaned) continue;
          // Keep the folders if a terminal outside this workflow is working in one of them.
          const inside = cwd => typeof cwd === "string"
            && (cwd.replace(/\\/g, "/").includes("/" + location.relative + "/") || cwd.replace(/\\/g, "/").endsWith("/" + location.relative));
          const preserveDirectories = terminals().some(t => !targets[t.address] && [t.cwd, t.foreground?.cwd].some(inside));
          const result = await removeArtifactNotes(location, preserveDirectories);
          location.cleaned = true; location.removed = result.removed ?? 0; this.updateDeletion(id, { artifactRoots });
        }
        await removeCreationRequests(id);
        setShared(LIBRARY, (shared(LIBRARY) ?? []).filter(w => w.id !== id));
        if (shared(DRAFT)?.id === id) setShared(DRAFT, null);
        setShared(RUNS, this.all().filter(r => r.workflow !== id));
        const owners = shared(OWNERSHIP) ?? {}; delete owners[id]; setShared(OWNERSHIP, owners);
        this.completeDeletion(id);
      } catch (e) {
        this.updateDeletion(id, { state: "failed", error: `Could not finish deleting this workflow: ${message(e)}. Reconnect the machine or resolve the issue, then Retry delete.` });
      } finally { this.deleteBusy.delete(id); cx.notify(); }
    });
  },
};
