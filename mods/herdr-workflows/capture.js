import { completed } from "./graph.js";
import { statusIs } from "./status.js";
import { message } from "./core.js";
import { collectStepHandoff, fallbackHandoff, formatHandoff, storedHandoff } from "./context.js";

const CAPTURE_BACKOFF = [5000, 15000];
export const captureDelay = step => CAPTURE_BACKOFF[step.captureRound ?? 0];
export const CAPTURE_EXHAUSTED = "Automatic result capture stopped. Check the step’s output, then use Recapture result to try again.";

// Runner methods that save a finished step's result, and recover one that went missing.
export const capture = {
  finishHandoff(id, sid, report) {
    const run = this.get(id), step = run?.steps.find(s => s.id === sid);
    if (!run || run.cancelled || this.deletion(run.workflow) || step?.status !== "saving_context" || step.attempt !== report.attempt) return;
    const missing = report.summaryStatus === "unavailable";
    const delay = captureDelay(step);
    let detail = report.summaryStatus === "not_requested" ? "Task complete. File-change report saved." : "Task result captured";
    if (missing) detail = delay === undefined ? CAPTURE_EXHAUSTED
      : `Task finished. Retrying result capture in ${delay / 1000}s. Following steps will resume after capture.`;
    this.update(id, sid, { status: missing ? "result_missing" : "complete", handoff: storedHandoff(report), fileBaseline: null, recaptureBaseline: null, finished: Date.now(), detail });
  },
  recapture(id, sid, cx) {
    const run = this.get(id), step = run?.steps.find(step => step.id === sid);
    if (!run || run.cancelled || this.deletion(run.workflow)
      || !(step?.status === "result_missing" || step?.status === "complete" && step.handoff?.summaryStatus === "unavailable")) return;
    if (!completed(step.completion, step.submittedTurn)) throw new Error("This attempt has no verified task completion to recapture.");
    if (run.owner !== this.owner && run.steps.some(step => statusIs(step.status, "working"))) throw new Error("Wait for the active step before recapturing a result.");
    this.update(id, null, { owner: this.owner }); this.renewLease(id, true);
    this.startRecapture(id, step, cx);
  },
  startRecapture(id, step, cx) {
    const prior = step.handoff;
    this.update(id, step.id, { status: "saving_context", captureRound: (step.captureRound ?? 0) + 1, handoffDeadline: Date.now() + 20000,
      recaptureBaseline: { files: prior?.files ?? null, observedFiles: prior?.observedFiles, root: prior?.root, warnings: prior?.warnings },
      detail: "Recovering the completed reply without rerunning the task…" });
    this.collectHandoff(id, step.id, cx);
  },
  collectHandoff(id, sid, cx) {
    const run = this.get(id), step = run?.steps.find(s => s.id === sid), key = JSON.stringify([id, sid, step?.attempt, step?.captureRound]);
    if (!run || run.cancelled || this.deletion(run.workflow) || step?.status !== "saving_context" || this.handoffBusy.has(key)) return;
    this.handoffBusy.add(key);
    const valid = () => {
      const r = this.get(id), s = r?.steps.find(s => s.id === sid);
      return r && r.owner === this.owner && !r.cancelled && !this.deletion(r.workflow) && s?.status === "saving_context"
        && s.attempt === step.attempt && s.captureRound === step.captureRound && Date.now() < s.handoffDeadline;
    };
    cx.spawn(async cx => {
      try {
        const sharedFileWindow = () => this.get(id)?.steps.find(s => s.id === sid)?.sharedFileWindow;
        const report = await collectStepHandoff(run, step, valid, ms => cx.sleep(ms), step.recaptureBaseline, sharedFileWindow);
        if (report && valid()) this.finishHandoff(id, sid, report);
      } catch (e) { if (valid()) { const report = fallbackHandoff(run, step, message(e)); report.text = formatHandoff(report, step); this.finishHandoff(id, sid, report); } }
      finally { this.handoffBusy.delete(key); cx.notify(); }
    });
  },
};
