// Shared-state keys. Every mod re-renders when one of them changes.
export const RUNS = "herdr-workflows.runs.v1";
export const CAPS = "herdr-workflows.agents.v1";
export const LIBRARY = "herdr-workflows.library.v1", DRAFT = "herdr-workflows.draft.v1", DELETIONS = "herdr-workflows.deletions.v1";
export const LEASES = "herdr-workflows.leases.v1";
// Identifies one step's in-flight work in a runner's busy sets.
export const stepKey = (runId, stepId) => JSON.stringify([runId, stepId]);
