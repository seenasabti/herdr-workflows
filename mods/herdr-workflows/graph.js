import { applyExecutionArgs, executionOptions, normalizeSpeed, cursorModelId, CURSOR_HOOK_MISSING } from "./execution.js";
import { dependencyMode, dependencyRequest, requestError, setDependencyRequest, setUpstream } from "./dependencies.js";
import { statusIs, UNFINISHED } from "./status.js";
export const MAX_STEP_TIMEOUT_MINUTES = 360;
// The workflow brief reaches every step, so it stays short.
export const BRIEF_LIMIT = 4000;
export const copy = x => JSON.parse(JSON.stringify(x));
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
export function hasUnfinishedRun(runs, workflow, space, exceptId) {
  return runs.some(r => r.id !== exceptId && r.workflow === workflow && r.space === space && !r.cancelled
    && r.steps.some(s => UNFINISHED.includes(s.status)));
}
const UNTITLED = "Untitled workflow", NEW_STEP = "New step";
const STEP_DEFAULTS = { model: "", speed: "", reasoningEffort: "", upstreamContext: "summary_files", timeout: 30 };
export function step(agent = "") {
  return { id: uid(), name: NEW_STEP, prompt: "", agent, ...STEP_DEFAULTS, upstream: [] };
}
export function workflow(agent = "") {
  return { id: uid(), name: UNTITLED, steps: [step(agent)] };
}
// New and the draft shown after deletion can already have an agent.
export function isBlankDraft({ name, brief, steps }) {
  if (name.trim() !== UNTITLED || brief?.trim() || steps.length > 1) return false;
  const [s] = steps;
  if (!s) return true;
  return s.name.trim() === NEW_STEP && !s.prompt.trim() && !s.upstream.length && (s.modelMode ?? "default") === "default"
    && Object.entries(STEP_DEFAULTS).every(([key, value]) => s[key] === value);
}
// An editable example. Each step's result reaches the steps that wait for
// it, so nothing is written into the project except the change itself.
export function starterWorkflow(agent = "") {
  const [plan, build, review] = [
    ["Plan", "TL;DR: Plan the change before anyone edits code.\n\nInspect the project and write a concise implementation plan: the changes needed, the files involved and how to verify them. Do not edit files."],
    ["Build", "TL;DR: Implement the plan and check it.\n\nFollow the plan from the Plan step. Make the changes, run the relevant checks, and report what changed and what the checks showed."],
    ["Review", "TL;DR: Review the change against the plan.\n\nCompare the Build step’s changes with the plan. Check correctness and edge cases in the diff, and report any remaining issues, most important first."]
  ].map(([name, prompt]) => ({ ...step(agent), name, prompt }));
  build.upstream = [plan.id];
  review.upstream = [plan.id, build.id];
  return { id: uid(), name: "Plan, build, review", steps: [plan, build, review] };
}
export function ordered(steps) {
  const result = [], done = new Set();
  while (result.length < steps.length) {
    // Display one valid topological order using saved step priority: take the first ready
    // step after each completion, rather than grouping whole depth layers.
    const next = steps.find(s => !done.has(s.id) && s.upstream.every(id => done.has(id)));
    if (!next) return [...result, ...steps.filter(s => !done.has(s.id))];
    result.push(next); done.add(next.id);
  }
  return result;
}
// Every step that waits for this one, directly or through other steps.
export function dependents(steps, id) {
  const found = new Set([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const s of steps) if (!found.has(s.id) && s.upstream.some(parent => found.has(parent))) { found.add(s.id); grew = true; }
  }
  found.delete(id);
  return found;
}
export function isChain(steps) {
  const list = ordered(steps);
  return list.every((s, i) => s.upstream.length === (i ? 1 : 0) && (!i || s.upstream[0] === list[i - 1].id));
}
export function reorderSteps(steps, id, position) {
  const list = ordered(steps), from = list.findIndex(s => s.id === id);
  if (from < 0) throw new Error("Select a step to move.");
  if (!Number.isInteger(position) || position < 0 || position >= list.length) throw new Error(position < 0 ? "This step is already first." : "This step is already last.");
  if (from === position) return copy(list);
  const broken = validate({ name: "Workflow", steps }).find(e => e.startsWith("Cycle") || e.includes("missing step") || e.includes("Duplicate step IDs"));
  if (broken) throw new Error("Fix the workflow’s connections before reordering steps.");
  const chain = isChain(list), result = copy(list);
  const [moving] = result.splice(from, 1); result.splice(position, 0, moving);
  if (chain) result.forEach((s, i) => setUpstream(s, i ? [result[i - 1].id] : []));
  else {
    const indexes = new Map(result.map((s, i) => [s.id, i]));
    for (const s of result) for (const parent of s.upstream) if (indexes.get(parent) >= indexes.get(s.id)) {
      const name = result.find(p => p.id === parent)?.name || "its upstream step";
      throw new Error(`“${s.name}” must stay after “${name}”. Change its connections to move it there.`);
    }
  }
  return result;
}
// Restore on a copy first: connections edited since removal may now conflict
// with the removed step's old edges. A failed Undo must leave both snapshots intact.
export function restoreRemovedStep(steps, removed) {
  if (steps.some(s => s.id === removed.step.id)) throw new Error("Cannot restore this step because its ID is already in use. Your current workflow was kept.");
  const result = copy(steps), restored = copy(removed.step);
  const ids = new Set(result.map(s => s.id));
  setUpstream(restored, restored.upstream.filter(id => ids.has(id)));
  result.splice(Math.min(removed.index, result.length), 0, restored);
  for (const s of result) {
    const original = removed.links.find(link => link.id === s.id);
    const index = original?.upstream.indexOf(restored.id) ?? -1;
    if (index >= 0 && !s.upstream.includes(restored.id)) {
      s.upstream.splice(Math.min(index, s.upstream.length), 0, restored.id);
      setDependencyRequest(s, restored.id, dependencyRequest(original, restored.id));
    }
  }
  const broken = validate({ name: "Workflow", steps: result }).find(e => e.startsWith("Cycle") || e.includes("missing step") || e.includes("Duplicate step IDs"));
  if (broken) throw new Error("Cannot restore this step because its old connections conflict with your current workflow. Your edits were kept. Adjust the connections, then Undo again.");
  return result;
}
export function validate(w, agents) {
  const errors = [], ids = new Set(w.steps.map(s => s.id));
  if (!w.name.trim()) errors.push("Give this workflow a name.");
  if ((w.brief ?? "").length > BRIEF_LIMIT) errors.push(`Keep the workflow brief within ${BRIEF_LIMIT.toLocaleString("en-US")} characters.`);
  if (!w.steps.length) errors.push("Add at least one step.");
  if (ids.size !== w.steps.length) errors.push("Duplicate step IDs: duplicate this workflow to repair it.");
  for (const s of w.steps) {
    const label = s.name.trim() || "Unnamed step";
    const handoffError = requestError(s);
    if (handoffError) errors.push(`${label}: ${handoffError}`);
    if (!s.name.trim() || !s.prompt.trim() || !s.agent) errors.push(`${label}: name, prompt and agent are required.`);
    if (s.modelMode === "custom" && !s.model?.trim()) errors.push(`${label}: enter a custom model ID or choose Default model.`);
    if (s.upstreamContext != null && !["summary_files", "files", "off"].includes(s.upstreamContext)) errors.push(`${label}: choose Targeted handoff, Files only or Off for upstream context.`);
    if (agents && !agents.some(a => a.installed && a.key === s.agent)) errors.push(`${label}: agent is not installed on this machine.`);
    if (agents) {
      const options = executionOptions(agents.find(a => a.key === s.agent), s.model);
      if (s.speed && !options.speeds.some(o => o.id === normalizeSpeed(s.speed))) errors.push(`${label}: selected speed is unavailable for this model. Choose Default speed or another model.`);
      if (s.reasoningEffort && !options.efforts.some(o => o.id === s.reasoningEffort)) {
        errors.push(`${label}: selected reasoning effort is unavailable for this model. Choose Default effort or another model.`);
      }
      const agent = agents.find(a => a.key === s.agent);
      if (agent?.executionKind === "cursor" && !agent.statusHook) errors.push(`${label}: ${CURSOR_HOOK_MISSING}`);
      if (agent?.executionKind === "cursor" && cursorModelId(agent, s.model, s) === null) {
        errors.push(`${label}: Cursor doesn’t list this model with the selected reasoning effort and speed. Choose another combination.`);
      }
    }
    if (!(Number(s.timeout) >= 1 && Number(s.timeout) <= MAX_STEP_TIMEOUT_MINUTES)) errors.push(`${label}: timeout must be 1–${MAX_STEP_TIMEOUT_MINUTES} minutes.`);
    if (s.upstream.some(id => !ids.has(id))) errors.push(`${label}: a connection points to a missing step.`);
  }
  const visiting = new Set(), visited = new Set();
  function visit(s) {
    if (visiting.has(s.id)) return true;
    if (visited.has(s.id)) return false;
    visiting.add(s.id);
    if (s.upstream.some(id => { const p = w.steps.find(x => x.id === id); return p && visit(p); })) return true;
    visiting.delete(s.id); visited.add(s.id); return false;
  }
  if (w.steps.some(visit)) errors.push("Cycle detected. Remove a connection before running.");
  return errors;
}
export const MAX_PARALLEL_STEPS = 4;
export const occupiesSlot = step => statusIs(step.status, "slot");
export function canPauseRun(run) {
  return !run.cancelled && !run.deleting && run.steps.some(s => s.status === "queued");
}
function availableSlots(run) {
  // A recapture holds new launches like the missing result it replaces.
  if (run.paused || run.cancelled || run.deleting || run.steps.some(s => statusIs(s.status, "halts") || s.status === "saving_context" && s.recaptureBaseline)) return 0;
  const occupied = run.steps.filter(occupiesSlot).length;
  return Math.max(0, MAX_PARALLEL_STEPS - occupied);
}
function parentsReady(run, step) {
  return step.status === "queued" && step.upstream.every(id => {
    const parent = run.steps.find(p => p.id === id);
    return parent?.status === "complete" && (dependencyMode(step, id) !== "summary_files" || parent.handoff?.summaryStatus === "captured");
  });
}
export function readySteps(run) {
  const slots = availableSlots(run);
  return slots ? run.steps.filter(step => parentsReady(run, step)).slice(0, slots) : [];
}
export function argvFor(agent, model, capability, tuning = {}) {
  let argv = [...agent.run];
  const executable = argv[0].split(/[\\/]/).pop().replace(/\.exe$/, "");
  if (argv.slice(1).some(arg => /^(--resume|--continue|--session-id|--fork|--remote)(=|$)/.test(arg))
      || executable === "codex" && argv.slice(1).some(arg => ["resume", "fork", "queue"].includes(arg))
      || executable === "claude" && argv.slice(1).includes("-c")) {
    throw new Error("This agent’s launch command resumes an existing session. Configure a fresh-session launcher in programs.json first.");
  }
  if ((agent.key === "codex" || executable === "codex") && !argv.includes("--no-daemon")) argv.push("--no-daemon");
  if (model) {
    if (!capability?.modelFlag) throw new Error(`${agent.name} does not advertise a supported model argument. Select Default model.`);
    // Replace a configured default rather than pass conflicting model flags.
    for (let i = argv.length - 1; i >= 1; i--) {
      if (/^(--model|-m)=/.test(argv[i])) argv.splice(i, 1);
      else if (["--model", "-m"].includes(argv[i])) argv.splice(i, 2);
    }
    argv.push(capability.modelFlag, model);
  }
  return applyExecutionArgs(argv, tuning, capability, model);
}
// Only a Core wait for an advanced submitted turn can unlock dependencies.
export function completed(wait, submittedTurn) {
  return wait?.ended === true && wait.reason === "status" && ["idle", "done"].includes(wait.status)
    && Number.isFinite(submittedTurn) && wait.turn > submittedTurn;
}
