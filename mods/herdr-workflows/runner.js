import { exec, spaces, focused, panes, shared, setShared, terminals, machines, checking, knownAgents, readTextFile, home } from "herdr";
import { copy, uid, occupiesSlot, readySteps, MAX_PARALLEL_STEPS, validate, argvFor, completed, activeStates, hasUnfinishedRun, canPauseRun } from "./graph.js";
import { catalogModels, configuredModel, codexSubagentFeature, claudeEfforts, claudeCatalogModels } from "./execution.js";
import { CHECKPOINT_GRACE, newCheckpoint, captureProgress, saveCheckpoint, handoffPrompt, readHandoff, retryPrompt } from "./checkpoint.js";
import { contextMode, needsHandoff, needsFileTracking, snapshotWorktree, handoffInstruction, collectStepHandoff, fallbackHandoff, formatHandoff, withUpstreamContext } from "./context.js";
import { dependencyMode } from "./dependencies.js";
import { OWNERSHIP, newArtifactStore, rememberArtifacts, artifactLocations, pendingArtifactWrites, removeArtifactNotes, removeCreationRequests } from "./artifacts.js";
import { labelKeys, workflowLabel } from "./identity.js";
import { withTaskContext } from "./task-context.js";
import { FILE_RESULT_PROTOCOL, usesResultFiles, resolveResultStore, prepareResultFile } from "./result-file.js";

export const RUNS = "herdr-workflows.runs.v1";
export const CAPS = "herdr-workflows.agents.v1";
export const LIBRARY = "herdr-workflows.library.v1", DRAFT = "herdr-workflows.draft.v1", DELETIONS = "herdr-workflows.deletions.v1";
const message = e => String(e?.message ?? e);
const absent = e => e?.kind === "not_found" || /not_found|not found|no such terminal|no terminal/i.test(message(e));
const parseJson = text => { try { return JSON.parse(text); } catch { return null; } };
const rejectedWithoutTyping = error => error?.kind === "status_mismatch" && typeof error.hint === "string" && /^nothing was typed[.!]?$/i.test(error.hint.trim());
function startupOutputUnsettled(error, terminal) {
  if (error?.kind !== "unavailable") return false;
  // Core's generic "unavailable" also covers transport failures. Only this
  // specific pre-paste refusal guarantees that retrying cannot double-send.
  return [terminal, terminal.split("/").pop()].some(id =>
    error.message === `${id} is still starting: its output has not settled`
    && error.hint === `nothing was typed; check hc read ${id}, then retry`);
}
// Core may return a machine-local terminal ID for a request routed to that machine.
const parentReply = (reply, terminal) => reply && (reply.terminal == null || reply.terminal === terminal
  || terminal?.includes("/") && reply.terminal === terminal.slice(terminal.lastIndexOf("/") + 1));
const STARTUP_DELIVERY_LIMIT = 60000, MAX_STATUS_MISMATCHES = 4;
const CAPTURE_BACKOFF = [5000, 15000];
const captureDelay = step => CAPTURE_BACKOFF[step.captureRound ?? 0];
const CAPTURE_EXHAUSTED = "Automatic result capture stopped. Check the step’s output, then use Recapture result to try again.";
async function json(command, args, timeout = 35000, options = {}) {
  const r = await exec(command, args, { ...options, timeout });
  const value = parseJson(r.stdout), diagnostic = parseJson(r.stderr), fault = value?.error ?? diagnostic?.error;
  if (r.code !== 0 || fault) {
    const text = typeof fault?.message === "string" ? fault.message : typeof fault === "string" ? fault : diagnostic ? `${command} failed` : r.stderr || `${command} failed`;
    throw Object.assign(new Error(text), { kind: fault?.kind, hint: fault?.hint, exitCode: r.code });
  }
  if (value == null && r.stdout?.trim() !== "null") throw new Error(r.stderr || r.stdout || `${command} returned no result`);
  return value;
}

const machineOf = address => address?.includes("/") ? address.slice(0, address.lastIndexOf("/")) : null;
const addressOn = (machine, address) => machine && address && !address.includes("/") ? `${machine}/${address}` : address;
const parentOf = terminal => addressOn(machineOf(terminal.address), terminal.parent);
async function machineTerminals(machine) {
  const all = await json("hc", ["ls", "--all"], 4000, { on: machine });
  if (!Array.isArray(all?.terminals)) throw new Error("Core did not return its agent list.");
  return all.terminals.map(t => ({ ...t, address: addressOn(machine, t.address) }));
}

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

async function settledParentTurn(step, completion, current) {
  // Core tracks launch-task delivery as well as child status, so a helper's
  // startup idle cannot be mistaken for the end of its assigned work.
  const group = await json("hc", ["wait", step.terminal, "--children", "all", "--timeout", "1"], 4000);
  if (!current() || !parentReply(group, step.terminal) || !group.ended || group.reason !== "children") return null;
  if (!Array.isArray(group.children)) throw new Error("Core did not report this step’s helper states.");
  if (group.children.some(child => !child.ended || child.reason !== "exit" && !["idle", "done"].includes(child.status))) return null;
  // Even an empty group can follow an auto-removed helper that woke the parent.
  // A newer completed turn needs its own helper check on the next tick.
  const latest = await json("hc", ["wait", step.terminal, "--timeout", "1"], 4000);
  if (!parentReply(latest, step.terminal) || completed(latest, completion.turn)) return null;
  return latest;
}

