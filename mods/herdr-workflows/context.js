import { exec, readTextFile } from "herdr";
import { stepDirectory, saveCheckpoint } from "./checkpoint.js";
import { artifactPath, storeFor } from "./artifacts.js";
import { handoffTag, inlineHandoffInstruction, extractHandoff } from "./handoff.js";

export const CONTEXT_OPTIONS = [
  { id: "summary_files", name: "Summary + files", description: "What each parent did, files changed, checks and remaining issues." },
  { id: "files", name: "Files only", description: "The files each parent changed, without its summary." },
  { id: "off", name: "Off", description: "Use this step’s task and the shared worktree." }
];
export const contextMode = step => step.upstream.length ? step.upstreamContext ?? "summary_files" : "off";
// Run settings are materialized at start. Older run snapshots keep their prior behavior.
const runMode = step => step.upstream.length ? step.upstreamContext ?? "off" : "off";
export const needsHandoff = (run, id) => run.steps.some(s => s.upstream.includes(id) && runMode(s) !== "off");
export const needsSummary = (run, id) => run.steps.some(s => s.upstream.includes(id) && runMode(s) === "summary_files");
const clip = (text, size) => text.length > size ? text.slice(0, Math.max(0, size - 40)) + "\n[Truncated; see the full handoff file.]" : text;
const generated = path => [".herdr/workflows/", ".herdr/herdr-workflows/"].some(prefix => path.startsWith(prefix) || path.includes("/" + prefix));

