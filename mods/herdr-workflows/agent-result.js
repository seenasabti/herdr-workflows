import { exec } from "herdr";
import { extractHandoff } from "./handoff.js";

// Read the completed message, not Codex's virtualized, user-scrollable terminal.
// Match the exact delivered task and worktree; tags alone can appear in quotes.
// Run on the agent's machine and honor its CODEX_HOME. No project files change.
export const READ_CODEX_RESULT = String.raw`
import datetime, json, os, pathlib, sys
request = json.loads(sys.argv[1])
begin = "HERDR_HANDOFF_BEGIN_" + request["tag"]
end = "HERDR_HANDOFF_END_" + request["tag"]
def has_handoff(text):
    start = None
    lines = text.splitlines()
    for i, line in enumerate(lines):
        marker = line.strip().lstrip("•›").strip().strip(chr(96)).strip()
        if marker == begin:
            start = i + 1
        elif marker == end and start is not None and any(part.strip() for part in lines[start:i]):
            return True
    return False

root = pathlib.Path(os.environ.get("CODEX_HOME") or pathlib.Path.home() / ".codex") / "sessions"
day = datetime.datetime.fromtimestamp(request["launched"] / 1000, datetime.timezone.utc).date()
paths = []
for offset in (-1, 0, 1):
    directory = root / (day + datetime.timedelta(days=offset)).strftime("%Y/%m/%d")
    if directory.is_dir():
        paths.extend(directory.glob("*.jsonl"))
matches = []
budget = 256 * 1024 * 1024
for path in sorted(paths, reverse=True)[:1000]:
    try:
        size = path.stat().st_size
        if path.stat().st_mtime * 1000 < request["launched"] - 5000:
            continue
        if size > 64 * 1024 * 1024 or size > budget:
            continue
        budget -= size
        owned = False
        active = False
        matched = False
        final = None
        completed = None
        with path.open(encoding="utf-8") as stream:
            for line in stream:
                try:
                    row = json.loads(line)
                except (ValueError, UnicodeError):
                    continue
                if not isinstance(row, dict):
                    continue
                payload = row.get("payload") or {}
                if not isinstance(payload, dict):
                    continue
                if row.get("type") == "session_meta":
                    owned = os.path.realpath(payload.get("cwd", "")) == os.path.realpath(request["folder"])
                    if not owned:
                        break
                if not owned:
                    continue
                if row.get("type") == "response_item" and payload.get("type") == "message":
                    text = "\n".join(part.get("text", "") for part in payload.get("content", []) if isinstance(part, dict))
                    if payload.get("role") == "user":
                        if text == request["prompt"]:
                            active = True
                            matched = True
                            final = completed = None
                        elif active:
                            # A clarification can continue a task until its first complete handoff.
                            final = completed = None
                    elif active and payload.get("role") == "assistant" and payload.get("phase") == "final_answer":
                        final = text
                if active and row.get("type") == "event_msg" and payload.get("type") == "task_complete" and final:
                    # Current Codex records include the final reply here as well.
                    # A mismatched completion must never certify a prior message.
                    if payload.get("last_agent_message", final) == final:
                        completed = final
                        if has_handoff(completed):
                            break
        if matched:
            matches.append({"state": "captured" if completed else "pending", "text": completed, "path": str(path)})
    except (OSError, UnicodeError):
        continue
if len(matches) > 1:
    print(json.dumps({"state": "ambiguous"}))
elif matches:
    reply = matches[0]
    if len(reply.get("text") or "") > 1024 * 1024:
        reply = {"state": "too_large"}
    print(json.dumps(reply))
else:
    print(json.dumps({"state": "missing"}))
`;

export function canReadAgentResult(step) {
  const executable = step.argv?.[0]?.split(/[\\/]/).pop().replace(/\.exe$/, "");
  return (step.agent === "codex" || executable === "codex") && Boolean(step.submittedPrompt) && Number.isFinite(step.launched);
}
export async function readAgentResult(run, step, tag) {
  if (!canReadAgentResult(step)) return null;
  const response = await exec("python3", ["-c", READ_CODEX_RESULT, JSON.stringify({
    folder: run.folder, prompt: step.submittedPrompt, launched: step.launched, tag
  })], { on: run.machine, timeout: 4000 });
  if (response.code !== 0) throw new Error(response.stderr || "Codex completion record is unavailable.");
  const record = JSON.parse(response.stdout);
  if (!["captured", "missing", "pending", "ambiguous", "too_large"].includes(record?.state)) throw new Error("Invalid Codex completion record response.");
  if (record.state !== "captured") return record;
  const text = extractHandoff(record.text, tag);
  return { state: text ? "captured" : "invalid", text, source: { kind: "codex_session", path: record.path } };
}