// The newest Claude Code model catalog for the signed-in account, if any.
const CLAUDE_CATALOG = `f=$(ls -t "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"/cache/model-catalog/*-cc.json 2>/dev/null | head -n 1); if [ -n "$f" ]; then cat -- "$f"; fi`;
export async function discover(machine) {
  const agents = await knownAgents({ on: machine });
  const result = [];
  for (const agent of agents.filter(a => a.installed)) {
    const cap = { ...agent, modelFlag: null, models: [], note: "Default model uses your CLI configuration." };
    try {
      const help = await exec(agent.run[0], [...agent.run.slice(1), "--help"], { on: machine, timeout: 12000 });
      const text = help.stdout + help.stderr;
      if (/--model(?:\s|[=<])/.test(text)) cap.modelFlag = "--model";
      if (agent.key === "codex" || /(^|[\\/])codex(?:\.exe)?$/.test(agent.run[0])) {
        const cache = await readTextFile(machine ? ".codex/models_cache.json" : `${home()}/.codex/models_cache.json`, { on: machine });
        cap.models = catalogModels(parseJson(cache));
        if (/--config(?:\s|[=<])/.test(text)) {
          cap.executionKind = "codex";
          const config = await readTextFile(machine ? ".codex/config.toml" : `${home()}/.codex/config.toml`, { on: machine });
          cap.defaultModel = configuredModel(config, agent.run);
          const features = await exec(agent.run[0], [...agent.run.slice(1), "features", "list"], { on: machine, timeout: 12000 });
          if (features.code === 0) {
            cap.fastFeature = /^fast_mode\s/m.test(features.stdout);
            cap.ultrafastFeature = /^ultrafast_mode\s/m.test(features.stdout);
            cap.subagentFeature = codexSubagentFeature(features.stdout);
          }
        }
        cap.note = "Models from the installed Codex CLI’s cached catalog. Refresh in Codex if needed.";
      } else if (/--list-models/.test(text)) {
        const models = await exec(agent.run[0], ["--list-models"], { on: machine, timeout: 15000 });
        if (models.code === 0) {
          try {
            const data = JSON.parse(models.stdout);
            cap.models = (Array.isArray(data) ? data : data.models ?? []).map(m => typeof m === "string" ? { id: m, name: m } : { id: m.id, name: m.name || m.id }).filter(m => m.id);
          } catch { cap.note = "CLI catalog is not machine-readable. Use Default model or a custom ID."; }
        }
      }
      if (agent.run[0].split(/[\\/]/).pop().replace(/\.exe$/, "") === "claude") {
        const efforts = claudeEfforts(text);
        if (efforts.length) { cap.executionKind = "claude"; cap.efforts = efforts; }
        const catalog = await exec("sh", ["-c", CLAUDE_CATALOG], { on: machine, timeout: 12000 });
        cap.models = catalog.code === 0 ? claudeCatalogModels(parseJson(catalog.stdout)) : [];
        if (cap.models.length) cap.note = "Models from Claude Code’s cached catalog. Open Claude Code to refresh it.";
      }
      if (!cap.modelFlag) cap.note = "This CLI did not advertise --model. Only Default model can be passed safely.";
    } catch (e) { cap.note = `Could not verify model options: ${message(e)}. Default model is available.`; }
    result.push(cap);
  }
  setShared(CAPS, { ...(shared(CAPS) ?? {}), [machine ?? ""]: result });
  return result;
}

// Desktop stores the tab layout per space. Serialize just the structural
// commands so simultaneous agents cannot overwrite each other's new tabs.
const openingTabs = new Map();
async function openStepTab(space, open) {
  const previous = openingTabs.get(space);
  const opening = previous ? previous.then(open, open) : open();
  openingTabs.set(space, opening);
  try { return await opening; }
  finally { if (openingTabs.get(space) === opening) openingTabs.delete(space); }
}
const stepKey = (runId, stepId) => JSON.stringify([runId, stepId]);

