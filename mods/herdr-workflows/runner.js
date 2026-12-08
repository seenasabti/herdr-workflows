import { spaces, focused, panes, shared, setShared, terminals, checking } from "herdr";
import { copy, uid, readySteps, validate, argvFor, completed, hasUnfinishedRun, canPauseRun } from "./graph.js";
import { statusIs } from "./status.js";
import { RUNS, DELETIONS, LEASES, stepKey } from "./keys.js";
import { message } from "./core.js";
import { contextMode, fallbackHandoff, formatHandoff, storedReport } from "./context.js";
import { dependencyMode } from "./dependencies.js";
import { newArtifactStore, rememberArtifacts } from "./artifacts.js";
import { delivery } from "./delivery.js";
import { capture, captureDelay, CAPTURE_EXHAUSTED } from "./capture.js";
import { timeouts } from "./timeouts.js";
import { shutdown } from "./shutdown.js";
import { deletion } from "./deletion.js";

export { RUNS, CAPS, LIBRARY, DRAFT, DELETIONS, LEASES } from "./keys.js";
// A runner owns a run until its lease is this old; it renews well before then.
const LEASE_TIMEOUT = 12000, LEASE_RENEWAL = 4000;

// One owner per run, even if the mod is opened in another slot/window.
export class Runner {
  constructor() {
    this.owner = uid();
    // Work in flight in this runner, so a tick never starts the same work twice.
    this.busy = new Set(); this.cancelBusy = new Set(); this.deleteBusy = new Set();
    this.checkpointBusy = new Set(); this.timeoutBusy = new Set(); this.handoffBusy = new Set();
  }
  isBusy(id, sid) { return this.busy.has(stepKey(id, sid)); }
  // Ownership heartbeats live in their own small key, so renewing one never
  // rewrites the run history that every mod re-renders from.
  leaseOf(run) { return (shared(LEASES) ?? {})[run.id] ?? 0; }
  renewLease(id, force = false) {
    const leases = shared(LEASES) ?? {}, now = Date.now();
    if (!force && now - (leases[id] ?? 0) < LEASE_RENEWAL) return;
    const current = Object.fromEntries(Object.entries(leases).filter(([, at]) => now - at < LEASE_TIMEOUT));
    setShared(LEASES, { ...current, [id]: now });
  }
  all() { return shared(RUNS) ?? []; }
  get(id) { return this.all().find(r => r.id === id); }
  save(run) {
    if (this.deletion(run.workflow)?.state === "complete") return;
    const all = [run, ...this.all().filter(r => r.id !== run.id)];
    const live = all.filter(r => r.deleting || r.steps.some(s => statusIs(s.status, "active") || this.tracksBudget(s)));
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
    const steps = w.steps.map(s => {
      const agent = agents.find(a => a.key === s.agent);
      return { ...copy(s), upstreamContext: contextMode(s), argv: argvFor(agent, s.model, agent, s), status: "queued", attempt: 0 };
    });
    const r = { id: uid(), workflow: w.id, name: w.name, ...(w.brief?.trim() ? { brief: w.brief.trim() } : {}), space: space.id, spaceName: space.name, machine: space.machine, folder,
      created: Date.now(), updated: Date.now(), owner: this.owner, steps };
    r.artifactStore = newArtifactStore(); rememberArtifacts(r);
    this.save(r); this.renewLease(r.id, true); return r;
  }
  tick(cx) {
    if (checking()) return;
    for (const job of Object.values(shared(DELETIONS) ?? {})) {
      if (job.state === "complete" && (job.targets || job.artifactRoots || job.runIds || job.machines)) this.completeDeletion(job.id);
      if (!["queued", "running"].includes(job.state)) continue;
      if (job.owner !== this.owner && Date.now() - (job.lease ?? 0) < LEASE_TIMEOUT) continue;
      this.updateDeletion(job.id, { owner: this.owner, lease: Date.now() });
      if (!this.deleteBusy.has(job.id)) this.processDeletion(job.id, cx);
    }
    for (const r of this.all()) {
      if (r.deleting || this.deletion(r.workflow)) continue;
      if (!r.steps.some(s => statusIs(s.status, "active") || this.tracksBudget(s))) continue;
      if (r.owner !== this.owner && Date.now() - this.leaseOf(r) < LEASE_TIMEOUT) continue;
      if (r.owner !== this.owner) {
        r.owner = this.owner;
        // A source reload may leave a spawn/send already in flight. Never repeat it.
        const detail = "App or mod reloaded during delivery. Open the existing tab and inspect it; retry explicitly to start a fresh session.";
        for (const s of r.steps) if (statusIs(s.status, "delivering")) Object.assign(s, { status: "failed", detail });
        this.save(r); this.renewLease(r.id, true);
      } else this.renewLease(r.id);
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
          && r.steps.some(child => child.status === "queued" && child.upstream.includes(s.id) && dependencyMode(child, s.id) === "summary_files"))) {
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
  setPaused(id, paused, cx) {
    const run = this.get(id);
    if (!run || this.deletion(run.workflow) || !canPauseRun(run) || Boolean(run.paused) === paused) return;
    this.update(id, null, { paused });
    if (!paused) this.tick(cx);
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
        const previousResult = s.handoff && { attempt: s.attempt, path: s.handoff.path, resultPath: s.handoff.resultSource?.path,
          summaryStatus: s.handoff.summaryStatus, finished: s.finished };
        this.update(id, sid, { status: "queued", terminal: null, tab: null, submittedTurn: null, blockedTurn: null, launched: null,
          agentExitedAt: null, timedOutAt: null, timeoutPhase: null, timeoutError: null, timeoutStoppedAt: null,
          stopTargets: null, launchPending: false, launchUnresolved: false,
          submitted: null, taskFinishedAt: null, completion: null, handoffDeadline: null, handoff: null,
          sharedFileWindow: !rerun && step.sharedFileWindow, fileBaseline: rerun ? null : s.fileBaseline, recaptureBaseline: null, captureRound: 0, finished: null,
          resultHistory: previousResult ? [...(s.resultHistory ?? []), previousResult].slice(-10) : s.resultHistory,
          // The retry prompt carries the latest progress report; history keeps only where each one was saved.
          checkpoint: null, retryContext: rerun ? null : s.checkpoint ?? s.retryContext,
          checkpointHistory: s.checkpoint ? [...(s.checkpointHistory ?? []).filter(report => report.attempt !== s.checkpoint.attempt), storedReport(s.checkpoint)].slice(-10) : s.checkpointHistory,
          attempt: s.attempt + 1, detail: rerun ? "Rerun queued in a fresh session" : s.checkpoint ? "Retry queued with the saved progress report" : "Retry queued in a fresh session" });
      } catch (e) { this.update(id, sid, { detail: `Could not stop previous session: ${message(e)}. Stop it in its tab before Retry.` }); }
      finally { this.busy.delete(stepKey(id, sid)); cx.notify(); }
    });
  }
}
// The runner's other methods live with the work they do.
Object.assign(Runner.prototype, delivery, capture, timeouts, shutdown, deletion);
