import { exec, readTextFile } from "herdr";
import { stepDirectory, withArtifactWrite, artifactPath, storeFor } from "./artifacts.js";
import { handoffTag, inlineHandoffInstruction, extractHandoff } from "./handoff.js";
import { usesResultFiles, resultFileLocation, resultFileInstruction, readResultFile } from "./result-file.js";
export { stepDirectory } from "./artifacts.js";

export const CHECKPOINT_GRACE = 30000;
const quote = value => "'" + String(value).replace(/'/g, "'\\''") + "'";
const clipped = (value, size = 14000) => String(value ?? "").slice(-size);
export function newCheckpoint(run, step) {
  const directory = stepDirectory(run, step);
  const relative = `${directory}/attempt-${step.attempt + 1}.md`, notesRelative = `${directory}/attempt-${step.attempt + 1}-agent.md`;
  const absolute = relative => artifactPath(run, relative);
  const text = ["# Workflow timeout handoff", "", `Workflow: ${run.name}`, `Step: ${step.name}`, `Attempt: ${step.attempt + 1}`,
    `Worktree: ${run.folder}`, `Time limit: ${step.timeout} minutes from agent launch`, `Recorded: ${new Date().toISOString()}`, "",
    "The step reached its time limit. The workflow is halted while progress is saved and the agent is stopped.",
    "Files already changed in the worktree are preserved. Inspect their current contents before continuing.", "", "## Original task", "", step.prompt,
    ...(step.retryContext ? ["", "## Earlier handoff saved in Activity", "", clipped(step.retryContext.text, 5000)] : [])].join("\n");
  return { attempt: step.attempt, created: Date.now(), relative, notesRelative, path: absolute(relative), notesPath: absolute(notesRelative), text, fileSaved: false, notes: "", errors: [],
    ...(usesResultFiles(run) && (run.resultStore || !run.machine) ? { resultFile: resultFileLocation(run, step, "timeout") } : {}),
    ...(storeFor(run).kind === "appdata" ? { handoffTag: handoffTag(run, step, "timeout"), storageKind: "appdata" } : {}) };
}
export async function captureProgress(run, step) {
  const results = await Promise.allSettled([
    step.terminal ? exec("hc", ["read", "--lines", "80", step.terminal], { timeout: 4000 }) : Promise.resolve({ code: 0, stdout: "Agent launch has not returned a terminal yet." }),
    exec("git", ["status", "--short"], { cwd: run.folder, on: run.machine, timeout: 4000 }),
    exec("git", ["diff", "--stat"], { cwd: run.folder, on: run.machine, timeout: 4000 })
  ]);
  return results.map((result, i) => {
    const title = ["Recent agent output", "Worktree file status", "Tracked change summary"][i];
    const body = result.status === "fulfilled" && result.value.code === 0 ? clipped(result.value.stdout, i ? 5000 : 14000) || "(empty)"
      : `Unavailable: ${result.status === "rejected" ? String(result.reason?.message ?? result.reason) : clipped(result.value.stderr, 500)}`;
    return `\n\n## ${title}\n\n${body}`;
  }).join("");
}
export async function saveCheckpoint(run, checkpoint, destination = storeFor(run)) {
  // hc's file writer creates the parent folders and also handles remote paths.
  // All content and paths are single-quoted shell literals, never shell code.
  return withArtifactWrite(run, async () => {
    const store = destination, path = artifactPath({ ...run, artifactStore: store }, checkpoint.relative);
    const args = ["hc", "file", "write", "--json", ...(store.machine ? ["--on", store.machine] : []), "--", path];
    const result = await exec("sh", ["-c", `printf '%s' ${quote(checkpoint.text)} | ${args.map(quote).join(" ")}`], { timeout: 4000 });
    if (result.code !== 0) throw new Error(result.stderr || "Could not write report to the worktree.");
    return { ...checkpoint, fileSaved: true };
  });
}
export const handoffPrompt = checkpoint => [
  "The workflow's step time limit has been reached. Stop implementation now; do not resume the original task or start any agents.",
  checkpoint.resultFile ? "You have a short shutdown grace period. Save a concise handoff in the result file immediately."
    : checkpoint.handoffTag ? "You have a short shutdown grace period. Return a concise handoff immediately." : `You have a short shutdown grace period. Write a concise Markdown handoff to ${JSON.stringify(checkpoint.notesPath)}.`,
  "Stop any delegated work and include its verified findings or outstanding assignments in your handoff.",
  "Use your current conversation context to record: work completed, files changed, checks run and their results, work left unfinished, important decisions, and concrete next actions for a retry.",
  checkpoint.resultFile ? resultFileInstruction(checkpoint.resultFile, "shutdown handoff, including unfinished work,") : checkpoint.handoffTag ? inlineHandoffInstruction(checkpoint.handoffTag) : "If you cannot write the file, put the handoff in your final reply.",
  "Do not claim unfinished checks passed. Finish immediately after the handoff."
].join("\n");
export async function readHandoff(run, step, checkpoint, waitForPublication = async () => false) {
  if (checkpoint.resultFile) {
    let result;
    while (!result) {
      try { result = await readResultFile(checkpoint.resultFile); }
      catch (e) {
        if (!await waitForPublication()) return { ...checkpoint, errors: [...checkpoint.errors, `Timeout result file: ${String(e?.message ?? e)}`] };
      }
    }
    const notes = clipped(result.text, 14000);
    const updated = { ...checkpoint, notes, resultSource: result.source, text: checkpoint.text + "\n\n## Agent handoff\n\n" + notes };
    try { await saveCheckpoint(run, { relative: checkpoint.notesRelative, text: notes }); updated.notesFileSaved = true; }
    catch (e) { updated.errors = [...checkpoint.errors, `Agent notes file: ${String(e?.message ?? e)}`]; }
    return updated;
  }
  if (checkpoint.handoffTag) {
    const screen = await exec("hc", ["read", "--lines", "120", step.terminal], { timeout: 3000 });
    const notes = extractHandoff(screen.stdout, checkpoint.handoffTag);
    if (!notes) return { ...checkpoint, text: checkpoint.text + "\n\n## Final agent output (structured handoff unavailable)\n\n" + clipped(screen.stdout, 10000) };
    const updated = { ...checkpoint, notes: clipped(notes, 14000), text: checkpoint.text + "\n\n## Agent handoff\n\n" + clipped(notes, 14000) };
    try { await saveCheckpoint(run, { relative: checkpoint.notesRelative, text: updated.notes }); updated.notesFileSaved = true; }
    catch (e) { updated.errors.push(`Agent notes file: ${String(e?.message ?? e)}`); }
    return updated;
  }
  let notes = null;
  try { notes = await readTextFile(checkpoint.notesPath, { on: run.machine }); } catch { /* The screen snapshot remains a fallback. */ }
  if (notes?.trim()) return { ...checkpoint, notes: clipped(notes, 14000), text: checkpoint.text + "\n\n## Agent handoff\n\n" + clipped(notes, 14000) };
  const result = await exec("hc", ["read", "--lines", "80", step.terminal], { timeout: 3000 });
  return { ...checkpoint, text: checkpoint.text + "\n\n## Final agent output (handoff notes unavailable)\n\n" + clipped(result.stdout, 10000) };
}
export function retryPrompt(step) {
  if (!step.retryContext) return step.prompt;
  const report = step.retryContext;
  return [step.prompt, "", "---", "This is an explicit retry of an interrupted workflow step. Continue the work already present in the shared worktree.",
    "The prior progress report and any agent handoff notes are included below. Continue from this saved context and the existing worktree files.",
    "Inspect the files and diffs, verify what is already complete, and pick up the remaining work. The original task above remains the goal.",
    "", "## Saved progress report", "", report.text].filter(line => line !== null).join("\n");
}
