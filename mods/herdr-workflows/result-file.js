import { exec, readTextFile } from "herdr";
import { artifactPath, stepDirectory, storeFor, withArtifactWrite } from "./artifacts.js";
import { claudeSettingsArgs } from "./execution.js";

// A note can carry a consumer's decisions and starting files, so it can
// stand in for that consumer's share of a long plan.
export const RECIPIENT_NOTE_LIMIT = 4000;
// Each attempt and phase gets its own tag. The prompt describes the prefix and
// tag separately, so the instruction itself never contains a delimiter line.
export function handoffTag(run, step, phase) {
  let hash = 2166136261;
  for (const c of `${run.id}/${step.id}/${step.attempt}/${phase}`) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  return (hash >>> 0).toString(36);
}
// The latest complete delimiter pair frames this attempt's deliverable.
export function extractHandoff(text, tag) {
  const lines = String(text).split(/\r?\n/), marker = line => line.trim().replace(/^`+|`+$/g, "").trim();
  const last = lines.findLastIndex(line => marker(line) === `HERDR_HANDOFF_END_${tag}`);
  const first = last < 0 ? -1 : lines.findLastIndex((line, i) => i < last && marker(line) === `HERDR_HANDOFF_BEGIN_${tag}`);
  return first < 0 ? null : lines.slice(first + 1, last).join("\n").trim() || null;
}
export async function resolveResultStore(run) {
  if (run.resultStore) return run.resultStore;
  if (!run.machine) return { ...storeFor(run) };
  // The Desktop's app home is local. Remote agents need an owned location on
  // their own host; transport and cleanup retain that machine explicitly.
  const home = await exec("sh", ["-c", 'printf "%s" "${XDG_STATE_HOME:-$HOME/.local/state}/herdr-app"'], { on: run.machine, timeout: 4000 });
  const folder = home.stdout?.trim();
  if (home.code !== 0 || !folder?.startsWith("/")) throw new Error("Could not resolve a result directory on the agent machine.");
  return { folder, machine: run.machine };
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
  const launcher = step.argv[0].split(/[\\/]/).at(-1).replace(/\.exe$/, "");
  if (step.agent === "claude" || launcher === "claude") {
    const args = claudeSettingsArgs(step.argv, settings => {
      const permissions = settings.permissions ?? {}, directories = permissions.additionalDirectories ?? [];
      if (directories.includes(directory)) return settings;
      return { ...settings, permissions: { ...permissions, additionalDirectories: [...directories, directory] } };
    });
    // A launcher that passes a settings file gets the directory as --add-dir.
    if (args) return args;
  }
  // Codex, Claude Code and Cursor each accept the result folder as an extra workspace root.
  if (["codex", "claude", "cursor"].includes(step.agent) || ["codex", "claude", "cursor-agent"].includes(launcher)) {
    if (!step.argv.some((arg, i) => arg === "--add-dir=" + directory || arg === "--add-dir" && step.argv[i + 1] === directory)) {
      return [...step.argv, "--add-dir", directory];
    }
  }
  return step.argv;
}
export function resultFileInstruction(location, deliverable = "complete requested deliverable", trackChanges = false, recipients = new Map()) {
  return [
    `Result file: ${JSON.stringify(location.path)}`,
    `Handoff tag: ${JSON.stringify(location.tag)}`,
    `Save the ${deliverable} in this file before finishing. This generated result is outside the project; saving it is part of this step even when project edits are prohibited.`,
    'Surround the file content with two standalone delimiter lines: "HERDR_HANDOFF_BEGIN_" followed immediately by the tag, and "HERDR_HANDOFF_END_" followed immediately by the tag. Put only the delimiter on each delimiter line.',
    ...(recipients.size ? [
      `Handoff recipients: ${JSON.stringify(Object.fromEntries(recipients))}`,
      `After the end delimiter, write one line beginning HERDR_RECIPIENT_NOTES_${location.tag} followed by a space and a JSON object keyed by those exact step IDs. Answer each requestedEvidence with the findings you have, or state what evidence is missing. For a task preview, select the decisions, paths or open questions that task needs, or use null when it only needs to wait. Keep each note within ${RECIPIENT_NOTE_LIMIT} characters and the complete deliverable inside the delimiters.`
    ] : []),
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
  // Only accept metadata immediately after this attempt's closing delimiter.
  let end = lines.length - 1;
  while (end >= 0 && /^HERDR_(?:CHANGED_FILES|RECIPIENT_NOTES)_/.test(lines[end])) end--;
  const trailer = lines[end]?.trim() === `HERDR_HANDOFF_END_${location.tag}` ? lines.slice(end + 1) : [];
  function metadata(field) {
    const prefix = `HERDR_${field}_${location.tag} `;
    const matches = trailer.filter(line => line.startsWith(prefix));
    if (matches.length !== 1) return null;
    try { return JSON.parse(matches[0].slice(prefix.length)); }
    catch { return null; }
  }
  const paths = metadata("CHANGED_FILES");
  let changedPaths = null;
  const relativePath = path => typeof path === "string" && !path.includes("\0")
    && path.split("/").every(part => part && part !== "." && part !== "..");
  if (Array.isArray(paths) && paths.every(relativePath)) changedPaths = paths;
  const notes = metadata("RECIPIENT_NOTES");
  const recipientNotes = notes && typeof notes === "object" && !Array.isArray(notes) ? notes : {};
  return { text, changedPaths, recipientNotes, source: { kind: "result_file", path: location.path, machine: location.machine } };
}
