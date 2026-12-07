"""A temporary Core agent for protocol tests; makes no model calls."""
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import select
import sys
import time
import tty


def emit(value):
    sys.stdout.write(value)
    sys.stdout.flush()


def status(value):
    emit("\x1b]7501;state=" + value + ":app=codex\x07")


if sys.argv[1] == "--helper":
    status("working")
    time.sleep(3)
    evidence = Path(sys.argv[2])
    temporary = evidence.with_suffix(".tmp")
    temporary.write_text("HELPER_EVIDENCE_" + secrets.token_hex(6), encoding="utf-8")
    temporary.replace(evidence)
    status("done")
    raise SystemExit(0)


tty.setraw(sys.stdin.fileno())
emit("\x1b[?2004h")  # Accept multiline tasks as one bracketed paste.
status("idle")
if "--busy-startup" in sys.argv[2:]:
    # Report ready while still redrawing, until the harness observes Core's
    # pre-paste rejection. The parent runner must retry in this terminal.
    settled = Path(sys.argv[1] + ".settle")
    deadline = time.monotonic() + 15
    while not settled.exists() and time.monotonic() < deadline:
        emit("Loading fixture " + str(time.monotonic()) + "\r")
        time.sleep(0.035)
data = b""
while True:
    ready, _, _ = select.select([sys.stdin], [], [], 60)
    if not ready:
        raise SystemExit("No task received")
    data += os.read(sys.stdin.fileno(), 65536)
    pasted = b"\x1b[200~" in data
    if pasted:
        end = data.find(b"\x1b[201~")
        if end < 0 or not data[end + 6:].strip(b" \t").endswith((b"\r", b"\n")):
            continue
    elif not data.endswith((b"\r", b"\n")):
        continue
    prompt = data.replace(b"\x1b[200~", b"").replace(b"\x1b[201~", b"").decode("utf-8").strip()
    Path(sys.argv[1]).write_text(json.dumps({"prompt": prompt}), encoding="utf-8")
    task = re.search(r"TASK_ID=([a-z]+)", prompt).group(1)
    tag = json.loads(re.search(r'^Handoff tag: ("[^\n]+")$', prompt, re.M).group(1))
    result_match = re.search(r'^Result file: ("[^\n]+")$', prompt, re.M)
    status("working")
    evidence = ""
    if task in {"audit", "keyboard"}:
        # Both independent agents must receive their tasks before either can finish.
        markers = Path(sys.argv[1]).parent
        (markers / (task + ".ready")).touch()
        sibling = markers / ("keyboard.ready" if task == "audit" else "audit.ready")
        deadline = time.monotonic() + 12
        while not sibling.exists() and time.monotonic() < deadline:
            time.sleep(0.05)
        if not sibling.exists():
            raise SystemExit("Independent audit did not start concurrently")
    if task == "audit":
        path = Path(sys.argv[1] + ".evidence")
        # This CLI has no provider-native subagent tools. Parentage is
        # inherited from the real Core terminal, just as it is for hc users.
        child = json.loads(subprocess.check_output([
            "hc", "run", "--bg", "--rm", "--no-notify", "--json", "--",
            sys.executable, __file__, "--helper", str(path)
        ], text=True))
        assert child["parent"] == os.environ["HC_TERMINAL_ID"]
        status("done")  # An intermediate parent turn, with a helper still running.
        time.sleep(1.7)
        status("working")
        deadline = time.monotonic() + 10
        while not path.exists() and time.monotonic() < deadline:
            time.sleep(0.05)
        evidence = "Verified by parent: " + path.read_text(encoding="utf-8") + "\n"
    time.sleep(0.1)
    # The turn can finish before the final TUI response has rendered.
    status("done")
    time.sleep(0.35)
    if result_match:
        # Deliberately keep the complete result out of the terminal. Capture
        # must work for any CLI, independent of its TUI, scrollback or logs.
        path = Path(json.loads(result_match.group(1)))
        body = ("HERDR_HANDOFF_BEGIN_" + tag + "\nRESULT_" + task +
                ": source-supported usability evidence; no project changes.\n" + evidence +
                "".join("Evidence item " + str(n) + " for " + task + ".\n" for n in range(180)) +
                "END_RESULT_" + task + "\nHERDR_HANDOFF_END_" + tag + "\n" +
                "HERDR_CHANGED_FILES_" + tag + " []\n")
        recipients = re.search(r"^Handoff recipients: (.+)$", prompt, re.M)
        if recipients:
            notes = {child: f"RESULT_{task} for {child}. {evidence}".strip()
                     for child in json.loads(recipients.group(1))}
            body += f"HERDR_RECIPIENT_NOTES_{tag} {json.dumps(notes)}\n"
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = Path(str(path) + ".tmp")
        temporary.write_text(body, encoding="utf-8")
        temporary.replace(path)
        emit("\r\nResult file saved. The terminal intentionally contains no result.\r\n")
        status("idle")
        while True:
            time.sleep(1)
    emit("\r\nHERDR_HANDOFF_BEGIN_" + tag + "\r\n")
    emit("RESULT_" + task + ": source-supported usability evidence; no project changes.\r\n")
    # The beginning must be recoverable beyond the old 120-line history window.
    for number in range(180):
        emit("Evidence item " + str(number) + " for " + task + ".\r\n")
    emit("END_RESULT_" + task + "\r\nHERDR_HANDOFF_END_" + tag + "\r\n")
    status("idle")
    # Remain available for capture until the test explicitly cleans up.
    while True:
        time.sleep(1)
