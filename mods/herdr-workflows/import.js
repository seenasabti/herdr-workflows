import { MAX_STEP_TIMEOUT_MINUTES } from "./graph.js";
import { requestError } from "./dependencies.js";

const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const idValid = value => typeof value === "string" && /^[a-z0-9_-]+$/i.test(value) && !["__proto__", "prototype", "constructor"].includes(value);
const invalid = detail => { throw new Error(`Invalid workflow JSON: ${detail}`); };

// Import definitions, never run state. Missing optional settings use the same
// defaults as new steps; empty text remains editable in the builder.
export function normalizeWorkflowImport(value, fallbackId) {
  if (!record(value)) invalid("expected a workflow object.");
  if (typeof value.name !== "string") invalid("workflow name must be text.");
  if (value.brief !== undefined && typeof value.brief !== "string") invalid("workflow brief must be text.");
  if (!Array.isArray(value.steps)) invalid("steps must be an array.");
  const id = value.id === undefined ? fallbackId : value.id;
  if (!idValid(id)) invalid("workflow ID must contain only letters, numbers, underscores or hyphens.");
  const steps = value.steps.map((input, index) => {
    const label = `step ${index + 1}`;
    if (!record(input)) invalid(`${label} must be an object.`);
    if (!idValid(input.id)) invalid(`${label} has an invalid ID.`);
    if (typeof input.name !== "string" || typeof input.prompt !== "string") invalid(`${label} name and prompt must be text.`);
    if (!Array.isArray(input.upstream) || !input.upstream.every(idValid)) invalid(`${label} connections must be an array of step IDs.`);
    if (new Set(input.upstream).size !== input.upstream.length) invalid(`${label} has a duplicate connection.`);
    const result = { id: input.id, name: input.name, prompt: input.prompt, upstream: [...input.upstream] };
    const handoffError = requestError(input);
    if (handoffError) invalid(`${label}: ${handoffError}`);
    if (input.upstreamRequests !== undefined) result.upstreamRequests = { ...input.upstreamRequests };
    for (const key of ["agent", "model", "speed", "reasoningEffort"]) {
      if (input[key] !== undefined && typeof input[key] !== "string") invalid(`${label} ${key} must be text.`);
      result[key] = input[key] ?? "";
    }
    if (input.modelMode !== undefined) {
      if (!["default", "catalog", "custom"].includes(input.modelMode)) invalid(`${label} has an invalid model selection.`);
      result.modelMode = input.modelMode;
    }
    if (input.upstreamContext !== undefined && !["summary_files", "files", "off"].includes(input.upstreamContext)) invalid(`${label} has an invalid upstream context setting.`);
    result.upstreamContext = input.upstreamContext ?? "summary_files";
    const timeout = input.timeout === undefined ? 30 : input.timeout;
    if (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout < 1 || timeout > MAX_STEP_TIMEOUT_MINUTES) invalid(`${label} timeout must be 1–${MAX_STEP_TIMEOUT_MINUTES} minutes.`);
    result.timeout = timeout;
    return result;
  });
  const byId = new Map(steps.map(step => [step.id, step]));
  if (byId.size !== steps.length) invalid("step IDs must be unique.");
  const remaining = new Map(), children = new Map();
  for (const step of steps) {
    remaining.set(step.id, step.upstream.length);
    for (const parent of step.upstream) {
      if (!byId.has(parent)) invalid(`step ${step.id} connects to a missing step.`);
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(step.id);
    }
  }
  const ready = steps.filter(step => !step.upstream.length).map(step => step.id);
  for (let index = 0; index < ready.length; index++) for (const child of children.get(ready[index]) ?? []) {
    const count = remaining.get(child) - 1; remaining.set(child, count);
    if (!count) ready.push(child);
  }
  if (ready.length !== steps.length) invalid("connections contain a cycle.");
  return { id, name: value.name, ...(value.brief ? { brief: value.brief } : {}), steps };
}