function statusPaths(text) {
  const records = text.split("\0"), paths = [];
  for (let i = 0; i < records.length; i++) {
    const record = records[i]; if (record.length < 4) continue;
    paths.push(record.slice(3));
    if (/[RC]/.test(record.slice(0, 2)) && records[i + 1]) paths.push(records[++i]);
  }
  return [...new Set(paths)].filter(path => !generated(path));
}
export async function snapshotWorktree(run) {
  const first = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: run.folder, on: run.machine, timeout: 4000 });
  if (first.code !== 0) return { available: false, error: "Git file tracking is unavailable in this folder." };
  const root = first.stdout.trim(), options = { cwd: root, on: run.machine, timeout: 4000 };
  const [index, status, deleted] = await Promise.all([
    exec("git", ["ls-files", "--stage", "-z"], options),
    exec("git", ["status", "--porcelain=v1", "-z", "--untracked-files=all"], options),
    exec("git", ["ls-files", "--deleted", "-z"], options)
  ]);
  if ([index, status, deleted].some(r => r.code !== 0)) return { available: false, root, error: "Could not capture Git file state." };
  const files = new Map(), warnings = [], records = index.stdout.split("\0").filter(Boolean);
  let partial = false;
  for (const record of records) {
    const tab = record.indexOf("\t"), path = record.slice(tab + 1), [mode, hash] = record.slice(0, tab).split(" ");
    if (tab < 0 || generated(path)) continue;
    if (files.size >= 4096) { partial = true; break; }
    files.set(path, hash);
  }
  const missing = new Set(deleted.stdout.split("\0").filter(Boolean));
  for (const path of missing) files.delete(path);
  const dirty = statusPaths(status.stdout).filter(path => !missing.has(path));
  if (dirty.length > 256) partial = true;
  // Hash dirty/untracked contents as well as index entries. Comparing status
  // labels alone misses a step editing a file that was already dirty.
  const started = Date.now();
  for (let offset = 0; offset < Math.min(dirty.length, 256); offset += 32) {
    if (Date.now() - started > 6000) { partial = true; break; }
    const paths = dirty.slice(offset, offset + 32), result = await exec("git", ["hash-object", "--no-filters", "--", ...paths], options);
    const hashes = result.stdout.trim().split("\n");
    if (result.code === 0 && hashes.length === paths.length && hashes.every(h => /^[a-f\d]{40,64}$/.test(h))) {
      paths.forEach((path, i) => files.set(path, hashes[i]));
    } else {
      const individual = await Promise.all(paths.map(path => exec("git", ["hash-object", "--no-filters", "--", path], options)));
      individual.forEach((result, i) => {
        const hash = result.stdout.trim(), path = paths[i];
        if (result.code === 0 && /^[a-f\d]{40,64}$/.test(hash)) files.set(path, hash);
        else { partial = true; warnings.push(`Could not fingerprint ${path}.`); }
      });
    }
  }
  return { available: true, root, files: [...files], partial, warnings };
}
export function changedFiles(before, after) {
  if (!before?.available || !after?.available) return null;
  const a = new Map(before.files), b = new Map(after.files), result = [];
  for (const path of new Set([...a.keys(), ...b.keys()])) if (a.get(path) !== b.get(path)) {
    result.push({ path, change: !a.has(path) ? before.partial ? "changed" : "added" : !b.has(path) ? after.partial ? "changed" : "deleted" : "modified" });
  }
  return result.sort((a, b) => a.path.localeCompare(b.path));
}
export function handoffLocation(run, step) {
  const relative = `${stepDirectory(run, step)}/attempt-${step.attempt + 1}-completed.md`;
  const notesRelative = `${stepDirectory(run, step)}/attempt-${step.attempt + 1}-handoff.md`;
  return { relative, notesRelative, path: artifactPath(run, relative), notesPath: artifactPath(run, notesRelative),
    ...(storeFor(run).kind === "appdata" ? { handoffTag: handoffTag(run, step, "complete"), storageKind: "appdata" } : {}) };
}
export function handoffInstruction(run, step, prompt) {
  if (!needsSummary(run, step.id)) return prompt;
  const location = handoffLocation(run, step);
  return [prompt, "", "## Handoff for connected workflow steps",
    location.handoffTag ? "Include a concise handoff in your final reply, as text." : `Before your final reply, write a concise Markdown handoff to ${JSON.stringify(location.notesPath)}. Create its parent directory if needed.`,
    "Record only this step’s work: what you completed, files touched, checks run and their results, important decisions, unfinished work and concrete next actions.",
    location.handoffTag ? inlineHandoffInstruction(location.handoffTag) : "If writing the handoff is unavailable, include those details in your final reply.",
    "Do this as part of the task; do not start extra agents or continue working after the task is finished."
  ].join("\n");
}
export function fallbackHandoff(run, step, warning) {
  return { ...handoffLocation(run, step), attempt: step.attempt, created: Date.now(), summary: "A detailed handoff could not be collected. Inspect the shared worktree before continuing.", files: null, warnings: [warning], errors: [], fileSaved: false, root: run.folder };
}
export function formatHandoff(report, step) {
  return ["# Completed step handoff", "", `Step: ${step.name}`, `Attempt: ${step.attempt + 1}`, `Paths relative to: ${report.root}`, "",
    "## Work completed, checks and remaining issues", "", report.summary || "Agent summary was not requested.", "",
    "## Files changed during this step", "", filesText(report),
    ...(report.warnings.length ? ["", "## Collection notes", "", ...report.warnings] : [])].join("\n");
}
function filesText(report) {
  return report.files === null ? "Per-step file tracking was unavailable. Inspect current files and diffs."
    : report.files.length ? report.files.map(f => `- ${f.change}: ${JSON.stringify(f.path)}`).join("\n") : "No file-content changes observed during this step.";
}
export async function collectStepHandoff(run, step, valid = () => true) {
  const location = handoffLocation(run, step), warnings = [], wantSummary = needsSummary(run, step.id);
  const [snapshot, notes] = await Promise.allSettled([
    snapshotWorktree(run), wantSummary ? location.handoffTag ? exec("hc", ["read", "--lines", "120", step.terminal], { timeout: 3000 }) : readTextFile(location.notesPath, { on: run.machine }) : Promise.resolve(null)
  ]);
  if (!valid()) return null;
  const after = snapshot.status === "fulfilled" ? snapshot.value : { available: false, error: String(snapshot.reason?.message ?? snapshot.reason) };
  const captured = notes.status === "fulfilled" ? location.handoffTag ? extractHandoff(notes.value?.stdout, location.handoffTag) : notes.value?.trim() : null;
  let summary = wantSummary && captured ? clip(captured, 7000) : "";
  if (wantSummary && !summary) {
    warnings.push("Agent-written handoff unavailable; the completion output below is a fallback.");
    try { const screen = await exec("hc", ["read", "--lines", "0", step.terminal], { timeout: 3000 }); summary = "Recent completion output:\n" + screen.stdout.slice(-3500); }
    catch { summary = "Summary unavailable. Inspect the step’s tab and current files."; }
  }
  if (!step.fileBaseline?.available || !after.available) warnings.push(step.fileBaseline?.error || after.error || "Per-step file tracking is unavailable.");
  if (step.fileBaseline?.partial || after.partial) warnings.push("File tracking is partial because of repository size, unsupported file types or collection limits.");
  const report = { ...location, attempt: step.attempt, created: Date.now(), root: after.root || step.fileBaseline?.root || run.folder,
    summary, files: changedFiles(step.fileBaseline, after), warnings, errors: [], fileSaved: false };
  report.text = formatHandoff(report, step);
  if (!valid()) return null;
  if (location.handoffTag && captured) {
    try { await saveCheckpoint(run, { relative: location.notesRelative, text: captured }); report.notesFileSaved = true; }
    catch (e) { report.errors.push(`Agent notes file: ${String(e?.message ?? e)}`); }
  }
  if (!valid()) return null;
  try { return await saveCheckpoint(run, report); }
  catch (e) { return { ...report, errors: [...report.errors, String(e?.message ?? e)] }; }
}
export function withUpstreamContext(run, step, prompt) {
  const mode = runMode(step);
  if (mode === "off") return prompt;
  const parents = [...new Set(step.upstream)].map(id => run.steps.find(s => s.id === id)).filter(Boolean);
  if (!parents.length) return prompt;
  const budget = Math.min(8500, Math.floor(24000 / parents.length));
  const sections = parents.map(parent => {
    const report = parent.handoff;
    const detail = report ? [
      ...(mode === "summary_files" ? ["Full handoff saved in Activity. The notes needed for this step are included here.", "", report.summary || "Summary unavailable."] : []),
      "", `Paths relative to: ${report.root}`, "Files changed during this parent step:", filesText(report),
      ...(report.warnings.length ? ["", ...report.warnings] : [])
    ].join("\n") : "No saved handoff is available for this parent. Inspect the shared worktree and diffs.";
    return `### ${parent.name}\n${clip(detail, budget)}`;
  });
  return [prompt, "", "## Context from completed upstream steps",
    "Use these progress notes as context for your task above. Verify the current files and checks before continuing. Each section describes one direct parent, not the entire worktree’s history.",
    "", ...sections].join("\n\n");
}
