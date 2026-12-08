// Core labels that mark a terminal as one workflow step's attempt.
export const label = key => `herdr-workflows.${key}`;
export const workflowLabel = (labels, key) => labels?.[label(key)];
