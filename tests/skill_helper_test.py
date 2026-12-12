import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("workflow_helper", Path(__file__).resolve().parents[1] / "skills/herdr-workflows/scripts/create_workflow.py")
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)


class SkillHelperTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.workflow = {"name": "Export", "steps": [{"id": "a", "name": "Build", "agent": "codex", "prompt": "Implement export.", "upstream": []}]}

    def receipt(self, envelope, delivery):
        return {"schemaVersion": 1, "requestId": envelope["requestId"], "deliveryId": delivery, "status": "created", "workflowId": "wf-" + envelope["requestId"], "name": "Export", "stepCount": 1, "available": True, "_request": envelope}

    def test_atomic_publication_is_idempotent_and_never_overwrites_other_input(self):
        envelope = helper.request_envelope(self.workflow, "one")
        path = self.home / "requests/one.json"
        helper.write_request(path, envelope)
        helper.write_request(path, envelope)
        changed = dict(envelope, workflow={**self.workflow, "name": "Different"})
        with self.assertRaisesRegex(ValueError, "different input"):
            helper.write_request(path, changed)
        self.assertEqual(json.loads(path.read_text()), envelope)
        self.assertEqual(list(path.parent.glob(".request-*")), [])

    def test_submission_uses_correlated_receipt_and_never_sends_prompt_or_run_commands(self):
        calls = []
        def app(arguments, home):
            calls.append(arguments)
            if arguments == ["status"]:
                return {"layout": "herdr-workflows"}
            if arguments[1].startswith("herdr-workflows.create:"):
                _, request_id, delivery = arguments[1].split(":")
                root = home / "data/herdr-workflows/requests"
                envelope = json.loads((root / f"{request_id}.json").read_text())
                (root / f"{request_id}.{delivery}.reply.json").write_text(json.dumps(self.receipt(envelope, delivery)))
            return {"ok": True}
        with patch.object(helper, "app_call", side_effect=app):
            result = helper.submit(self.workflow, "one", self.home)
            retry = helper.submit(self.workflow, "one", self.home)
        self.assertEqual(result["workflowId"], retry["workflowId"])
        self.assertNotEqual(result["deliveryId"], retry["deliveryId"])
        self.assertNotIn("_request", result)
        self.assertFalse(any("Implement export" in str(call) or "run-saved" in str(call) for call in calls))

    def test_other_layout_is_left_alone_and_request_is_retained(self):
        with patch.object(helper, "app_call", return_value={"layout": "main"}) as call:
            with self.assertRaisesRegex(RuntimeError, "same request ID"):
                helper.submit(self.workflow, "one", self.home)
        self.assertEqual(call.call_count, 1)
        self.assertTrue((self.home / "data/herdr-workflows/requests/one.json").exists())

    def test_wrong_delivery_or_request_cannot_be_mistaken_for_success(self):
        envelope = helper.request_envelope(self.workflow, "one")
        path = self.home / "receipt.json"
        receipt = self.receipt(envelope, "old")
        path.write_text(json.dumps(receipt))
        with self.assertRaises(ValueError):
            helper.read_receipt(path, envelope, "new")
        receipt["deliveryId"] = "new"
        receipt["_request"]["workflow"]["name"] = "Changed"
        path.write_text(json.dumps(receipt))
        expected = helper.request_envelope({**self.workflow, "name": "Export"}, "one")
        with self.assertRaises(ValueError):
            helper.read_receipt(path, expected, "new")

    def test_validation_errors_and_deleted_workflows_are_reported_truthfully(self):
        envelope = helper.request_envelope(self.workflow, "one")
        path = self.home / "receipt.json"
        path.write_text(json.dumps({"schemaVersion": 1, "requestId": "one", "deliveryId": "fresh", "status": "error", "error": {"code": "INVALID_WORKFLOW", "message": "Cycle"}}))
        with self.assertRaisesRegex(ValueError, "INVALID_WORKFLOW: Cycle"):
            helper.read_receipt(path, envelope, "fresh")
        receipt = self.receipt(envelope, "fresh"); receipt["available"] = False
        path.write_text(json.dumps(receipt))
        self.assertFalse(helper.read_receipt(path, envelope, "fresh")["available"])

    def test_unsafe_ids_and_oversized_input_are_rejected_before_writing(self):
        for request_id in ["../escape", "x:y", "", "A", "a" * 49]:
            with self.assertRaises(ValueError):
                helper.request_envelope(self.workflow, request_id)
        with self.assertRaises(ValueError):
            helper.request_envelope({**self.workflow, "run": True}, "one")
        oversized = [{**self.workflow["steps"][0], "id": f"s{i}", "prompt": "😀" * 8000} for i in range(13)]
        with self.assertRaisesRegex(ValueError, "Request exceeds"):
            helper.request_envelope({**self.workflow, "steps": oversized}, "one")

    def test_a_brief_is_accepted_and_bounded(self):
        envelope = helper.request_envelope({**self.workflow, "brief": "Branch release/2."}, "one")
        self.assertEqual(envelope["workflow"]["brief"], "Branch release/2.")
        for brief in ["a" * 4001, ["facts"]]:
            with self.assertRaises(ValueError):
                helper.request_envelope({**self.workflow, "brief": brief}, "one")

    def test_invalid_steps_fail_before_publication_or_contacting_herdr(self):
        step = self.workflow["steps"][0]
        with patch.object(helper, "app_call") as app:
            for change in [
                {"id": "__proto__"}, {"id": "a b"}, {"id": "a" * 65}, {"name": " "}, {"agent": " codex"},
                {"prompt": ""}, {"prompt": "😀" * 8001}, {"timeout": True}, {"timeout": 361}, {"model": None},
                {"modelMode": "custom", "model": " "}, {"modelMode": "guess"}, {"upstreamContext": "all"},
                {"upstream": "a"}, {"upstream": [{}]}, {"upstream": ["a"]}, {"upstreamRequests": []},
                {"upstream": ["b", "b"]}, {"upstream": ["missing"]}, {"argv": ["--run"]},
                *({"upstream": ["b"], "upstreamRequests": {"b": value}} for value in ["  ", False, "😀" * 251]),
            ]:
                workflow = {"name": "Test", "steps": [{**step, **change}, {**step, "id": "b"}]}
                with self.subTest(change=list(change)), self.assertRaises(ValueError):
                    helper.submit(workflow, "one", self.home)
            app.assert_not_called()
        self.assertFalse((self.home / "data").exists())

    def test_valid_join_can_precede_its_parents_and_mix_questions_and_waits(self):
        step = self.workflow["steps"][0]
        join = {**step, "id": "join", "upstream": ["a", "b"], "timeout": 1.5,
                "upstreamContext": "off", "upstreamRequests": {"a": "😀" * 250, "b": None}}
        workflow = {"name": "Test", "brief": "😀" * 2000, "steps": [join, step, {**step, "id": "b"}]}
        self.assertEqual(helper.request_envelope(workflow, "one")["workflow"], workflow)
        with self.assertRaisesRegex(ValueError, "brief"):
            helper.request_envelope({**workflow, "brief": workflow["brief"] + "!"}, "one")

    def test_advice_flags_long_prompts_repeated_background_and_whole_document_reads(self):
        shared = "Project: Meadow. " + "Shared background every step repeats. " * 8
        steps = [{"id": f"s{i}", "prompt": f"TL;DR: Step {i}.\n\n{shared}\n\nDo part {i}."} for i in range(3)]
        steps[0]["prompt"] += " Read docs/plan.md first, especially section 4."
        steps[2]["prompt"] += " Read `docs/plan.md` in full."
        steps[1]["prompt"] += "x" * 6000
        notes = helper.advice({"name": "W", "brief": "b" * 2600, "steps": steps})
        self.assertEqual(len(notes), 4)
        self.assertIn("The brief is 2,600 characters", notes[0])
        self.assertIn("Prompts over 6,000 characters: s1 (6,", notes[1])
        self.assertIn("Steps s0, s2 are told to read docs/plan.md", notes[2])
        self.assertIn(f"About {len(shared.strip()):,} characters of text repeat in three or more prompts (s0, s1, s2)", notes[3])
        self.assertEqual(helper.advice(self.workflow), [])
        self.assertEqual(helper.advice({"name": "W", "steps": [{"prompt": "Read docs/plan.md §4 and §7 only."}]}), [])

    def test_json_boolean_cannot_impersonate_an_existing_numeric_setting(self):
        envelope = helper.request_envelope(self.workflow, "one")
        envelope["workflow"]["steps"][0]["timeout"] = 1
        path = self.home / "requests/one.json"
        helper.write_request(path, envelope)
        changed = json.loads(json.dumps(envelope)); changed["workflow"]["steps"][0]["timeout"] = True
        with self.assertRaisesRegex(ValueError, "different input"):
            helper.write_request(path, changed)
        numeric = json.loads(json.dumps(envelope)); numeric["workflow"]["steps"][0]["timeout"] = 1.0
        helper.write_request(path, numeric)

    def test_timeout_keeps_the_same_identity_for_explicit_retry(self):
        with patch.object(helper, "app_call", return_value={"layout": "herdr-workflows"}), patch.object(helper.time, "monotonic", side_effect=[0, 10]):
            with self.assertRaisesRegex(TimeoutError, "same --request-id"):
                helper.submit(self.workflow, "one", self.home, timeout=1)
        self.assertTrue((self.home / "data/herdr-workflows/requests/one.json").exists())


if __name__ == "__main__":
    unittest.main()
