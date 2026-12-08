import { exec, shared, setShared, appHome } from "herdr";
import { DELETIONS } from "./keys.js";

export const OWNERSHIP = "herdr-workflows.ownership.v1";
export const ARTIFACT_WRITES = "herdr-workflows.artifact-writes.v1";
function slug(value) {
  let hash = 2166136261;
  for (const c of String(value)) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  return String(value).replace(/[^a-z0-9_-]/gi, "-").slice(0, 32) + "-" + (hash >>> 0).toString(36);
}
// Notes and reports live in Herdr's app data on the Desktop (`artifactStore`).
// A remote agent writes its result in its own host's state directory
// (`resultStore`); both use the same run directory layout.
export const newArtifactStore = () => ({ folder: appHome(), machine: null });
export const storeFor = run => run.artifactStore ?? newArtifactStore();
export const runDirectory = id => `data/herdr-workflows/${slug(id)}`;
export const stepDirectory = (run, step) => `${runDirectory(run.id)}/${slug(step.id)}`;
export const artifactPath = (run, relative) => {
  const prefix = runDirectory(run.id) + "/";
  if (typeof relative !== "string" || !relative.startsWith(prefix) || relative.slice(prefix.length).split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("Report path is outside this run’s owned notes directory.");
  }
  return `${storeFor(run).folder.replace(/[\\/]$/, "")}/${relative}`;
};

export function rememberArtifacts(run) {
  const owners = shared(OWNERSHIP) ?? {}, entries = owners[run.workflow] ?? [];
  const index = entries.findIndex(r => r.id === run.id && (r.machine ?? null) === (run.machine ?? null));
  const entry = { ...(index < 0 ? {} : entries[index]), id: run.id, machine: run.machine ?? null, folder: run.folder,
    ...(run.resultStore ? { resultStore: { ...run.resultStore } } : {}),
    ...(run.artifactStore ? { artifactStore: { ...run.artifactStore } } : {}) };
  if (index < 0) entries.push(entry); else entries[index] = entry;
  owners[run.workflow] = entries; setShared(OWNERSHIP, owners);
}
// Every store holding a run's files, each with its owned run directory. A
// location already cleaned keeps that state when records are merged again.
export function artifactLocations(previous = [], records = []) {
  const result = new Map();
  const add = location => {
    if (typeof location.run !== "string" || !location.run || typeof location.folder !== "string" || !location.folder) return;
    const entry = { run: location.run, machine: location.machine ?? null, folder: location.folder, relative: runDirectory(location.run) };
    const key = JSON.stringify([entry.machine, entry.folder, entry.run]), known = result.get(key) ?? location;
    result.set(key, { ...entry, ...(known.cleaned ? { cleaned: true, removed: known.removed ?? 0 } : {}) });
  };
  for (const location of previous) add(location);
  for (const record of records) {
    for (const store of [record.artifactStore ?? newArtifactStore(), record.resultStore]) {
      if (store) add({ run: record.id, folder: store.folder, machine: store.machine });
    }
  }
  return [...result.values()];
}
export async function withArtifactWrite(run, action) {
  if ((shared(DELETIONS) ?? {})[run.workflow]) throw new Error("Workflow deletion has started; no new notes will be written.");
  rememberArtifacts(run);
  const token = Date.now().toString(36) + Math.random().toString(36).slice(2);
  const writers = shared(ARTIFACT_WRITES) ?? {};
  // exec's report write is capped at four seconds. This longer lease also
  // covers a cancelled/reloaded view whose finally callback cannot run.
  writers[token] = { workflow: run.workflow, run: run.id, expires: Date.now() + 30000 };
  setShared(ARTIFACT_WRITES, writers);
  try { return await action(); }
  finally { const current = shared(ARTIFACT_WRITES) ?? {}; delete current[token]; setShared(ARTIFACT_WRITES, current); }
}
export function pendingArtifactWrites(workflow) {
  const writers = shared(ARTIFACT_WRITES) ?? {}, active = [];
  let changed = false;
  for (const [token, writer] of Object.entries(writers)) {
    if (writer.expires <= Date.now()) { delete writers[token]; changed = true; }
    else if (writer.workflow === workflow) active.push(writer);
  }
  if (changed) setShared(ARTIFACT_WRITES, writers);
  return active;
}

