export const REQUEST_LIMIT = 500;

// An absent entry inherits the receiving step's context setting. A null entry
// keeps the scheduling dependency and explicitly suppresses its handoff.
export function dependencyRequest(step, parentId) {
  const requests = step.upstreamRequests;
  return requests && Object.hasOwn(requests, parentId) ? requests[parentId] : undefined;
}

export function dependencyMode(step, parentId) {
  const request = dependencyRequest(step, parentId);
  if (request === null) return "off";
  if (typeof request === "string") return "summary_files";
  // New runs materialize the default at start. Older snapshots can omit it.
  return step.upstreamContext ?? "off";
}

export function requestError(step) {
  const requests = step.upstreamRequests;
  if (requests === undefined) return;
  if (!requests || typeof requests !== "object" || Array.isArray(requests)) return "upstreamRequests must be an object keyed by prerequisite ID.";
  for (const [id, value] of Object.entries(requests)) {
    if (!step.upstream.includes(id)) return `The handoff request for “${id}” must refer to a direct prerequisite.`;
    if (value !== null && (typeof value !== "string" || !value.trim() || value.length > REQUEST_LIMIT)) {
      return `Enter a handoff request of 1–${REQUEST_LIMIT} characters for “${id}”, or choose Wait only.`;
    }
  }
}

export function setDependencyRequest(step, parentId, value) {
  if (value !== undefined) {
    step.upstreamRequests = { ...step.upstreamRequests, [parentId]: value };
  } else if (step.upstreamRequests) {
    delete step.upstreamRequests[parentId];
    if (!Object.keys(step.upstreamRequests).length) delete step.upstreamRequests;
  }
}

export function setUpstream(step, ids) {
  step.upstream = ids;
  for (const id of Object.keys(step.upstreamRequests ?? {})) {
    if (!ids.includes(id)) setDependencyRequest(step, id, undefined);
  }
}
