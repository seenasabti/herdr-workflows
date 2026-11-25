import { exec, shared, setShared, appHome } from "herdr";

export const OWNERSHIP = "herdr-workflows.ownership.v1";
export const ARTIFACT_WRITES = "herdr-workflows.artifact-writes.v1";
const DELETIONS = "herdr-workflows.deletions.v1";
function slug(value) {
  let hash = 2166136261;
  for (const c of String(value)) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  return String(value).replace(/[^a-z0-9_-]/gi, "-").slice(0, 32) + "-" + (hash >>> 0).toString(36);
}
export const newArtifactStore = () => ({ kind: "appdata", folder: appHome(), machine: null, namespace: "herdr-workflows" });
export const storeFor = run => run.artifactStore ?? { kind: "worktree", folder: run.folder, machine: run.machine ?? null };
// An absent namespace belongs to a pre-rename run. Keep its exact paths usable
// for retries and cleanup; newly created stores always use the package name.
export const runDirectory = (id, kind = "worktree", namespace = "workflows") => {
  if (!["workflows", "herdr-workflows"].includes(namespace)) throw new Error("Unknown workflow notes namespace.");
  return `${kind === "appdata" ? "data" : ".herdr"}/${namespace}/${slug(id)}`;
};
export const stepDirectory = (run, step) => `${runDirectory(run.id, storeFor(run).kind, storeFor(run).namespace)}/${slug(step.id)}`;
export const artifactPath = (run, relative) => {
  const store = storeFor(run), prefix = runDirectory(run.id, store.kind, store.namespace) + "/";
  if (typeof relative !== "string" || !relative.startsWith(prefix) || relative.slice(prefix.length).split("/").some(part => !part || part === "." || part === "..")) throw new Error("Report path is outside this run’s owned notes directory.");
  return `${store.folder.replace(/[\\/]$/, "")}/${relative}`;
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
export function artifactLocations(previous = [], records = []) {
  const result = new Map();
  const locations = [...previous, ...records].flatMap(r => r.resultStore ? [r, { ...r, artifactStore: r.resultStore, resultStore: undefined }] : [r]);
  for (const r of locations) {
    const id = r.run ?? r.id;
    const kind = r.kind ?? r.artifactStore?.kind ?? "worktree";
    const folder = r.kind ? r.folder : r.artifactStore?.folder ?? r.folder;
    if (typeof id !== "string" || !id || typeof folder !== "string" || !folder) continue;
    const namespace = r.namespace ?? r.artifactStore?.namespace ?? "workflows";
    const machine = r.kind ? r.machine ?? null : r.artifactStore?.machine ?? (kind === "appdata" ? null : r.machine ?? null);
    const location = { run: id, kind, namespace, machine, folder, relative: runDirectory(id, kind, namespace) };
    const key = JSON.stringify([location.kind, location.namespace, location.machine, location.folder, id]);
    result.set(key, { ...location, ...(!result.has(key) && r.cleaned ? { cleaned: true, removed: r.removed ?? 0 } : result.get(key)?.cleaned ? { cleaned: true, removed: result.get(key).removed } : {}) });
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
worktree=$1
relative=$2
preserve_dirs=$3
kind=$4
case "$kind:$relative" in
  appdata:data/herdr-workflows/*) prefix=data/herdr-workflows; first=data;;
  appdata:data/workflows/*) prefix=data/workflows; first=data;;
  worktree:.herdr/herdr-workflows/*) prefix=.herdr/herdr-workflows; first=.herdr;;
  worktree:.herdr/workflows/*) prefix=.herdr/workflows; first=.herdr;;
  *) echo 'Invalid workflow storage kind or directory' >&2; exit 2;;
esac
case "$relative" in "$prefix"/*) ;; *) echo 'Invalid workflow notes directory' >&2; exit 2;; esac
run_name=\${relative#"$prefix"/}
case "$run_name" in ''|*/*|*[!a-zA-Z0-9_-]*) echo 'Invalid workflow run directory' >&2; exit 2;; esac
if [ ! -e "$worktree" ] && [ ! -L "$worktree" ]; then
  probe=$worktree
  while [ ! -e "$probe" ] && [ ! -L "$probe" ]; do
    next=$(dirname -- "$probe")
    if [ "$next" = "$probe" ]; then echo 'Cannot inspect the workflow worktree' >&2; exit 2; fi
    probe=$next
  done
  # An inaccessible ancestor is an error, rather than proof the notes are gone.
  (cd -- "$probe")
  echo '{"removed":0}'
  exit 0
fi
cd -- "$worktree"
base=$(pwd -P)
for parent in "$first" "$prefix" "$relative"; do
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
  if [ "$kind" = worktree ]; then rmdir -- .herdr 2>/dev/null || true; fi
fi
printf '{"removed":%s}\\n' "$removed"
`;
export async function removeArtifactNotes(location, preserveDirectories = false) {
  if (typeof location.run !== "string" || !location.run || typeof location.folder !== "string" || !/^(\/|[a-zA-Z]:[\\/]|\\\\)/.test(location.folder)) throw new Error("The workflow notes worktree is not an absolute path.");
  const kind = location.kind ?? "worktree";
  if (!["appdata", "worktree"].includes(kind)) throw new Error("Unknown workflow notes storage kind.");
  const result = await exec("sh", ["-c", REMOVE_NOTES, "herdr-workflows-note-cleanup", location.folder, runDirectory(location.run, kind, location.namespace), preserveDirectories ? "1" : "0", kind], { on: location.machine ?? null, timeout: 10000 });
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
  const result = await exec("sh", ["-c", REMOVE_REQUESTS, "herdr-workflows-request-cleanup", `${appHome().replace(/[\\/]$/, "")}/data/herdr-workflows/requests`, requestId, workflowId], { timeout: 10000 });
  if (result.code !== 0) throw new Error(result.stderr || "Could not remove the workflow's creation request.");
  return JSON.parse(result.stdout.trim());
}
