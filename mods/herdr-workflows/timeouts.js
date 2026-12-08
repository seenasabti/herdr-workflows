import { statusIs } from "./status.js";
import { json, message } from "./core.js";
import { CHECKPOINT_GRACE, newCheckpoint, captureProgress, saveCheckpoint, handoffPrompt, readHandoff } from "./checkpoint.js";

// Runner methods for a step's time limit: save a progress report, then stop its agents.
export const timeouts = {
  tracksBudget(s) {
    return s && (statusIs(s.status, "live")
      || s.status === "failed" && !s.agentExitedAt && (s.terminal || s.launchPending || s.launchUnresolved));
  },
  overdue(s) {
    return this.tracksBudget(s) && Number.isFinite(s.launched) && Date.now() >= s.launched + s.timeout * 60000;
  },
  beginTimeout(id, sid, cx) {
    const r = this.get(id), s = r?.steps.find(s => s.id === sid);
    if (!s || r.cancelled || this.deletion(r.workflow) || !this.overdue(s)) return;
    const checkpoint = newCheckpoint(r, s), attempt = s.attempt, key = JSON.stringify([id, sid, attempt]);
    // Claim the timeout and persist a baseline handoff before any asynchronous
    // work. Late Core completions cannot release a dependent step after this.
    const checkpointUntil = Date.now() + CHECKPOINT_GRACE;
    this.update(id, sid, { status: "timing_out", timedOutAt: Date.now(), timeoutPhase: "checkpoint", checkpointUntil,
      checkpointOwner: this.owner, checkpoint, timeoutError: null, timeoutStoppedAt: null, detail: "Time limit reached. Saving progress before stopping the agent…" });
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
        if (current() && s.terminal && report.resultFile) {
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
            try { report = await readHandoff(r, report, waitForPublication); }
            catch (e) { report.errors.push(`Final output: ${message(e)}`); }
          }
        }
        await write();
      } catch (e) { report.errors.push(message(e)); persist(report); }
      finally { this.checkpointBusy.delete(key); if (this.get(id)?.steps.find(s => s.id === sid)?.attempt === attempt) this.stopTimedOut(id, sid, cx); cx.notify(); }
    });
  },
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
        step = this.adoptStepTab(r, step);
        if (!step.terminal && (step.launchPending || step.launchUnresolved)) {
          if (step.launchUnresolved) throw new Error("The original launch is unresolved. Inspect the space’s tabs before retrying shutdown.");
          this.update(id, sid, { detail: "Time limit reached. Waiting for the starting tab so its agent can be stopped." }); return;
        }
        await this.stopStepAgents(r, step);
        const live = this.get(id), latest = live?.steps.find(s => s.id === sid);
        if (!live?.cancelled && latest?.attempt === attempt && latest.status === "timing_out") this.update(id, sid, { status: "timeout", timeoutPhase: "stopped", timeoutStoppedAt: Date.now(),
          detail: "Time limit reached. Progress report saved and agent stopped. New steps are paused. Retry step continues with the saved handoff." });
      } catch (e) {
        const step = this.get(id)?.steps.find(s => s.id === sid);
        if (step?.attempt === attempt && step.status === "timing_out") this.update(id, sid, { timeoutError: message(e),
          detail: `Could not confirm agent shutdown: ${message(e)}. Retry stop, or stop it manually and retry.` });
      }
      finally { this.timeoutBusy.delete(key); cx.notify(); }
    });
  },
};
