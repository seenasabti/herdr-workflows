import { spaces } from "herdr";
import { uid, occupiesSlot, completed } from "./graph.js";
import { renameStepTab, stepTabTitle } from "./tab-names.js";
import { statusIs } from "./status.js";
import { stepKey } from "./keys.js";
import { json, message, rejectedWithoutTyping, startupOutputUnsettled, parentReply, settledParentTurn } from "./core.js";
import { retryPrompt } from "./checkpoint.js";
import { needsFileTracking, snapshotWorktree, handoffInstruction, withUpstreamContext } from "./context.js";
import { rememberArtifacts } from "./artifacts.js";
import { label } from "./identity.js";
import { withTaskContext } from "./task-context.js";
import { resolveResultStore, prepareResultFile } from "./result-file.js";

const STARTUP_DELIVERY_LIMIT = 60000, MAX_STATUS_MISMATCHES = 4;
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

// Runner methods that open a step's tab, deliver its prompt once and follow its turn.
export const delivery = {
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
    // Keep a unique lookup key for adoptStepTab until we have both IDs.
    const title = stepTabTitle(run, queued);
    const tabName = `${title} · ${uid()}`;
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
        const store = await resolveResultStore(r);
        if (!preparing()) return;
        r.resultStore = store; this.update(id, null, { resultStore: store }); rememberArtifacts(r);
        const argv = await prepareResultFile(r, s);
        if (!preparing()) return;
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
          const opened = await json("herdr-app", ["do", "tab.new", JSON.stringify({ name: tabName, space: r.space, folder: r.folder, argv, focus: false })], 90000);
          if (!opened?.terminal || !opened.tab) throw new Error("Herdr did not return the new tab and terminal. Inspect the tab list before retrying.");
          this.update(id, sid, { tab: opened.tab, terminal: opened.terminal, launchUnresolved: false });
          const current = spaces().find(space => space.id === r.space)?.tabs.find(t => t.id === opened.tab);
          renameStepTab(current, tabName, title);
          return opened;
        });
        if (tab === undefined) return;
        if (this.get(id)?.steps.find(s => s.id === sid)?.status === "timing_out") { this.stopTimedOut(id, sid, cx); return; }
        // Label the exact attempt before submitting; assists inspection and duplicate diagnosis.
        await json("hc", ["label", tab.terminal, `${label("workflow")}=${r.workflow}`, `${label("run")}=${id}`, `${label("step")}=${sid}`, `${label("attempt")}=${s.attempt}`]);
        this.update(id, sid, { launchPending: false });
        const prompt = handoffInstruction(r, s, withUpstreamContext(r, s, withTaskContext(r, s, retryPrompt(s))));
        const deadline = Date.now() + STARTUP_DELIVERY_LIMIT;
        const currentDelivery = () => {
          const current = this.get(id), step = current?.steps.find(step => step.id === sid);
          if (!current || current.owner !== this.owner || step?.attempt !== attempt || current.deleting || this.deletion(current.workflow)) return null;
          if (current.cancelled) { this.cancel(id, cx); return null; }
          if (!statusIs(step.status, "delivering")) return null;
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
          if (!boot.ended || boot.reason !== "status" || !["idle", "done"].includes(boot.status)) {
            throw new Error("CLI did not become ready within 60 seconds. Open its tab and resolve startup, then Retry.");
          }
          this.update(id, sid, { status: "submitting", detail: "Waiting for CLI readiness and submitting this step’s prompt…" });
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
        // Only a startup that Core reported as blocked needs the user; any other failure is a failure.
        const text = message(e), blocked = e.kind === "blocked";
        if (current.cancelled) this.cancel(id, cx);
        else if (!["timing_out", "timeout"].includes(step.status)) this.update(id, sid, blocked
          ? { status: "needs_input", detail: "CLI needs input before the prompt could be submitted. Open its tab, resolve it, then Retry in a fresh session." }
          : { status: "failed", detail: `${text}\nOpen the tab to inspect; Retry starts a fresh session.` });
      } finally {
        const current = this.get(id), step = current?.steps.find(s => s.id === sid);
        if (current?.owner === this.owner && step?.attempt === attempt) this.update(id, sid, { launchPending: false });
        this.busy.delete(stepKey(id, sid));
        if (current?.owner === this.owner && current.cancelled && !this.deletion(current.workflow)) this.cancel(id, cx);
        cx.notify();
      }
    });
  },
  async accept(id, sid, wait, baseline, cx) {
    const r = this.get(id), s = r?.steps.find(s => s.id === sid);
    if (!s || r.cancelled || !wait || !statusIs(s.status, "awaitingTurn")) return;
    if (this.overdue(s)) { this.beginTimeout(id, sid, cx); return; }
    if (!parentReply(wait, s.terminal)) return;
    if (completed(wait, baseline)) {
      wait = await settledParentTurn(s, wait, () => this.ownsActiveAttempt(id, s));
      if (!this.ownsActiveAttempt(id, s)) return;
      if (this.overdue(s)) { this.beginTimeout(id, sid, cx); return; }
      if (!wait) {
        this.update(id, sid, { status: "running", detail: "Waiting for the step agent to finish with its helpers…" });
        return;
      }
    }
    if (completed(wait, baseline)) {
      this.update(id, sid, { status: "saving_context", taskFinishedAt: Date.now(), completion: wait, handoffDeadline: Date.now() + 20000,
        detail: "Task complete. Saving its result and any file changes…" });
      this.collectHandoff(id, sid, cx);
    }
    else if (wait.reason === "exit") this.update(id, sid, { status: "failed", agentExitedAt: Date.now(),
      detail: `Agent exited (${wait.exit_code ?? wait.signal ?? "lost"}) before a verified completion. Open the tab, then Retry.` });
    else if (wait.status === "blocked") this.update(id, sid, { status: "needs_input", blockedTurn: wait.turn, blockedAt: s.blockedAt ?? Date.now(),
      detail: "Needs input — open the tab and answer the agent. Dependents stay queued." });
    else if (wait.status === "error") this.update(id, sid, { status: "failed", detail: "Agent reported an error. Open the tab to inspect, then Retry." });
    else if (wait.reason === "not_started") this.update(id, sid, { status: "failed",
      detail: "Core could not confirm that the submitted prompt started. Inspect the tab before Retry; the prompt will not be sent twice." });
    else this.update(id, sid, { status: "running", detail: "Waiting for this prompt’s Core turn to complete" });
  },
  ownsActiveAttempt(id, previous) {
    const run = this.get(id), step = run?.steps.find(s => s.id === previous.id);
    return run?.owner === this.owner && !run.cancelled && !run.deleting && step?.attempt === previous.attempt
      && step.terminal === previous.terminal && statusIs(step.status, "awaitingTurn");
  },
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
  },
};
