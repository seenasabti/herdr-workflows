import { appHome, readTextFile, writeTextFile, shared, setShared } from "herdr";
import { normalizeWorkflowImport } from "./import.js";
import { validate } from "./graph.js";
import { LIBRARY, DELETIONS } from "./keys.js";

export const MAX_REQUEST_CHARS = 200000;
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const keys = (value, allowed, label) => {
  if (!object(value) || Object.keys(value).some(key => !allowed.includes(key))) fail("INVALID_REQUEST", `${label} contains unsupported fields or is not an object.`);
};
export function validateRequestId(id) {
  if (typeof id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,47}$/.test(id) || ["constructor", "prototype", "__proto__"].includes(id)) {
    fail("INVALID_REQUEST", "Request ID must be 1–48 lowercase letters, digits, underscores or hyphens.");
  }
  return id;
}
export const creationPaths = (home, id, delivery = id) => {
  validateRequestId(id); validateRequestId(delivery);
  const root = `${home.replace(/[\\/]$/, "")}/data/herdr-workflows/requests/${id}`;
  return { request: root + ".json", result: root + ".result.json", reply: root + "." + delivery + ".reply.json" };
};
const canonical = value => JSON.stringify(value, function (_key, entry) {
  return object(entry) ? Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]])) : entry;
});

export function normalizeCreationRequest(id, request) {
  validateRequestId(id);
  keys(request, ["schemaVersion", "requestId", "workflow"], "Request");
  if (request.schemaVersion !== 1 || request.requestId !== id) fail("INVALID_REQUEST", "Expected schemaVersion 1 and a matching requestId.");
  keys(request.workflow, ["name", "brief", "steps"], "Workflow");
  const input = request.workflow;
  if (typeof input.name !== "string" || input.name.length > 160 || !Array.isArray(input.steps) || input.steps.length < 1 || input.steps.length > 50) {
    fail("INVALID_WORKFLOW", "Provide a workflow name of at most 160 characters and 1–50 steps.");
  }
  for (const step of input.steps) {
    keys(step, ["id", "name", "prompt", "agent", "model", "modelMode", "speed", "reasoningEffort", "upstream", "upstreamContext", "upstreamRequests", "timeout"], "Step");
    for (const [key, max] of [["id", 64], ["name", 120], ["prompt", 16000], ["agent", 80], ["model", 200], ["speed", 24], ["reasoningEffort", 24]]) {
      if (step[key] !== undefined && (typeof step[key] !== "string" || step[key].length > max)) fail("INVALID_WORKFLOW", `Step ${key} must be text of at most ${max} characters.`);
    }
  }
  let definition;
  try { definition = normalizeWorkflowImport(input, "wf-" + id); }
  catch (error) { fail("INVALID_WORKFLOW", String(error.message)); }
  const errors = validate(definition);
  if (definition.steps.some(step => !step.agent.trim() || step.agent !== step.agent.trim())) errors.push("Agent keys must be nonblank and have no surrounding whitespace.");
  if (errors.length) fail("INVALID_WORKFLOW", errors.join("\n"));
  return definition;
}

// Pure decision: request identity owns a new definition, never an update or run.
export function planCreation(id, request, library, deletions, previous = null) {
  const definition = normalizeCreationRequest(id, request);
  if (previous) {
    if (previous.schemaVersion !== 1 || previous.requestId !== id || previous.workflowId !== definition.id || previous.status !== "created" || !object(previous._request)) {
      fail("INVALID_RECEIPT", "The existing creation receipt is invalid; use a new request ID.");
    }
    if (canonical(previous._request) !== canonical(request)) fail("REQUEST_CONFLICT", "This request ID already belongs to a different workflow request.");
    return { library, changed: false, receipt: { ...previous, available: !deletions?.[previous.workflowId] && library.some(w => w.id === previous.workflowId) } };
  }
  if (deletions?.[definition.id]) fail("WORKFLOW_DELETED", "This request's workflow was deleted or is being deleted. Use a new request ID.");
  const existing = library.find(w => w.id === definition.id);
  if (existing && canonical(existing) !== canonical(definition)) fail("WORKFLOW_CONFLICT", "A different or edited workflow already uses this ID; it was kept. Use a new request ID.");
  return {
    library: existing ? library : [definition, ...library], changed: !existing,
    receipt: { schemaVersion: 1, requestId: id, status: "created", workflowId: definition.id, name: definition.name,
      stepCount: definition.steps.length, available: true, createdAt: new Date().toISOString(), _request: request }
  };
}

export const publicCreationReceipt = receipt => Object.fromEntries(Object.entries(receipt).filter(([key]) => !key.startsWith("_")));

export async function consumeCreationRequest(id, delivery = id) {
  const paths = creationPaths(appHome(), id, delivery);
  let receipt;
  try {
    const text = await readTextFile(paths.request), oldText = await readTextFile(paths.result);
    let previous = null;
    if (oldText) {
      try { previous = JSON.parse(oldText); }
      catch { fail("INVALID_RECEIPT", "The existing creation receipt cannot be read; inspect it before retrying."); }
    }
    if (!text) fail("REQUEST_NOT_FOUND", "Workflow request file was not found.");
    if (text.length > MAX_REQUEST_CHARS) fail("INVALID_REQUEST", "Workflow request exceeds 200000 characters.");
    let request;
    try { request = JSON.parse(text); } catch { fail("INVALID_REQUEST", "Workflow request must be valid JSON."); }
    // No await between reading Library and committing the decision: visible
    // copies cannot race to overwrite each other's saved workflows.
    const plan = planCreation(id, request, shared(LIBRARY) ?? [], shared(DELETIONS) ?? {}, previous);
    if (plan.changed) setShared(LIBRARY, plan.library);
    receipt = plan.receipt;
    try { await writeTextFile(paths.result, JSON.stringify(receipt, null, 2) + "\n", oldText); }
    catch (error) {
      let other;
      try { other = JSON.parse(await readTextFile(paths.result)); } catch { throw error; }
      if (canonical(other?._request) !== canonical(receipt._request) || other?.status !== "created" || other.workflowId !== receipt.workflowId) throw error;
    }
  } catch (error) {
    const expected = ["INVALID_REQUEST", "INVALID_WORKFLOW", "REQUEST_NOT_FOUND", "INVALID_RECEIPT", "REQUEST_CONFLICT", "WORKFLOW_DELETED", "WORKFLOW_CONFLICT"].includes(error.code);
    receipt = { schemaVersion: 1, requestId: id, status: "error", error: {
      code: expected ? error.code : "CREATE_FAILED",
      message: expected ? String(error.message) : "Could not confirm workflow creation. Retry with the same request ID."
    } };
  }
  // A fresh delivery ID prevents stale or concurrent replies from masquerading
  // as acknowledgement of this invocation. The acceptance ledger stays intact.
  if (receipt.status === "created") receipt.available = !(shared(DELETIONS) ?? {})[receipt.workflowId] && (shared(LIBRARY) ?? []).some(w => w.id === receipt.workflowId);
  receipt.deliveryId = delivery;
  try { await writeTextFile(paths.reply, JSON.stringify(receipt, null, 2) + "\n", null); }
  catch (error) {
    let other;
    try { other = JSON.parse(await readTextFile(paths.reply)); } catch { throw error; }
    if (canonical(other?._request) !== canonical(receipt._request) || other?.deliveryId !== delivery || other?.status !== receipt.status || other?.workflowId !== receipt.workflowId) throw error;
    receipt = other;
  }
  return publicCreationReceipt(receipt);
}
