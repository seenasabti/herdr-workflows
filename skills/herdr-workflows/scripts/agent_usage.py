#!/usr/bin/env python3
"""Report how much of each agent's usage allowance is left, for choosing agents.

Each figure comes from the agent's own CLI or files:
  Claude Code  `claude -p /usage`, a local command: live, and no model call.
  Codex        the latest rate limits recorded in its recent sessions, as fresh
               as Codex's last turn.
  Cursor       its CLI reports no usage; `agent about` gives only the plan.

Prints JSON: {"checkedAt", "agents": {key: {"limits": [...] or null, ...}}}.
Each limit has "name", "usedPercent" and when it resets. An agent that can't be
checked has "error" or "note" instead of figures.
"""
import argparse
import json
import math
import os
import re
import shutil
import subprocess
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

AGENTS = ("claude", "codex", "cursor")
SESSIONS_SEARCHED = 20
# "Current week (all models): 83% used · resets Dec 10 at 11am (America/New_York)"
CLAUDE_LIMIT = re.compile(r"^(?P<name>[^:\n]+):\s*(?P<used>\d+(?:\.\d+)?)% used(?:\s*·\s*resets\s+(?P<resets>.+))?$")


def iso(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def run(argv, timeout):
    # A neutral folder keeps the check out of any project's session history.
    return subprocess.run(argv, capture_output=True, text=True, timeout=timeout, cwd=tempfile.gettempdir())


def claude_usage():
    if not shutil.which("claude"):
        return {"error": "Claude Code is not installed."}
    try:
        done = run(["claude", "-p", "/usage", "--output-format", "json"], 90)
        response = json.loads(done.stdout)
        if not isinstance(response, dict) or not isinstance(response.get("result"), str):
            raise ValueError("Expected a text result.")
        text = response["result"]
    except (subprocess.TimeoutExpired, ValueError) as error:
        return {"error": f"`claude -p /usage` gave no usage: {error}"}
    limits = []
    for line in text.splitlines():
        match = CLAUDE_LIMIT.match(line.strip())
        if match:
            limits.append({"name": match["name"].strip(), "usedPercent": float(match["used"]), "resets": match["resets"]})
    lines = [line for line in text.splitlines() if line.strip()]
    if not limits:
        return {"limits": None, "note": lines[0] if lines else "Claude Code reported no plan limits."}
    return {"source": "claude -p /usage", "billing": lines[0], "limits": limits}


def window_name(minutes):
    if not minutes:
        return "Limit"
    return f"{minutes // 1440}-day" if minutes % 1440 == 0 else f"{minutes // 60}-hour" if minutes % 60 == 0 else f"{minutes}-minute"


def find_rate_limits(value):
    if isinstance(value, dict):
        if isinstance(value.get("rate_limits"), dict):
            return value["rate_limits"]
        for child in value.values():
            found = find_rate_limits(child)
            if found:
                return found
    return None


def reverse_lines(stream):
    """Read the tail of an append-only session without loading its entire transcript."""
    position = stream.seek(0, os.SEEK_END)
    partial = b""
    while position:
        size = min(position, 65536)
        position -= size
        stream.seek(position)
        lines = (stream.read(size) + partial).split(b"\n")
        partial = lines[0]
        yield from reversed(lines[1:])
    yield partial


def session_rate_limits(stream):
    """Prefer the last timestamped reading. Keep an undated reading for older logs."""
    fallback = None
    for line in reverse_lines(stream):
        if b'"rate_limits"' not in line:
            continue
        try:
            event = json.loads(line)
        except ValueError:
            continue
        limits = find_rate_limits(event)
        if not limits or not any(limits.get(key) for key in ("primary", "secondary", "rate_limit_reached_type")):
            continue
        try:
            saved = datetime.fromisoformat(event["timestamp"].replace("Z", "+00:00")).timestamp()
        except (KeyError, AttributeError, ValueError, OverflowError):
            fallback = fallback or limits
            continue
        return limits, saved
    return fallback, None


def latest_rate_limits(files):
    """Compare usage events across sessions. Unrelated activity also changes file times."""
    recent = []
    for path in files:
        try:
            recent.append((path.stat().st_mtime, path))
        except OSError:
            continue
    newest = fallback = None
    for modified, path in sorted(recent, reverse=True)[:SESSIONS_SEARCHED]:
        try:
            with path.open("rb") as stream:
                limits, saved = session_rate_limits(stream)
        except OSError:
            continue
        if saved is None:
            if limits and fallback is None:
                fallback = limits, path, modified
        elif newest is None or saved > newest[2]:
            newest = limits, path, saved
    return newest or fallback or (None, None, None)


def codex_usage(now):
    sessions = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex") / "sessions"
    files = list(sessions.glob("*/*/*/*.jsonl"))
    if not files:
        return {"limits": None, "note": "No Codex session yet, so no usage is known."}
    # A session that has just started may not have recorded figures yet.
    limits, source, saved = latest_rate_limits(files)
    if not limits:
        return {"limits": None, "note": "No recent Codex session recorded usage figures."}
    report = []
    expired = set()
    reached = limits.get("rate_limit_reached_type")
    for key in ("primary", "secondary"):
        window = limits.get(key)
        if not isinstance(window, dict) or window.get("used_percent") is None:
            continue
        resets = window.get("resets_at")
        used = window["used_percent"]
        minutes = window.get("window_minutes")
        if (type(used) not in (int, float) or not math.isfinite(used) or used < 0
                or (resets is not None and (type(resets) not in (int, float) or not math.isfinite(resets)))
                or (minutes is not None and type(minutes) is not int)):
            raise ValueError("Invalid Codex usage window.")
        # A window that has reset since Codex last ran starts again at 0%.
        if resets is not None and resets <= now:
            expired.add(key)
            used = 0.0
        report.append({"name": window_name(minutes), "usedPercent": used,
                       "resetsAt": iso(resets) if resets is not None else None,
                       "resetsInHours": round(max(0, resets - now) / 3600, 1) if resets is not None else None})
    # Some sessions report a generic flag without naming the exhausted window.
    generic = reached not in ("primary", "secondary")
    if reached in expired or (generic and expired and not any(window["usedPercent"] >= 100 for window in report)):
        reached = None
    return {"source": str(source), "savedAt": iso(saved), "ageHours": round((now - saved) / 3600, 1),
            "plan": limits.get("plan_type"), "limitReached": reached, "limits": report or None}


def cursor_usage():
    executable = shutil.which("agent") or shutil.which("cursor-agent")
    if not executable:
        return {"error": "Cursor's CLI is not installed."}
    plan = None
    try:
        about = run([executable, "about"], 30).stdout
        match = re.search(r"^Subscription Tier\s+(.+)$", about, re.M)
        plan = match[1].strip() if match else None
    except subprocess.TimeoutExpired:
        pass
    return {"plan": plan, "limits": None,
            "note": "Cursor's CLI doesn't report usage. Treat its headroom as unknown; extra use may be billed on demand."}


def main():
    parser = argparse.ArgumentParser(description="Report each agent's remaining usage allowance as JSON.")
    parser.add_argument("--agents", default=",".join(AGENTS), help="Comma-separated agent keys to check (default: all).")
    keys = [key.strip() for key in parser.parse_args().agents.split(",") if key.strip()]
    now = time.time()
    checks = {"claude": claude_usage, "codex": lambda: codex_usage(now), "cursor": cursor_usage}
    report = {}
    for key in keys:
        try:
            report[key] = checks[key]() if key in checks else {"limits": None, "note": "Usage for this agent is not known."}
        except (OSError, ValueError, TypeError, OverflowError) as error:
            report[key] = {"limits": None, "error": f"Could not read {key} usage: {error}"}
    print(json.dumps({"checkedAt": iso(now), "agents": report}, indent=2))


if __name__ == "__main__":
    main()
