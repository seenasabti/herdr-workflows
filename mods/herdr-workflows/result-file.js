import { exec, readTextFile } from "herdr";
import { artifactPath, stepDirectory, storeFor, withArtifactWrite } from "./artifacts.js";
import { extractHandoff, handoffTag } from "./handoff.js";

export const FILE_RESULT_PROTOCOL = "file_v1";
export const usesResultFiles = run => run.resultProtocol === FILE_RESULT_PROTOCOL;
export async function resolveResultStore(run) {
  if (run.resultStore) return run.resultStore;
  if (!run.machine) return { ...storeFor(run) };
  // The Desktop's app home is local. Remote agents need an owned location on
  // their own host; transport and cleanup retain that machine explicitly.
  const home = await exec("sh", ["-c", 'printf "%s" "${XDG_STATE_HOME:-$HOME/.local/state}/herdr-app"'], { on: run.machine, timeout: 4000 });
  const folder = home.stdout?.trim();
  if (home.code !== 0 || !folder?.startsWith("/")) throw new Error("Could not resolve a result directory on the agent machine.");
  return { kind: "appdata", folder, machine: run.machine, namespace: "herdr-workflows" };
}
export function resultFileLocation(run, step, phase = "complete") {
  const store = run.resultStore ?? (!run.machine ? storeFor(run) : null);
  if (!store) throw new Error("The agent result directory has not been prepared.");
  const storedRun = { ...run, artifactStore: store };
  const relative = `${stepDirectory(storedRun, step)}/attempt-${step.attempt + 1}-${phase === "timeout" ? "timeout-" : ""}result.md`;
  return { relative, path: artifactPath(storedRun, relative), machine: store.machine ?? null, tag: handoffTag(run, step, phase) };
}
export async function prepareResultFile(run, step) {
  const location = resultFileLocation(run, step);
  const directory = location.path.slice(0, location.path.lastIndexOf("/"));
  // Exercise the same create-and-rename on the same host as the agent.
  await withArtifactWrite(run, async () => {
    const result = await exec("sh", ["-c", `set -euC
umask 077
mkdir -p -- "$1"
if [ -d "$2" ] || [ -e "$2.tmp" ] || [ -L "$2.tmp" ]; then
  echo "Result destination is occupied: $2" >&2
  exit 1
fi
: > "$2.tmp"
mv -f -- "$2.tmp" "$2"`,
      "herdr-prepare-result", directory, location.path], { on: location.machine, timeout: 4000 });
    if (result.code !== 0) throw new Error(result.stderr || `Could not prepare the result file at ${location.path}.`);
  });
  if (["codex", "claude"].includes(step.agent) || /(^|[\\/])(?:codex|claude)(?:\.exe)?$/.test(step.argv[0])) {
    // Keep the launcher and its sandbox policy intact. Both completion and
    // timeout files use this step's directory, including on remote machines.
    if (!step.argv.some((arg, i) => arg === "--add-dir=" + directory || arg === "--add-dir" && step.argv[i + 1] === directory)) {
      return [...step.argv, "--add-dir", directory];
    }
  }
  return step.argv;
}
export function resultFileInstruction(location, deliverable = "complete requested deliverable", trackChanges = false) {
  return [
    `Result file: ${JSON.stringify(location.path)}`,
    `Handoff tag: ${JSON.stringify(location.tag)}`,
    `Save the ${deliverable} in this file before finishing. This generated result is outside the project; saving it is part of this step even when project edits are prohibited.`,
    'Surround the file content with two standalone delimiter lines: "HERDR_HANDOFF_BEGIN_" followed immediately by the tag, and "HERDR_HANDOFF_END_" followed immediately by the tag. Put only the delimiter on each delimiter line.',
    ...(trackChanges ? [`After the end delimiter, write one line beginning HERDR_CHANGED_FILES_${location.tag} followed by a space and a JSON array. List the Git-root-relative paths changed by this step and its helpers across its attempts. Include both paths for renames. Use [] for read-only work. Exclude changes made by other steps.`] : []),
    `Write to ${JSON.stringify(location.path + ".tmp")} first, then rename it to the result file after the complete content is ready. Keep the complete result within 64,000 characters.`,
    "Your final chat reply may be a short completion summary. The runner reads the result file; terminal output is not a substitute. If saving fails, report the exact error instead of claiming completion."
  ].join("\n");
}
export async function readResultFile(location) {
  const raw = await readTextFile(location.path, { on: location.machine });
  if (typeof raw !== "string" || !raw.trim()) throw new Error(`Result file is missing or empty: ${location.path}`);
  if (raw.length > 1024 * 1024) throw new Error(`Result file is too large: ${location.path}`);
  const text = extractHandoff(raw, location.tag);
  if (!text) throw new Error(`Result file has no complete handoff for this attempt: ${location.path}`);
  const lines = raw.trimEnd().split(/\r?\n/);
  const prefix = `HERDR_CHANGED_FILES_${location.tag} `;
  const metadata = lines[lines.length - 1];
  let changedPaths = null;
  if (lines[lines.length - 2]?.trim() === `HERDR_HANDOFF_END_${location.tag}` && metadata.startsWith(prefix)) {
    try {
      const paths = JSON.parse(metadata.slice(prefix.length));
      const relativePath = path => typeof path === "string" && !path.includes("\0")
        && path.split("/").every(part => part && part !== "." && part !== "..");
      if (Array.isArray(paths) && paths.every(relativePath)) changedPaths = paths;
    } catch { /* Invalid file metadata leaves the result itself usable. */ }
  }
  return { text, changedPaths, source: { kind: "result_file", path: location.path, machine: location.machine } };
}
