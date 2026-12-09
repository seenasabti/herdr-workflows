import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from datetime import datetime, timezone

HELPER = Path(__file__).resolve().parents[1] / "skills/herdr-workflows/scripts/agent_usage.py"
USAGE = ("You are currently using your subscription to power your Claude Code usage\n\n"
         "Current session: 14% used · resets Dec 8 at 8pm (America/New_York)\n"
         "Current week (all models): 83% used · resets Dec 10 at 11am (America/New_York)\n\n"
         "What's contributing to your usage?\nApproximate · sessions on this machine only\n")


class AgentUsageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.codex = self.root / "codex"
        self.env = {"PATH": f"{self.bin}:/usr/bin:/bin", "HOME": str(self.root), "CODEX_HOME": str(self.codex)}

    def tool(self, name, body):
        path = self.bin / name
        path.write_text(f"#!/bin/sh\necho \"$@\" > \"{self.root}/{name}.args\"\n{body}\n")
        path.chmod(0o755)

    def session(self, name, *events, age=0):
        folder = self.codex / "sessions/2026/12/08"
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / name
        path.write_text("".join(json.dumps(event) + "\n" for event in events))
        os.utime(path, (time.time() - age, time.time() - age))

    def report(self, agents="claude,codex,cursor"):
        done = subprocess.run([sys.executable, str(HELPER), "--agents", agents], capture_output=True, text=True, env=self.env, check=True)
        return json.loads(done.stdout)["agents"]

    def test_claude_limits_come_from_its_local_usage_command(self):
        self.tool("claude", "cat <<'EOF'\n" + json.dumps({"type": "result", "num_turns": 0, "result": USAGE}) + "\nEOF")
        claude = self.report("claude")["claude"]
        self.assertEqual((self.root / "claude.args").read_text().split(), ["-p", "/usage", "--output-format", "json"])
        self.assertEqual(claude["limits"], [
            {"name": "Current session", "usedPercent": 14.0, "resets": "Dec 8 at 8pm (America/New_York)"},
            {"name": "Current week (all models)", "usedPercent": 83.0, "resets": "Dec 10 at 11am (America/New_York)"},
        ])
        self.assertIn("subscription", claude["billing"])

    def test_codex_limits_come_from_its_latest_recorded_figures_and_a_past_reset_counts_as_zero(self):
        now = int(time.time())
        limits = lambda used, resets: {"type": "event_msg", "payload": {"type": "token_count", "rate_limits": {
            "primary": {"used_percent": used, "window_minutes": 300, "resets_at": resets},
            "secondary": {"used_percent": 40.0, "window_minutes": 10080, "resets_at": now + 7200},
            "plan_type": "pro", "rate_limit_reached_type": None}}}
        stamped = lambda event, hours: {"timestamp": datetime.fromtimestamp(now - hours * 3600, timezone.utc).isoformat().replace("+00:00", "Z"), **event}
        self.session("older.jsonl", limits(99.0, now + 60), age=7200)
        self.session("newer.jsonl", limits(10.0, now + 60), stamped(limits(55.0, now - 60), 2), {"type": "event_msg", "payload": {}}, age=600)
        # A session that has just started has no figures yet, so the previous one's are used.
        self.session("started.jsonl", {"type": "session_meta", "payload": {}})
        codex = self.report("codex")["codex"]
        self.assertTrue(codex["source"].endswith("newer.jsonl"))
        self.assertAlmostEqual(codex["ageHours"], 2.0, delta=0.1)
        self.assertEqual(codex["plan"], "pro")
        self.assertEqual([(l["name"], l["usedPercent"]) for l in codex["limits"]], [("5-hour", 0.0), ("7-day", 40.0)])
        self.assertAlmostEqual(codex["limits"][1]["resetsInHours"], 2.0, delta=0.1)

    def test_cursor_reports_its_plan_and_unknown_usage(self):
        self.tool("agent", "printf 'About Cursor CLI\\n\\nSubscription Tier   Team\\n'")
        cursor = self.report("cursor")["cursor"]
        self.assertEqual((cursor["plan"], cursor["limits"]), ("Team", None))
        self.assertIn("doesn't report usage", cursor["note"])

    def test_missing_agents_and_data_are_reported_not_guessed(self):
        report = self.report()
        self.assertIn("not installed", report["claude"]["error"])
        self.assertIsNone(report["codex"]["limits"])
        self.assertIn("No Codex session", report["codex"]["note"])
        self.assertIn("not installed", report["cursor"]["error"])


if __name__ == "__main__":
    unittest.main()
