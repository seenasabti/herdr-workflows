// Every step status, and what it means for scheduling, budgets and Activity.
//   active        the run is unfinished while a step has this status
//   slot          occupies one of the run's parallel slots
//   halts         no new steps launch while a step has this status
//   live          an agent session is starting or working; the step's time limit runs
//   awaitingTurn  the prompt was sent and Core is tracking its turn
//   delivering    Herdr is opening the tab or sending the prompt
//   working       an agent or Herdr is acting on the step right now
//   attention     Activity asks the user to look at it
// "paused" is only a run status: queued steps wait for Resume.
export const STATUS = {
  queued: { title: "Queued", icon: "clock", tone: "muted", active: true },
  launching: { title: "Starting", icon: "spinner", tone: "working", active: true, slot: true, live: true, delivering: true, working: true },
  submitting: { title: "Starting", icon: "spinner", tone: "working", active: true, slot: true, live: true, awaitingTurn: true, delivering: true, working: true },
  running: { title: "Running", icon: "spinner", tone: "working", active: true, slot: true, live: true, awaitingTurn: true, working: true },
  needs_input: { title: "Needs input", icon: "alert", tone: "blocked", active: true, slot: true, live: true, awaitingTurn: true, working: true, attention: true },
  saving_context: { title: "Saving handoff", icon: "spinner", tone: "working", active: true, slot: true, working: true },
  result_missing: { title: "Result missing", icon: "alert", tone: "blocked", active: true, halts: true, attention: true },
  timing_out: { title: "Saving & stopping", icon: "spinner", tone: "blocked", active: true, halts: true, working: true, attention: true },
  cancelling: { title: "Stopping", icon: "spinner", tone: "muted", active: true, halts: true, working: true },
  failed: { title: "Failed", icon: "alert", tone: "blocked", halts: true, attention: true },
  timeout: { title: "Timed out", icon: "alert", tone: "blocked", halts: true, attention: true },
  complete: { title: "Complete", icon: "check", tone: "done" },
  cancelled: { title: "Cancelled", icon: "stop", tone: "muted" },
  paused: { title: "Paused", icon: "pause", tone: "muted" }
};
export const statusIs = (status, flag) => STATUS[status]?.[flag] === true;
const having = flag => Object.keys(STATUS).filter(status => STATUS[status][flag]);
export const ACTIVE = having("active");
export const LIVE = having("live");
export const AWAITING_TURN = having("awaitingTurn");
export const DELIVERING = having("delivering");
export const WORKING = having("working");
export const ATTENTION = having("attention");
// A failed or timed-out step still needs Retry or Cancel before the run ends.
export const UNFINISHED = [...ACTIVE, "failed", "timeout"];