// One owner per run, even if the mod is opened in another slot/window.
export class Runner {
  constructor() { this.owner = uid(); this.busy = new Set(); this.cancelBusy = new Set(); this.deleteBusy = new Set(); this.checkpointBusy = new Set(); this.timeoutBusy = new Set(); this.handoffBusy = new Set(); }
  isBusy(id, sid) { return this.busy.has(stepKey(id, sid)); }
  deletion(id) { return (shared(DELETIONS) ?? {})[id]; }
  // A finished deletion keeps only what blocks the id from being saved or
  // created again and names it in the confirmation notice.
  completeDeletion(id) {
    const jobs = shared(DELETIONS) ?? {}, job = jobs[id] ?? {};
    jobs[id] = { id, name: job.name || "Workflow", state: "complete", detail: "Workflow, runs, agents and all their data deleted", finished: job.finished ?? Date.now(), updated: Date.now() };
    setShared(DELETIONS, jobs);
  }
  updateDeletion(id, patch) {
    const jobs = shared(DELETIONS) ?? {};
    if (jobs[id]?.state === "complete" && patch.state !== "complete") return jobs[id];
    jobs[id] = { ...jobs[id], ...patch, updated: Date.now() }; setShared(DELETIONS, jobs);
    return jobs[id];
  }
  all() { return shared(RUNS) ?? []; }
  get(id) { return this.all().find(r => r.id === id); }
  save(run) {
    if (this.deletion(run.workflow)?.state === "complete") return;
    const all = [run, ...this.all().filter(r => r.id !== run.id)];
    const live = all.filter(r => r.deleting || r.steps.some(s => activeStates.includes(s.status) || this.tracksBudget(s)));
    const history = all.filter(r => !live.includes(r)).slice(0, 40);
    setShared(RUNS, [...live, ...history].sort((a, b) => b.created - a.created));
  }
  update(id, stepId, fields) {
    const r = this.get(id);
    if (!r) return;
    const prior = stepId ? r.steps.find(s => s.id === stepId) : r;
    if (fields.status && prior?.status !== fields.status) r.events = [...(r.events ?? []), { at: Date.now(), step: stepId, status: fields.status }].slice(-250);
    Object.assign(stepId ? r.steps.find(s => s.id === stepId) : r, fields);
    r.updated = Date.now(); this.save(r);
  }
  start(w, agents) {
    if (checking()) return;
    if (this.deletion(w.id)) throw new Error("This workflow is being deleted or was deleted. Create a new workflow to run again.");
    const errors = validate(w, agents);
    if (errors.length) throw new Error(errors.join("\n"));
    const f = focused(), space = spaces().find(s => s.id === f?.space) ?? spaces().find(s => s.active);
    if (!space) throw new Error("Select a Herdr space first.");
    if (hasUnfinishedRun(this.all(), w.id, space.id)) throw new Error("This workflow is already running or has an unfinished run in this space. Open Runs to retry or cancel it.");
    const folder = (f?.space === space.id ? f.cwd : null) || panes().find(p => space.tabs.some(t => t.id === p.tab) && p.cwd)?.cwd || space.folder;
    if (!folder) throw new Error("Open a terminal in the intended worktree first.");
    const r = { id: uid(), workflow: w.id, name: w.name, space: space.id, spaceName: space.name, machine: space.machine, folder, created: Date.now(), updated: Date.now(), owner: this.owner, lease: Date.now(), steps: w.steps.map(s => ({ ...copy(s), upstreamContext: contextMode(s), argv: argvFor(agents.find(a => a.key === s.agent), s.model, agents.find(a => a.key === s.agent), s), status: "queued", attempt: 0 })) };
    r.maxParallelSteps = MAX_PARALLEL_STEPS;
    r.stepDelegation = true;
    r.captureResults = true;
    r.resultProtocol = FILE_RESULT_PROTOCOL;
    r.recipientHandoffs = true;
    r.artifactStore = newArtifactStore(); rememberArtifacts(r);
    this.save(r); return r;
  }
  tick(cx) {
    if (checking()) return;
    for (const job of Object.values(shared(DELETIONS) ?? {})) {
      if (job.state === "complete" && (job.targets || job.artifactRoots || job.runIds || job.machines)) this.completeDeletion(job.id);
      if (!["queued", "running"].includes(job.state)) continue;
      if (job.owner !== this.owner && Date.now() - (job.lease ?? 0) < 12000) continue;
      this.updateDeletion(job.id, { owner: this.owner, lease: Date.now() });
      if (!this.deleteBusy.has(job.id)) this.processDeletion(job.id, cx);
    }
    for (const r of this.all()) {
      if (r.deleting || this.deletion(r.workflow)) continue;
      if (!r.steps.some(s => activeStates.includes(s.status) || this.tracksBudget(s))) continue;
      if (r.owner !== this.owner && Date.now() - (r.lease ?? 0) < 12000) continue;
      if (r.owner !== this.owner) {
        r.owner = this.owner;
        // A source reload may leave a spawn/send already in flight. Never repeat it.
        for (const s of r.steps) if (["launching", "submitting"].includes(s.status)) Object.assign(s, { status: "failed", detail: "App or mod reloaded during delivery. Open the existing tab and inspect it; retry explicitly to start a fresh session." });
      }
      r.lease = Date.now(); this.save(r);
      if (r.cancelled) { this.cancel(r.id, cx); continue; }
      for (const s of r.steps) {
        if (s.status === "timing_out") {
          if (s.timeoutPhase !== "checkpoint" || Date.now() >= s.checkpointUntil || s.checkpointOwner !== this.owner) this.stopTimedOut(r.id, s.id, cx);
        } else if (s.status === "saving_context") {
          if (Date.now() >= s.handoffDeadline) {
            const report = fallbackHandoff(r, s, "Handoff collection reached its time limit. Inspect the step’s files and tab.");
            report.text = formatHandoff(report, s); this.finishHandoff(r.id, s.id, report);
          } else this.collectHandoff(r.id, s.id, cx);
        } else if (s.status === "result_missing" || (s.status === "complete" && s.handoff?.summaryStatus === "unavailable"
          && r.captureResults && r.steps.some(child => child.status === "queued" && child.upstream.includes(s.id) && dependencyMode(child, s.id) === "summary_files"))) {
          const delay = captureDelay(s);
          if (delay === undefined && s.status === "result_missing" && s.detail !== CAPTURE_EXHAUSTED) {
            this.update(r.id, s.id, { detail: CAPTURE_EXHAUSTED });
          } else if (delay !== undefined && completed(s.completion, s.submittedTurn) && Date.now() >= (s.finished ?? 0) + delay) {
            this.startRecapture(r.id, s, cx);
          }
        } else if (this.overdue(s)) {
          this.beginTimeout(r.id, s.id, cx);
        } else if (["running", "needs_input"].includes(s.status) && !this.isBusy(r.id, s.id)) {
          if (s.status === "needs_input" && (s.submittedTurn == null || terminals().some(t => t.address === s.terminal && t.status === "blocked"))) continue;
          this.monitor(r.id, s.id, cx);
        }
      }
      // Transitions above can free a slot or halt new launches on this tick.
      const current = this.get(r.id);
      if (current?.owner === this.owner) for (const s of readySteps(current)) this.launch(r.id, s.id, cx);
    }
  }
  launch(id, sid, cx) {
    const run = this.get(id);
    const queued = run?.steps.find(s => s.id === sid);
    if (run?.owner !== this.owner || run.paused || run.cancelled || this.deletion(run.workflow) || queued?.status !== "queued" || this.isBusy(id, sid)) return;
    const peers = run.steps.filter(occupiesSlot);
    if (peers.length) {
      // Each baseline spans the shared worktree until collection finishes.
      for (const step of [...peers, queued]) step.sharedFileWindow = true;
      this.save(run);
    }
    const attempt = queued.attempt;
    const tabName = `${run.name} · ${queued.name} · ${uid()}`;
    this.busy.add(stepKey(id, sid));
    this.update(id, sid, { status: "launching", launched: null, launchPending: false, tabName, detail: "Preparing the step for launch…" });
    cx.spawn(async cx => {
      let spawnRequested = false;
      try {
        const r = this.get(id), s = r?.steps.find(x => x.id === sid);
        const preparing = () => {
          const current = this.get(id), step = current?.steps.find(step => step.id === sid);
          return current?.owner === this.owner && !current.cancelled && !this.deletion(current.workflow)
            && step?.attempt === attempt && step.status === "launching";
        };
        if (!preparing()) return;
        let argv = s.argv;
        if (usesResultFiles(r)) {
          const store = await resolveResultStore(r);
          if (!preparing()) return;
          r.resultStore = store; this.update(id, null, { resultStore: store }); rememberArtifacts(r);
          argv = await prepareResultFile(r, s);
          if (!preparing()) return;
        }
        if (needsFileTracking(r, sid) && !s.fileBaseline) {
          let baseline;
          try { baseline = await snapshotWorktree(r); } catch (e) { baseline = { available: false, error: message(e) }; }
          if (!preparing()) return;
          this.update(id, sid, { fileBaseline: baseline });
        }
        const tab = await openStepTab(r.space, async () => {
          if (!preparing()) return;
          this.update(id, sid, { launched: Date.now(), launchPending: true, argv, detail: "Opening a fresh agent tab…" });
          spawnRequested = true;
          return json("herdr-app", ["do", "tab.new", JSON.stringify({ name: tabName, space: r.space, folder: r.folder, argv, focus: false })], 90000);
        });
        if (tab === undefined) return;
        if (!tab?.terminal || !tab.tab) throw new Error("Herdr did not return the new tab and terminal. Inspect the tab list before retrying.");
        this.update(id, sid, { tab: tab.tab, terminal: tab.terminal, launchUnresolved: false });
        if (this.get(id)?.steps.find(s => s.id === sid)?.status === "timing_out") { this.stopTimedOut(id, sid, cx); return; }
        // Label the exact attempt before submitting; assists inspection and duplicate diagnosis.
        await json("hc", ["label", tab.terminal, `herdr-workflows.workflow=${r.workflow}`, `herdr-workflows.run=${id}`, `herdr-workflows.step=${sid}`, `herdr-workflows.attempt=${s.attempt}`]);
        this.update(id, sid, { launchPending: false });
        const prompt = handoffInstruction(r, s, withUpstreamContext(r, s, withTaskContext(r, s, retryPrompt(s))));
        const deadline = Date.now() + STARTUP_DELIVERY_LIMIT;
        const currentDelivery = () => {
          const current = this.get(id), step = current?.steps.find(step => step.id === sid);
          if (!current || current.owner !== this.owner || step?.attempt !== attempt || current.deleting || this.deletion(current.workflow)) return null;
          if (current.cancelled) { this.cancel(id, cx); return null; }
          if (!["launching", "submitting"].includes(step.status)) return null;
          if (this.overdue(step)) { this.beginTimeout(id, sid, cx); return null; }
          return step;
        };
        const deliveryTime = () => {
          const remaining = deadline - Date.now();
          if (remaining <= 0) throw new Error("CLI did not remain ready within 60 seconds. No prompt was delivered. Open its tab and resolve startup, then Retry.");
          return remaining;
        };
        let sent, mismatches = 0;
        let readinessDetail = "Waiting for the fresh CLI’s first ready status…";
        while (true) {
          if (!currentDelivery()) return;
          const remaining = deliveryTime();
          this.update(id, sid, { detail: readinessDetail });
          const boot = await json("hc", ["wait", tab.terminal, "--timeout", String(Math.max(1, Math.floor(remaining / 1000)))], remaining + 1000);
          if (!currentDelivery()) return;
          deliveryTime();
          if (boot.status === "blocked") throw Object.assign(new Error("CLI needs input during startup"), { kind: "blocked" });
          if (!boot.ended || boot.reason !== "status" || !["idle", "done"].includes(boot.status)) throw new Error("CLI did not become ready within 60 seconds. Open its tab and resolve startup, then Retry.");
          this.update(id, sid, { status: "submitting", submittedPrompt: prompt, detail: "Waiting for CLI readiness and submitting this step’s prompt…" });
          try {
            const sendTime = deliveryTime();
            sent = await json("hc", ["send", "--if", "idle", "--wait", "--timeout", String(Math.max(1, Math.min(20, Math.floor(sendTime / 1000)))), "--", tab.terminal, prompt], sendTime);
            break;
          } catch (error) {
            // Only Core's explicit zero-input rejection is safe to repeat. A
            // timeout, lost reply or other failure may already have typed it.
            const settling = startupOutputUnsettled(error, tab.terminal);
            if (!settling && !rejectedWithoutTyping(error)) throw error;
            if (!currentDelivery()) return;
            if (!settling && ++mismatches >= MAX_STATUS_MISMATCHES) throw new Error("CLI kept changing status before delivery. No prompt was typed. Open its tab and resolve startup, then Retry.");
            readinessDetail = settling ? "Waiting for the CLI’s startup output to settle before sending the prompt…"
              : "CLI startup changed status before delivery. Nothing was typed; waiting for readiness again…";
            await cx.sleep(Math.min(settling ? 500 : 150, deliveryTime()));
          }
        }
        if (!currentDelivery()) return;
        if (!Number.isFinite(sent?.turn)) throw new Error("Core did not confirm prompt delivery. Inspect the tab before Retry; the prompt will not be sent twice.");
        this.update(id, sid, { submittedTurn: sent.turn, submitted: Date.now(), status: "running", detail: "Waiting for the submitted turn" });
        await this.accept(id, sid, sent.wait, sent.turn, cx);
      } catch (e) {
        const current = this.get(id), step = current?.steps.find(s => s.id === sid);
        if (current?.owner !== this.owner || step?.attempt !== attempt) return;
        if (spawnRequested && !step.terminal) this.update(id, sid, { launchUnresolved: true });
        if (current.deleting || this.deletion(current.workflow)) return;
        const text = message(e), blocked = e.kind === "blocked" || /blocked/i.test(text);
        if (current.cancelled) this.cancel(id, cx);
        else if (!["timing_out", "timeout"].includes(step.status)) this.update(id, sid, { status: blocked ? "needs_input" : "failed", detail: blocked ? "CLI needs input before the prompt could be submitted. Open its tab, resolve it, then Retry in a fresh session." : `${text}\nOpen the tab to inspect; Retry starts a fresh session.` });
      } finally {
        const current = this.get(id), step = current?.steps.find(s => s.id === sid);
        if (current?.owner === this.owner && step?.attempt === attempt) this.update(id, sid, { launchPending: false });
        this.busy.delete(stepKey(id, sid));
        if (current?.owner === this.owner && current.cancelled && !this.deletion(current.workflow)) this.cancel(id, cx);
        cx.notify();
      }
    });
  }
  async accept(id, sid, wait, baseline, cx) {
    const r = this.get(id), s = r?.steps.find(s => s.id === sid);
    if (!s || r.cancelled || !wait || !["running", "needs_input", "submitting"].includes(s.status)) return;
    if (this.overdue(s)) { this.beginTimeout(id, sid, cx); return; }
    if (!parentReply(wait, s.terminal)) return;
    if (r.stepDelegation && completed(wait, baseline)) {
      wait = await settledParentTurn(s, wait, () => this.ownsActiveAttempt(id, s));
      if (!this.ownsActiveAttempt(id, s)) return;
      if (this.overdue(s)) { this.beginTimeout(id, sid, cx); return; }
      if (!wait) {
        this.update(id, sid, { status: "running", detail: "Waiting for the step agent to finish with its helpers…" });
        return;
      }
    }
    if (completed(wait, baseline)) {
      if (needsHandoff(r, sid)) {
        this.update(id, sid, { status: "saving_context", taskFinishedAt: Date.now(), completion: wait, handoffDeadline: Date.now() + 20000, detail: "Task complete. Saving its result and any file changes…" });
        this.collectHandoff(id, sid, cx);
      } else this.update(id, sid, { status: "complete", finished: Date.now(), detail: "Submitted turn completed", completion: wait });
    }
    else if (wait.reason === "exit") this.update(id, sid, { status: "failed", agentExitedAt: Date.now(), detail: `Agent exited (${wait.exit_code ?? wait.signal ?? "lost"}) before a verified completion. Open the tab, then Retry.` });
    else if (wait.status === "blocked") this.update(id, sid, { status: "needs_input", detail: "Needs input — open the tab and answer the agent. Dependents stay queued.", blockedTurn: wait.turn, blockedAt: s.blockedAt ?? Date.now() });
    else if (wait.status === "error") this.update(id, sid, { status: "failed", detail: "Agent reported an error. Open the tab to inspect, then Retry." });
    else if (wait.reason === "not_started") this.update(id, sid, { status: "failed", detail: "Core could not confirm that the submitted prompt started. Inspect the tab before Retry; the prompt will not be sent twice." });
    else this.update(id, sid, { status: "running", detail: "Waiting for this prompt’s Core turn to complete" });
  }
  ownsActiveAttempt(id, previous) {
    const run = this.get(id), step = run?.steps.find(s => s.id === previous.id);
    return run?.owner === this.owner && !run.cancelled && !run.deleting && step?.attempt === previous.attempt
      && step.terminal === previous.terminal && ["running", "needs_input", "submitting"].includes(step.status);
  }
  monitor(id, sid, cx) {
    const step = this.get(id).steps.find(s => s.id === sid);
    this.busy.add(stepKey(id, sid));
    cx.spawn(async cx => {
      try {
        const wait = await json("hc", ["wait", step.terminal, "--timeout", "20"], 30000);
        if (this.ownsActiveAttempt(id, step)) await this.accept(id, sid, wait, step.blockedTurn ?? step.submittedTurn, cx);
      } catch (e) {
        if (this.ownsActiveAttempt(id, step)) this.update(id, sid, { status: "failed", detail: `${message(e)}. Reconnect the machine, inspect the tab and Retry.` });
      } finally { this.busy.delete(stepKey(id, sid)); cx.notify(); }
    });
  }
  finishHandoff(id, sid, report) {
    const run = this.get(id), step = run?.steps.find(s => s.id === sid);
    if (!run || run.cancelled || this.deletion(run.workflow) || step?.status !== "saving_context" || step.attempt !== report.attempt) return;
    const missing = report.summaryStatus === "unavailable";
    const delay = captureDelay(step);
    let detail = report.summaryStatus === "not_requested" ? "Task complete. File-change report saved." : "Task result captured";
    if (missing) detail = delay === undefined ? CAPTURE_EXHAUSTED
      : `Task finished. Retrying result capture in ${delay / 1000}s. Following steps will resume after capture.`;
    this.update(id, sid, { status: missing ? "result_missing" : "complete", handoff: report, fileBaseline: null, recaptureBaseline: null, finished: Date.now(), detail });
  }
  recapture(id, sid, cx) {
    const run = this.get(id), step = run?.steps.find(step => step.id === sid);
    if (!run || run.cancelled || this.deletion(run.workflow)
      || !(step?.status === "result_missing" || step?.status === "complete" && step.handoff?.summaryStatus === "unavailable")) return;
    if (!completed(step.completion, step.submittedTurn)) throw new Error("This attempt has no verified task completion to recapture.");
    if ((run.owner !== this.owner || !(run.maxParallelSteps > 1)) && run.steps.some(step => ["launching", "submitting", "running", "needs_input", "saving_context", "timing_out", "cancelling"].includes(step.status))) throw new Error("Wait for the active step before recapturing a result.");
    this.update(id, null, { owner: this.owner, lease: Date.now() });
    this.startRecapture(id, step, cx);
  }
  startRecapture(id, step, cx) {
    const prior = step.handoff;
    this.update(id, step.id, { status: "saving_context", captureRound: (step.captureRound ?? 0) + 1, handoffDeadline: Date.now() + 20000,
      recaptureBaseline: { files: prior?.files ?? null, observedFiles: prior?.observedFiles, root: prior?.root, warnings: prior?.warnings },
      detail: "Recovering the completed reply without rerunning the task…" });
    this.collectHandoff(id, step.id, cx);
  }
  collectHandoff(id, sid, cx) {
    const run = this.get(id), step = run?.steps.find(s => s.id === sid), key = JSON.stringify([id, sid, step?.attempt, step?.captureRound]);
    if (!run || run.cancelled || this.deletion(run.workflow) || step?.status !== "saving_context" || this.handoffBusy.has(key)) return;
    this.handoffBusy.add(key);
    const valid = () => { const r = this.get(id), s = r?.steps.find(s => s.id === sid); return r && r.owner === this.owner && !r.cancelled && !this.deletion(r.workflow) && s?.status === "saving_context" && s.attempt === step.attempt && s.captureRound === step.captureRound && Date.now() < s.handoffDeadline; };
    cx.spawn(async cx => {
      try {
        const sharedFileWindow = () => this.get(id)?.steps.find(s => s.id === sid)?.sharedFileWindow;
        const report = await collectStepHandoff(run, step, valid, ms => cx.sleep(ms), step.recaptureBaseline, sharedFileWindow);
        if (report && valid()) this.finishHandoff(id, sid, report);
      } catch (e) { if (valid()) { const report = fallbackHandoff(run, step, message(e)); report.text = formatHandoff(report, step); this.finishHandoff(id, sid, report); } }
      finally { this.handoffBusy.delete(key); cx.notify(); }
    });
  }
  tracksBudget(s) {
    return s && (["launching", "submitting", "running", "needs_input"].includes(s.status)
      || s.status === "failed" && !s.agentExitedAt && (s.terminal || s.launchPending || s.launchUnresolved));
  }
  overdue(s) {
    return this.tracksBudget(s) && Number.isFinite(s.launched) && Date.now() >= s.launched + s.timeout * 60000;
  }
  beginTimeout(id, sid, cx) {
    const r = this.get(id), s = r?.steps.find(s => s.id === sid);
    if (!s || r.cancelled || this.deletion(r.workflow) || !this.overdue(s)) return;
    const checkpoint = newCheckpoint(r, s), attempt = s.attempt, key = JSON.stringify([id, sid, attempt]);
    // Claim the timeout and persist a baseline handoff before any asynchronous
    // work. Late Core completions cannot release a dependent step after this.
    const checkpointUntil = Date.now() + CHECKPOINT_GRACE;
    this.update(id, sid, { status: "timing_out", timedOutAt: Date.now(), timeoutPhase: "checkpoint", checkpointUntil,
      checkpointOwner: this.owner, checkpoint, timeoutError: null, timeoutStoppedAt: null, timeoutTargets: [], detail: "Time limit reached. Saving progress before stopping the agent…" });
    this.checkpointBusy.add(key);
    const sameTimeout = () => {
      const run = this.get(id), step = run?.steps.find(s => s.id === sid);
      return run?.owner === this.owner && !run.cancelled && !this.deletion(run.workflow) && step?.attempt === attempt
        && ["timing_out", "timeout"].includes(step.status) ? step : null;
    };
    const current = () => sameTimeout()?.timeoutPhase === "checkpoint" && Date.now() < checkpointUntil;
    const persist = report => { const step = this.get(id)?.steps.find(s => s.id === sid); if (step?.attempt === attempt) this.update(id, sid, { checkpoint: report }); };
    cx.spawn(async cx => {
      let report = checkpoint;
      const write = async () => {
        persist(report);
        try { report = await saveCheckpoint(r, report); }
        catch (e) { report.errors.push(message(e)); }
        persist(report);
      };
      try {
        report.text += await captureProgress(r, s); await write();
        if (current() && s.terminal) {
          let handoffRequested = false;
          try {
            await json("hc", ["interrupt", "--timeout", "3", s.terminal], 4000);
            const terminal = await json("hc", ["get", s.terminal], 3000);
            if (current() && terminal.state === "live" && ["idle", "done"].includes(terminal.status?.state ?? terminal.status)) {
              const remaining = Math.max(1, Math.floor((this.get(id).steps.find(s => s.id === sid).checkpointUntil - Date.now()) / 1000) - 2);
              handoffRequested = true;
              await json("hc", ["send", "--if", "idle", "--wait", "--timeout", String(remaining), "--", s.terminal, handoffPrompt(report, remaining)], remaining * 1000 + 1000);
            }
          } catch (e) { report.errors.push(`Agent handoff: ${message(e)}`); }
          if (current() || handoffRequested && report.resultFile && sameTimeout()) {
            const waitForPublication = async () => {
              if (!handoffRequested || !current()) return false;
              await cx.sleep(Math.max(0, Math.min(400, checkpointUntil - Date.now())));
              // One last read picks up a file published just before shutdown.
              return Boolean(sameTimeout());
            };
            try { report = await readHandoff(r, s, report, waitForPublication); }
            catch (e) { report.errors.push(`Final output: ${message(e)}`); }
          }
        }
        await write();
      } catch (e) { report.errors.push(message(e)); persist(report); }
      finally { this.checkpointBusy.delete(key); if (this.get(id)?.steps.find(s => s.id === sid)?.attempt === attempt) this.stopTimedOut(id, sid, cx); cx.notify(); }
    });
  }
  stopTimedOut(id, sid, cx, manual = false) {
    const r = this.get(id), s = r?.steps.find(s => s.id === sid);
    if (!s || s.status !== "timing_out" || r.cancelled || this.deletion(r.workflow) || s.timeoutError && !manual) return;
    const attempt = s.attempt, key = JSON.stringify([id, sid, attempt]);
    if (this.timeoutBusy.has(key)) return;
    this.timeoutBusy.add(key); this.update(id, sid, { timeoutPhase: "stopping", timeoutError: null, detail: "Progress captured. Stopping the timed-out agent and its child agents…" });
    cx.spawn(async cx => {
      try {
        let step = this.get(id)?.steps.find(s => s.id === sid);
        if (!step || step.attempt !== attempt || step.status !== "timing_out") return;
        if (!step.terminal && step.tabName) {
          const tab = spaces().find(space => space.id === r.space)?.tabs.find(tab => tab.name === step.tabName);
          const pane = tab && panes().find(p => p.tab === tab.id && p.terminal);
          if (pane) { this.update(id, sid, { terminal: pane.terminal, tab: tab.id, launchUnresolved: false }); step = this.get(id).steps.find(s => s.id === sid); }
        }
        if (!step.terminal && (step.launchPending || step.launchUnresolved)) {
          if (step.launchUnresolved) throw new Error("The original launch is unresolved. Inspect the space’s tabs before retrying shutdown.");
          this.update(id, sid, { detail: "Time limit reached. Waiting for the starting tab so its agent can be stopped." }); return;
        }
        await this.stopStepAgents(r, step);
        const live = this.get(id), latest = live?.steps.find(s => s.id === sid);
        if (!live?.cancelled && latest?.attempt === attempt && latest.status === "timing_out") this.update(id, sid, { status: "timeout", timeoutPhase: "stopped", timeoutStoppedAt: Date.now(),
          detail: "Time limit reached. Progress report saved and agent stopped. New steps are paused. Retry step continues with the saved handoff." });
      } catch (e) { const step = this.get(id)?.steps.find(s => s.id === sid); if (step?.attempt === attempt && step.status === "timing_out") this.update(id, sid, { timeoutError: message(e), detail: `Could not confirm agent shutdown: ${message(e)}. Retry stop, or stop it manually and retry.` }); }
      finally { this.timeoutBusy.delete(key); cx.notify(); }
    });
  }
  setPaused(id, paused, cx) {
    const run = this.get(id);
    if (!run || this.deletion(run.workflow) || !canPauseRun(run) || Boolean(run.paused) === paused) return;
    this.update(id, null, { paused });
    if (!paused) this.tick(cx);
  }
  cancel(id, cx) {
    const r = this.get(id);
    if (!r) return;
    this.update(id, null, { cancelled: true, paused: false, cancelError: null });
    for (const s of r.steps) if (s.status === "queued") this.update(id, s.id, { status: "cancelled", detail: "Cancelled before launch" });
    if (this.cancelBusy.has(id)) return;
    this.cancelBusy.add(id);
    cx.spawn(async cx => {
      try {
        const steps = this.get(id).steps.filter(s => s.terminal || s.launchPending || s.launchUnresolved || ["running", "needs_input", "submitting", "launching", "saving_context", "failed", "timing_out", "timeout", "cancelling"].includes(s.status));
        const stop = async s => {
          const completed = s.status === "complete";
          if (!completed) this.update(id, s.id, { status: "cancelling" });
          if (!s.terminal && s.launchPending) { this.update(id, s.id, { detail: "Waiting for the starting tab so its agents can be stopped." }); return; }
          await this.stopStepAgents(r, s);
          const current = this.get(id)?.steps.find(step => step.id === s.id);
          if (current && !completed) this.update(id, s.id, { status: "cancelled", detail: "Cancelled" });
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
  }
  retry(id, sid, cx, rerun = false) {
    const r = this.get(id), s = r?.steps.find(s => s.id === sid);
    if (!s || this.isBusy(id, sid) || r.cancelled || this.deletion(r.workflow)) return;
    if (rerun) {
      if (hasUnfinishedRun(this.all(), r.workflow, r.space, id)) throw new Error("Finish or cancel the other run of this workflow in this space before rerunning a step.");
      if (s.status !== "complete" || r.steps.some(step => step.upstream.includes(sid))) throw new Error("Only a completed final step can be rerun. Start a new run to repeat earlier work.");
      if (r.steps.some(step => step.status !== "complete")) throw new Error("Recover or complete all steps before rerunning the final step.");
    } else if (!["failed", "timeout", "needs_input"].includes(s.status)) return;
    this.busy.add(stepKey(id, sid));
    cx.spawn(async cx => {
      try {
        await this.stopStepAgents(r, s);
        const current = this.get(id), step = current?.steps.find(step => step.id === sid);
        if (!current || current.cancelled || this.deletion(current.workflow) || step?.attempt !== s.attempt) return;
        if (rerun && hasUnfinishedRun(this.all(), r.workflow, r.space, id)) {
          this.update(id, sid, { detail: "Another run of this workflow started while stopping the previous session. Finish that run before rerunning this step." });
          return;
        }
        this.update(id, sid, { status: "queued", terminal: null, tab: null, submittedTurn: null, blockedTurn: null, launched: null, agentExitedAt: null, timedOutAt: null, timeoutPhase: null, timeoutError: null, timeoutStoppedAt: null,
          stopTargets: null, timeoutTargets: null, launchPending: false, launchUnresolved: false,
          submittedPrompt: null, submitted: null, taskFinishedAt: null, completion: null, handoffDeadline: null, handoff: null, sharedFileWindow: !rerun && step.sharedFileWindow, fileBaseline: rerun ? null : s.fileBaseline, recaptureBaseline: null, captureRound: 0, finished: null,
          resultHistory: s.handoff ? [...(s.resultHistory ?? []), { attempt: s.attempt, path: s.handoff.path, notesPath: s.handoff.notesPath, summaryStatus: s.handoff.summaryStatus, finished: s.finished }].slice(-10) : s.resultHistory,
          checkpoint: rerun ? null : s.checkpoint, retryContext: rerun ? null : s.checkpoint ?? s.retryContext,
          checkpointHistory: s.checkpoint ? [...(s.checkpointHistory ?? []).filter(report => report.attempt !== s.checkpoint.attempt), s.checkpoint].slice(-10) : s.checkpointHistory,
          attempt: s.attempt + 1, detail: rerun ? "Rerun queued in a fresh session" : s.checkpoint ? "Retry queued with the saved progress report" : "Retry queued in a fresh session" });
      } catch (e) { this.update(id, sid, { detail: `Could not stop previous session: ${message(e)}. Stop it in its tab before Retry.` }); }
      finally { this.busy.delete(stepKey(id, sid)); cx.notify(); }
    });
  }
  async stopStepAgents(run, original) {
    let step = this.get(run.id)?.steps.find(s => s.id === original.id);
    if (!step || step.attempt !== original.attempt) return;
    if (!step.terminal && step.tabName) {
      const tab = spaces().find(space => space.id === run.space)?.tabs.find(tab => tab.name === step.tabName);
      const pane = tab && panes().find(p => p.tab === tab.id && p.terminal);
      if (pane) { this.update(run.id, step.id, { terminal: pane.terminal, tab: tab.id, launchUnresolved: false }); step = this.get(run.id).steps.find(s => s.id === step.id); }
    }
    if (!step.terminal) {
      if (step.launchPending || step.launchUnresolved) throw new Error("The previous launch is unresolved. Inspect its tab before retrying shutdown.");
      return;
    }
    const root = step.terminal, machine = machineOf(root) ?? run.machine ?? null;
    const targets = new Map((step.stopTargets ?? []).map(t => [t.address, t]));
    // Older in-progress timeout snapshots persisted only terminal addresses.
    for (const address of step.timeoutTargets ?? []) {
      if (!targets.has(address)) targets.set(address, { address });
    }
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
        try { const stopped = await json("hc", ["get", target.address], 3000); if (stopped.state !== "finished") throw new Error(`Agent ${target.address} is still live.`); } catch (e) { if (!absent(e)) throw e; }
      }));
      const errors = results.filter(result => result.status === "rejected").map(result => message(result.reason));
      if (errors.length) throw new Error(errors.join("; "));
      if (discoveryError) throw new Error(`Could not verify child-agent shutdown: ${message(discoveryError)}`);
      const current = await machineTerminals(machine); expand(current);
      if (!current.some(t => targets.has(t.address) && t.state !== "finished")) return;
    }
    throw new Error("Child agents are still starting or stopping. Retry shutdown before continuing.");
  }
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
  }
  processDeletion(id, cx) {
    if (this.deleteBusy.has(id)) return;
    this.deleteBusy.add(id); this.updateDeletion(id, { state: "running", owner: this.owner, lease: Date.now() });
    cx.spawn(async cx => {
      try {
        const job = this.deletion(id), runs = this.all().filter(r => r.workflow === id);
        for (const on of job.machines ?? []) if (on && !machines().some(m => m.name === on && m.layout === "ready")) throw new Error(`Machine ${on} is offline. Connect it to remove its workflow agents.`);
        const runIds = [...new Set([...job.runIds, ...runs.map(r => r.id)])], targets = { ...job.targets };
        let artifactRoots = artifactLocations(job.artifactRoots, [...((shared(OWNERSHIP) ?? {})[id] ?? []), ...runs]);
        for (const r of runs) {
          r.cancelled = true; r.deleting = true; this.save(r);
          for (const s of r.steps) {
            if (!s.terminal && s.tabName) {
              const tab = spaces().find(space => space.id === r.space)?.tabs.find(tab => tab.name === s.tabName);
              const pane = tab && panes().find(p => p.tab === tab.id && p.terminal);
              if (pane) { Object.assign(s, { terminal: pane.terminal, tab: tab.id, launchPending: false, launchUnresolved: false }); this.update(r.id, s.id, s); }
            }
            if (s.terminal) targets[s.terminal] = { ...targets[s.terminal], address: s.terminal, tab: s.tab, space: r.space };
          }
        }
        // Filter on Core labels, rather than names: also finds retired retry attempts
        // and agents from older runs no longer present in the displayed history.
        for (const [label, value] of [...labelKeys("workflow").map(key => [key, id]), ...runIds.flatMap(rid => labelKeys("run").map(key => [key, rid]))]) {
          const list = await json("hc", ["ls", "--all", "--label", `${label}=${value}`]);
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
          const adopted = !workflowLabel(labels, "workflow") && !workflowLabel(labels, "run") && target.tab && target.space && labels["herdr.tab"] === target.tab.split("/").pop() && labels["herdr.space"] === target.space.split("/").pop();
          const child = target.parent && targets[target.parent] && parentOf({ ...t, address: target.address }) === target.parent
            && target.created === t.created_ms && !workflowLabel(labels, "workflow") && !workflowLabel(labels, "run");
          if (!owned && !adopted && !child) throw new Error(`Agent ${target.address} no longer belongs to this workflow. It was left untouched; inspect its tab before retrying deletion.`);
          if (workflowLabel(labels, "workflow") === id && workflowLabel(labels, "run") && t.cwd) {
            const run = workflowLabel(labels, "run"), machine = target.address.includes("/") ? target.address.slice(0, target.address.lastIndexOf("/")) : null;
            if (!runIds.includes(run)) runIds.push(run);
            if (!artifactRoots.some(root => root.run === run)) artifactRoots = artifactLocations(artifactRoots, [{ id: run, machine, folder: t.cwd }]);
            this.updateDeletion(id, { artifactRoots, runIds });
          }
          if (t.state !== "finished") { try { await json("hc", ["kill", target.address]); } catch (e) { if (!absent(e)) throw e; } }
          try { await json("hc", ["rm", target.address]); } catch (e) { if (!absent(e)) throw e; }
          target.removed = true; this.updateDeletion(id, { targets });
        }
        const current = this.all().filter(r => r.workflow === id);
        const pending = current.flatMap(r => r.steps).filter(s => s.launchPending || s.launchUnresolved || s.status === "launching" && s.launchPending == null && !s.terminal);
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
          const preserveDirectories = terminals().some(t => !targets[t.address] && [t.cwd, t.foreground?.cwd].some(cwd => typeof cwd === "string" && (cwd.replace(/\\/g, "/").includes("/" + location.relative + "/") || cwd.replace(/\\/g, "/").endsWith("/" + location.relative))));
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
  }
}