// Removes the verified run directory and everything in it, including files
// agents wrote there. No cached report path; symlinks are removed, never followed.
export const REMOVE_NOTES = `set -eu
home=$1
relative=$2
preserve_dirs=$3
prefix=data/herdr-workflows
case "$relative" in "$prefix"/*) ;; *) echo 'Invalid workflow notes directory' >&2; exit 2;; esac
run_name=\${relative#"$prefix"/}
case "$run_name" in ''|*/*|*[!a-zA-Z0-9_-]*) echo 'Invalid workflow run directory' >&2; exit 2;; esac
if [ ! -e "$home" ] && [ ! -L "$home" ]; then
  probe=$home
  while [ ! -e "$probe" ] && [ ! -L "$probe" ]; do
    next=$(dirname -- "$probe")
    if [ "$next" = "$probe" ]; then echo 'Cannot inspect the workflow notes folder' >&2; exit 2; fi
    probe=$next
  done
  # An inaccessible ancestor is an error, rather than proof the notes are gone.
  (cd -- "$probe")
  echo '{"removed":0}'
  exit 0
fi
cd -- "$home"
base=$(pwd -P)
for parent in data "$prefix" "$relative"; do
  if [ -L "$parent" ]; then echo 'Workflow notes path is a symlink; resolve it before Retry delete' >&2; exit 2; fi
  if [ ! -e "$parent" ]; then echo '{"removed":0}'; exit 0; fi
  if [ ! -d "$parent" ]; then echo 'Workflow notes path is not a directory' >&2; exit 2; fi
done
cd -- "$relative"
expected="\${base%/}/$relative"
if [ "$(pwd -P)" != "$expected" ]; then echo 'Workflow notes path changed during cleanup' >&2; exit 2; fi
removed=$(find . -mindepth 1 ! -type d | wc -l | tr -d ' ')
# A terminal outside the workflow is working in here: remove every file and
# link but keep the directories it may be standing in.
if [ "$preserve_dirs" = 1 ]; then find . -mindepth 1 ! -type d -exec rm -f -- {} +; fi
cd -- ..
if [ "$(pwd -P)" != "\${base%/}/$prefix" ]; then echo 'Workflow notes parent changed during cleanup' >&2; exit 2; fi
if [ "$preserve_dirs" != 1 ]; then
  rm -rf -- "$run_name"
  cd -- "$base"
  rmdir -- "$prefix" 2>/dev/null || true
fi
printf '{"removed":%s}\\n' "$removed"
`;
export async function removeArtifactNotes(location, preserveDirectories = false) {
  if (typeof location.run !== "string" || !location.run || typeof location.folder !== "string" || !/^(\/|[a-zA-Z]:[\\/]|\\\\)/.test(location.folder)) {
    throw new Error("The workflow notes folder is not an absolute path.");
  }
  const args = ["-c", REMOVE_NOTES, "herdr-workflows-note-cleanup", location.folder, runDirectory(location.run), preserveDirectories ? "1" : "0"];
  const result = await exec("sh", args, { on: location.machine ?? null, timeout: 10000 });
  if (result.code !== 0) throw new Error(result.stderr || `Could not remove workflow notes in ${location.folder}.`);
  return JSON.parse(result.stdout.trim());
}

// A created workflow's id is "wf-" + its request id. Its request, receipt and
// replies go only when the receipt names this workflow.
const REMOVE_REQUESTS = `set -eu
dir=$1
rid=$2
wf=$3
case "$rid" in ''|*[!a-z0-9_-]*) echo 'Invalid workflow request id' >&2; exit 2;; esac
if [ ! -d "$dir" ] || [ -L "$dir" ]; then echo '{"removed":0}'; exit 0; fi
cd -- "$dir"
if [ ! -f "$rid.result.json" ] || ! grep -Fq "\\"workflowId\\": \\"$wf\\"" "$rid.result.json"; then echo '{"removed":0}'; exit 0; fi
removed=0
for f in "$rid".*.reply.json "$rid.json" "$rid.result.json"; do
  if [ -f "$f" ] && [ ! -L "$f" ]; then rm -f -- "$f"; removed=$((removed + 1)); fi
done
printf '{"removed":%s}\\n' "$removed"
`;
export async function removeCreationRequests(workflowId) {
  const requestId = typeof workflowId === "string" && workflowId.startsWith("wf-") ? workflowId.slice(3) : "";
  if (!/^[a-z0-9][a-z0-9_-]{0,47}$/.test(requestId)) return { removed: 0 };
  const requests = `${appHome().replace(/[\\/]$/, "")}/data/herdr-workflows/requests`;
  const result = await exec("sh", ["-c", REMOVE_REQUESTS, "herdr-workflows-request-cleanup", requests, requestId, workflowId], { timeout: 10000 });
  if (result.code !== 0) throw new Error(result.stderr || "Could not remove the workflow's creation request.");
  return JSON.parse(result.stdout.trim());
}
