export const NAME = "herdr-workflows";
// Read ownership written by releases before the package acquired one name.
export const labelKeys = key => [`${NAME}.${key}`, `workflows.${key}`];
export const workflowLabel = (labels, key) => labels?.[labelKeys(key)[0]] ?? labels?.[labelKeys(key)[1]];
