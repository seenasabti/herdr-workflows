"""A temporary Core agent for protocol tests; makes no model calls."""
import json
import os
from pathlib import Path
import re
import select
import sys
import time
import tty


def emit(value):
    sys.stdout.write(value)
    sys.stdout.flush()


def status(value):
    emit("\x1b]7501;state=" + value + ":app=codex\x07")


tty.setraw(sys.stdin.fileno())
emit("\x1b[?2004h")  # Accept multiline tasks as one bracketed paste.
status("idle")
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
    status("working")
    time.sleep(0.1)
    # The turn can finish before the final TUI response has rendered.
    status("done")
    time.sleep(0.35)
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
