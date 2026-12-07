import { exec, readTextFile } from "herdr";
import { stepDirectory, saveCheckpoint } from "./checkpoint.js";
import { artifactPath, storeFor } from "./artifacts.js";
import { handoffTag, inlineHandoffInstruction, extractHandoff } from "./handoff.js";
import { readAgentResult } from "./agent-result.js";
import { usesResultFiles, resultFileLocation, resultFileInstruction, readResultFile, RECIPIENT_NOTE_LIMIT } from "./result-file.js";
import { promptPreviews } from "./prompt-preview.js";
import { dependencyMode, dependencyRequest } from "./dependencies.js";

export const CONTEXT_OPTIONS = [
  { id: "summary_files", name: "Targeted handoff", description: "Findings and relevant paths each parent selects for this task." },
  { id: "files", name: "Files only", description: "The files each parent changed, without its summary." },
  { id: "off", name: "Off", description: "Use this step’s task and the shared worktree." }
];
export const contextMode = step => step.upstream.length ? step.upstreamContext ?? "summary_files" : "off";
const recipientsFor = (run, id) => run.steps.filter(child => child.upstream.includes(id) && dependencyMode(child, id) === "summary_files");
export const needsFileTracking = (run, id) => run.steps.some(s => s.upstream.includes(id) && dependencyMode(s, id) !== "off");
export const needsHandoff = (run, id) => run.captureResults === true || needsFileTracking(run, id);
export const needsSummary = (run, id) => run.captureResults === true || recipientsFor(run, id).length > 0;
const SUMMARY_LIMIT = 7000, RESULT_LIMIT = 64000;
const contextTruncated = "\n[Context excerpt truncated. Read the complete parent result file when provided; otherwise verify omitted evidence from project files.]";
const clip = (text, size, notice = contextTruncated) => text.length > size ? text.slice(0, Math.max(0, size - notice.length)) + notice : text;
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
  const recipients = run.recipientHandoffs ? recipientsFor(run, step.id) : [];
  const previews = promptPreviews(recipients);
  for (const child of recipients) {
    const request = dependencyRequest(child, step.id);
    if (typeof request === "string") previews.set(child.id, { requestedEvidence: request });
  }
  return [prompt, "", run.captureResults ? "## Save this step’s result" : "## Handoff for connected workflow steps",
    usesResultFiles(run) ? "Save your task result, including the requested deliverable, using the result-file contract below."
      : location.handoffTag ? run.captureResults ? "Put your task result, including the requested deliverable, inside the delimited block in your final reply." : "Include a concise handoff in your final reply, as text." : `Before your final reply, write a concise Markdown handoff to ${JSON.stringify(location.notesPath)}. Create its parent directory if needed.`,
    run.recipientHandoffs ? "Begin the complete deliverable with the key findings or decisions and supporting evidence."
      : "Begin with a compact transfer summary containing the actual key findings (with IDs where used) or decisions, essential evidence or artifact locations, and anything dependent steps still need. Downstream agents may receive only the beginning of this result: put substantive outcomes before method, coverage and supporting detail. Saying that you completed the task or found several issues does not convey those outcomes.",
    "Record this step’s outcomes, concrete findings or decisions, relevant evidence and artifact locations, files touched, checks actually run and their results, limitations and any unfinished work. Include the information a dependent step needs; do not refer it to an earlier conversation it cannot see.",
    usesResultFiles(run) ? resultFileInstruction(resultFileLocation(run, step), undefined, run.maxParallelSteps > 1 && needsFileTracking(run, step.id), previews) : location.handoffTag ? inlineHandoffInstruction(location.handoffTag) : "If writing the handoff is unavailable, include those details in your final reply.",
    "Finish when this step’s requested work and final reply are complete. The workflow runner schedules the remaining steps."
  ].join("\n");
}
export function fallbackHandoff(run, step, warning) {
  const prior = step.recaptureBaseline;
  return { ...handoffLocation(run, step), attempt: step.attempt, created: Date.now(), summary: "The agent’s result could not be captured. Recapture this result before continuing; do not assume missing findings or checks.", summaryStatus: "unavailable", files: prior?.files ?? null,
    ...(prior?.observedFiles ? { observedFiles: prior.observedFiles } : {}), filesRequested: needsFileTracking(run, step.id),
    warnings: [...(prior?.warnings ?? []).filter(w => /file tracking|fingerprint|file attribution/i.test(w)), warning], errors: [], fileSaved: false, root: prior?.root || run.folder };
}
export function formatHandoff(report, step) {
  return ["# Completed step handoff", "", `Step: ${step.name}`, `Attempt: ${step.attempt + 1}`, `Paths relative to: ${report.root}`, "",
    "## Work completed, checks and remaining issues", "", report.result || report.summary || "Agent summary was not requested.", "",
    "## Worktree changes observed during this step", "", filesText(report),
    ...(report.warnings?.length ? ["", "## Collection notes", "", ...report.warnings] : []),
    ...(report.terminalExcerpt ? ["", "## Unverified terminal excerpt (diagnostic only)", "", report.terminalExcerpt] : [])].join("\n");
}
function filesText(report) {
  return report.filesRequested === false ? "File tracking was not requested for this step." : !Array.isArray(report.files) ? "Per-step file tracking was unavailable. Inspect current files and diffs."
    : report.files.length ? report.files.map(f => `- ${f.change}: ${JSON.stringify(f.path)}`).join("\n") : "No file-content changes observed during this step.";
}
async function captureResult(run, step, location, valid, sleep) {
  let excerpt = "", error = "";
  // Core can report completion before the agent TUI paints its final reply.
  // Retry reads only; never ask the agent to repeat a task or a final reply.
  for (let attempt = 0; attempt < 5 && valid(); attempt++) {
    if (attempt > 1) { await sleep([0, 0, 200, 400, 800][attempt]); if (!valid()) break; }
    try {
      if (usesResultFiles(run)) {
        const result = await readResultFile(resultFileLocation(run, step));
        if (!valid()) return null;
        return { ...result, excerpt: "", error: "" };
      }
      let notes;
      if (location.handoffTag) {
        try {
          const record = await readAgentResult(run, step, location.handoffTag);
          if (!valid()) return null;
          if (record?.state === "captured") return { text: record.text, source: record.source, excerpt: "", error: "" };
          if (record && record.state !== "missing") {
            error = `Codex completion record: ${record.state}.`;
            continue;
          }
        } catch (e) { error = String(e?.message ?? e); }
        const response = await exec("hc", ["read", "--lines", attempt ? "4000" : "120", step.terminal], { timeout: 3000 });
        if (response.code !== 0) throw new Error(response.stderr || "Terminal output is unavailable.");
        excerpt = String(response.stdout ?? "").slice(-3000);
        notes = extractHandoff(response.stdout, location.handoffTag);
      } else notes = await readTextFile(location.notesPath, { on: run.machine });
      if (notes?.trim()) return { text: notes.trim(), source: { kind: location.handoffTag ? "terminal" : "file" }, excerpt: "", error: "" };
    } catch (e) { error = String(e?.message ?? e); }
  }
  return { text: null, excerpt, error };
}
export async function collectStepHandoff(run, step, valid = () => true, sleep = async () => {}, prior = null, sharedFileWindow = () => step.sharedFileWindow) {
  const location = handoffLocation(run, step), warnings = [], wantSummary = needsSummary(run, step.id), filesRequested = needsFileTracking(run, step.id);
  const [snapshot, notes] = await Promise.allSettled([
    filesRequested && !prior ? snapshotWorktree(run) : Promise.resolve(null), wantSummary ? captureResult(run, step, location, valid, sleep) : Promise.resolve(null)
  ]);
  if (!valid()) return null;
  const after = snapshot.status === "fulfilled" ? snapshot.value : { available: false, error: String(snapshot.reason?.message ?? snapshot.reason) };
  const capture = notes.status === "fulfilled" ? notes.value : null, captured = capture?.text;
  const result = captured ? clip(captured, RESULT_LIMIT, "\n[Stored result truncated at 64,000 characters. Inspect the step’s tab for omitted details.]") : "";
  let summary = captured ? clip(captured, SUMMARY_LIMIT) : "";
  if (wantSummary && !summary) {
    warnings.push(usesResultFiles(run) ? "No complete result file was saved for this attempt. Following steps remain blocked until the result is recovered." : "No complete matching agent result was captured. The terminal excerpt is diagnostic output, not a verified summary.");
    if (capture?.error) warnings.push(`Result capture: ${capture.error}`);
    summary = "The agent’s result is unavailable. Reconstruct required information from the project, or ask the user to inspect the parent tab. Do not assume missing findings or checks.";
  }
  if (prior) warnings.push(...(prior.warnings ?? []).filter(warning => /file tracking|fingerprint/i.test(warning) || !prior.observedFiles && /file attribution/i.test(warning)));
  else {
    if (filesRequested && (!step.fileBaseline?.available || !after?.available)) warnings.push(step.fileBaseline?.error || after?.error || "Per-step file tracking is unavailable.");
    if (filesRequested && (step.fileBaseline?.partial || after?.partial)) warnings.push("File tracking is partial because of repository size, unsupported file types or collection limits.");
  }
  if (!run.recipientHandoffs && captured?.length > SUMMARY_LIMIT) warnings.push("Only a summary excerpt is passed downstream; omitted details remain in this step’s captured result in Activity or its tab.");
  if (captured?.length > RESULT_LIMIT) warnings.push("The stored result reached its size limit; inspect the step’s tab for the remainder.");
  let files = prior ? prior.files : filesRequested ? changedFiles(step.fileBaseline, after) : null;
  const observed = prior ? prior.observedFiles : files?.length && sharedFileWindow() ? files : null;
  if (observed) {
    if (Array.isArray(capture?.changedPaths)) {
      const claimed = new Set(capture.changedPaths);
      files = observed.filter(file => claimed.has(file.path));
    } else {
      files = null;
      warnings.push("File attribution is unavailable because steps overlapped and this agent did not supply a valid list of its changed paths.");
    }
  }
  const report = { ...location, attempt: step.attempt, created: Date.now(), root: prior?.root || after?.root || step.fileBaseline?.root || run.folder,
    result, summary, summaryStatus: wantSummary ? captured ? "captured" : "unavailable" : "not_requested",
    ...(!captured && observed ? { observedFiles: observed } : {}),
    ...(capture?.source ? { resultSource: capture.source } : {}),
    summaryTruncated: Boolean(captured?.length > SUMMARY_LIMIT), resultTruncated: Boolean(captured?.length > RESULT_LIMIT),
    terminalExcerpt: capture?.excerpt || "", filesRequested, files, warnings, errors: [], fileSaved: false };
  if (run.recipientHandoffs && capture?.recipientNotes) {
    const entries = [];
    for (const child of recipientsFor(run, step.id)) {
      if (!Object.hasOwn(capture.recipientNotes, child.id)) continue;
      const note = capture.recipientNotes[child.id];
      if (note === null && dependencyRequest(child, step.id) === undefined) entries.push([child.id, null]);
      else if (typeof note === "string" && note.trim()) entries.push([child.id, clip(note.trim(), RECIPIENT_NOTE_LIMIT, "\n[Note truncated]")]);
    }
    report.recipientNotes = Object.fromEntries(entries);
  }
  report.text = formatHandoff(report, step);
  if (!valid()) return null;
  if (location.handoffTag && captured) {
    try { await saveCheckpoint(run, { relative: location.notesRelative, text: result }); report.notesFileSaved = true; }
    catch (e) { report.errors.push(`Agent notes file: ${String(e?.message ?? e)}`); }
  }
  if (!valid()) return null;
  try { return await saveCheckpoint(run, report); }
  catch (e) { return { ...report, errors: [...report.errors, String(e?.message ?? e)] }; }
}
const legacyFallbackWarning = warning => /agent-written handoff unavailable|detailed handoff (?:unavailable|could not be collected)/i.test(warning);
function unavailableSummary(report) {
  if (report.summaryStatus != null) return report.summaryStatus !== "captured";
  // Older runs stored a terminal viewport in `summary` when collection failed.
  // Keep it in historical Activity, but never upgrade it to captured agent notes.
  return !report.summary?.trim() || /^Recent completion output:|^A detailed handoff could not be collected\.|^Summary unavailable\./.test(report.summary)
    || (report.warnings ?? []).some(legacyFallbackWarning);
}
function contextBudgets(details) {
  const fairShare = Math.min(8500, Math.floor(24000 / details.length));
  const budgets = details.map(detail => Math.min(detail.length, fairShare));
  let remaining = 24000 - budgets.reduce((total, budget) => total + budget, 0);
  // Short parents return unused space to the join. Redistribute equally among
  // parents still needing space, retaining the total and per-parent limits.
  while (remaining > 0) {
    const eligible = details.map((detail, i) => i).filter(i => budgets[i] < Math.min(details[i].length, 8500));
    if (!eligible.length) break;
    const share = Math.max(1, Math.floor(remaining / eligible.length));
    for (const i of eligible) {
      const extra = Math.min(share, remaining, Math.min(details[i].length, 8500) - budgets[i]);
      budgets[i] += extra; remaining -= extra;
    }
  }
  return budgets;
}
export function contextParents(run, step) {
  return [...new Set(step.upstream)].map(id => run.steps.find(s => s.id === id)).filter(parent => {
    if (!parent) return false;
    const mode = dependencyMode(step, parent.id);
    if (mode === "off") return false;
    return !(mode === "summary_files" && run.recipientHandoffs && parent.handoff?.recipientNotes?.[step.id] === null
      && dependencyRequest(step, parent.id) === undefined);
  });
}
export function withUpstreamContext(run, step, prompt) {
  const parents = contextParents(run, step);
  if (!parents.length) return prompt;
  const details = parents.map(parent => {
    const mode = dependencyMode(step, parent.id);
    const report = parent.handoff;
    const unavailable = report && unavailableSummary(report);
    const resultFile = report?.resultSource?.kind === "result_file" ? report.resultSource.path : null;
    if (run.recipientHandoffs && mode === "summary_files") {
      if (!report || unavailable || !resultFile) return "Parent result unavailable. Verify required inputs in the shared worktree.";
      const note = report.recipientNotes?.[step.id];
      const request = dependencyRequest(step, parent.id);
      return [`Complete parent result file: ${JSON.stringify(resultFile)}`,
        ...(typeof request === "string" ? [`Requested evidence: ${JSON.stringify(request)}`] : []),
        typeof note === "string" ? note : "No targeted note was saved for this task. Consult the parent result file if you need its evidence."].join("\n");
    }
    const detail = report ? [
      ...(mode === "summary_files" ? [unavailable ? "Parent result unavailable. Do not infer findings or checks from completion status."
        : report.summaryTruncated ? resultFile ? "Partial parent result: read the complete result file for omitted findings and evidence." : "Partial parent result: only an excerpt is included. Recover omitted evidence from project files or ask the user to inspect the parent tab."
          : "Captured parent notes follow. Verify claims against current project evidence.",
        ...(!unavailable && resultFile ? [`Complete parent result file: ${JSON.stringify(resultFile)}`] : []),
        "", unavailable ? "Reconstruct required information from the project, or ask the user to inspect the parent tab. Unverified terminal output is omitted." : report.summary] : []),
      "", `Paths relative to: ${report.root}`, "Worktree changes observed during this parent step:", filesText(report),
      ...(report.warnings?.length ? ["", ...report.warnings.map(warning => legacyFallbackWarning(warning) ? "Legacy handoff capture was unavailable; its unverified terminal excerpt is omitted." : warning)] : [])
    ].join("\n") : "No saved handoff is available for this parent. Inspect the shared worktree and diffs.";
    return detail;
  });
  const budgets = contextBudgets(details);
  const sections = parents.map((parent, i) => `### ${parent.name}\n${clip(details[i], budgets[i])}`);
  return [prompt, "", "## Context from completed upstream steps",
    "Use these progress notes as context for your task above. Verify the current files and checks before continuing. Each section describes one direct parent, not the entire worktree’s history.",
    "", ...sections].join("\n\n");
}
