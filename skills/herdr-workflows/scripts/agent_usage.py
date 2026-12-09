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
        text = json.loads(done.stdout).get("result", "")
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


def latest_rate_limits(files):
    """The newest recorded rate limits, from the most recent sessions that have any."""
    for path in files[:SESSIONS_SEARCHED]:
        for line in reversed(path.read_text(errors="replace").splitlines()):
            if '"rate_limits"' not in line:
                continue
            try:
                event = json.loads(line)
            except ValueError:
                continue
            limits = find_rate_limits(event)
            if limits:
                try:
                    saved = datetime.fromisoformat(event["timestamp"].replace("Z", "+00:00")).timestamp()
                except (KeyError, AttributeError, ValueError):
                    saved = path.stat().st_mtime
                return limits, path, saved
    return None, None, None


def codex_usage(now):
    sessions = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex") / "sessions"
    files = sorted(sessions.glob("*/*/*/*.jsonl"), key=lambda path: path.stat().st_mtime, reverse=True) if sessions.is_dir() else []
    if not files:
        return {"limits": None, "note": "No Codex session yet, so no usage is known."}
    # A session that has just started may not have recorded figures yet.
    limits, source, saved = latest_rate_limits(files)
    if not limits:
        return {"limits": None, "note": "No recent Codex session recorded usage figures."}
    report = []
    for key in ("primary", "secondary"):
        window = limits.get(key)
        if not isinstance(window, dict) or window.get("used_percent") is None:
            continue
        resets = window.get("resets_at")
        # A window that has reset since Codex last ran starts again at 0%.
        used = 0.0 if resets and resets <= now else float(window["used_percent"])
        report.append({"name": window_name(window.get("window_minutes")), "usedPercent": used,
                       "resetsAt": iso(resets) if resets else None,
                       "resetsInHours": round(max(0, resets - now) / 3600, 1) if resets else None})
    return {"source": str(source), "savedAt": iso(saved), "ageHours": round((now - saved) / 3600, 1),
            "plan": limits.get("plan_type"), "limitReached": limits.get("rate_limit_reached_type"), "limits": report}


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
    report = {key: checks[key]() if key in checks else {"limits": None, "note": "Usage for this agent is not known."} for key in keys}
    print(json.dumps({"checkedAt": iso(now), "agents": report}, indent=2))


if __name__ == "__main__":
    main()
