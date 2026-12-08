// Where a run's notes and results live under a store's folder. This module
// has no Herdr imports, so scripts outside Desktop can find a step's files.
export function slug(value) {
  let hash = 2166136261;
  for (const c of String(value)) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  return String(value).replace(/[^a-z0-9_-]/gi, "-").slice(0, 32) + "-" + (hash >>> 0).toString(36);
}
export const runDirectory = id => `data/herdr-workflows/${slug(id)}`;
export const stepDirectory = (run, step) => `${runDirectory(run.id)}/${slug(step.id)}`;
