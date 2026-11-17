import { shared, setShared } from "herdr";

const MIGRATED = "herdr-workflows.naming-migrated.v1";
const KEYS = ["agents", "draft", "library", "runs", "ownership", "deletions", "presentation", "artifact-writes", "section-height", "graph-editor", "graph-camera"];

// Run once before constructing the renamed editor. Keep the old values as a
// rollback copy, but never use them to resurrect an intentionally cleared draft.
export function migrateLegacyState() {
  if (shared(MIGRATED)) return;
  for (const key of KEYS) {
    const current = `herdr-workflows.${key}.v1`, previous = shared(`workflows.${key}.v1`);
    if (shared(current) == null && previous != null) setShared(current, previous);
  }
  setShared(MIGRATED, true);
}
