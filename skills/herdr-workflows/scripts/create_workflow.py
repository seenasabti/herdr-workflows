#!/usr/bin/env python3
"""Submit one immutable workflow request and wait for the mod's acknowledgement."""
import argparse
from graphlib import CycleError, TopologicalSorter
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import uuid


def same_json(left, right):
    """JSON numbers compare numerically; booleans remain a separate type."""
    if isinstance(left, bool) or isinstance(right, bool):
        return type(left) is type(right) and left == right
    if isinstance(left, dict) and isinstance(right, dict):
        return left.keys() == right.keys() and all(same_json(left[key], right[key]) for key in left)
    if isinstance(left, list) and isinstance(right, list):
        return len(left) == len(right) and all(same_json(a, b) for a, b in zip(left, right))
    return left == right


BRIEF_LIMIT = 4000
RESERVED_IDS = {"constructor", "prototype", "__proto__"}
STEP_TEXT_LIMITS = {"name": 120, "prompt": 16000, "agent": 80, "model": 200, "speed": 24, "reasoningEffort": 24}
STEP_FIELDS = set(STEP_TEXT_LIMITS) | {"id", "modelMode", "upstream", "upstreamContext", "upstreamRequests", "timeout"}
BRIEF_ADVICE = 2500
PROMPT_ADVICE = 6000
WHOLE_DOCUMENT = re.compile(r"\bread\s+[`'\"]?([\w./-]+\.(?:md|mdx|markdown|txt))[`'\"]?\s*(?:first|in full|completely|end to end|fully)", re.I)


def advice(workflow):
    """Ways to keep each step's starting context small. Advice never blocks a request."""
    if not isinstance(workflow, dict) or not isinstance(workflow.get("steps"), list):
        return []
    notes = []
    brief = workflow.get("brief")
    if isinstance(brief, str) and len(brief) > BRIEF_ADVICE:
        notes.append(f"The brief is {len(brief):,} characters and every step receives it. Keep it to facts every step needs, under {BRIEF_ADVICE:,} characters.")
    prompts = [(str(step.get("id")), step["prompt"]) for step in workflow["steps"] if isinstance(step, dict) and isinstance(step.get("prompt"), str)]
    long = [f"{step_id} ({len(prompt):,})" for step_id, prompt in prompts if len(prompt) > PROMPT_ADVICE]
    if long:
        notes.append(f"Prompts over {PROMPT_ADVICE:,} characters: {', '.join(long)}. Move background every step needs to the brief, and give each step its own decisions and starting files rather than the whole plan.")
    documents = {}
    for step_id, prompt in prompts:
        for document in {match.group(1) for match in WHOLE_DOCUMENT.finditer(prompt)}:
            documents.setdefault(document, []).append(step_id)
    for document, ids in documents.items():
        notes.append(f"{'Step' if len(ids) == 1 else 'Steps'} {', '.join(ids)} {'is' if len(ids) == 1 else 'are'} told to read {document} first or in full. Name the sections each step needs instead.")
    # Long lines that several prompts share are background to state once.
    seen = {}
    for step_id, prompt in prompts:
        for line in {line.strip() for line in prompt.splitlines() if len(line.strip()) >= 120}:
            seen.setdefault(line, set()).add(step_id)
    repeated = [line for line, ids in seen.items() if len(ids) >= 3]
    if repeated:
        ids = sorted(set().union(*(seen[line] for line in repeated)), key=[step_id for step_id, _ in prompts].index)
        notes.append(f"About {sum(map(len, repeated)):,} characters of text repeat in three or more prompts ({', '.join(ids)}). State it once in the brief.")
    return notes


def text_length(text):
    """Match JavaScript string lengths, including characters outside the BMP."""
    return len(text.encode("utf-16-le")) // 2


def validate_steps(steps):
    """Mirror the mod's creation checks offline. Installed capabilities are checked at run time."""
    graph = {}
    for index, step in enumerate(steps, 1):
        if not isinstance(step, dict) or step.keys() - STEP_FIELDS:
            raise ValueError(f"Step {index} must be an object with only supported step fields.")
        key = step.get("id")
        if not isinstance(key, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", key) or key in RESERVED_IDS:
            raise ValueError(f"Step {index} has an invalid ID.")
        if key in graph:
            raise ValueError(f"Duplicate step ID: {key}.")
        for field, limit in STEP_TEXT_LIMITS.items():
            value = step.get(field, "")
            if not isinstance(value, str) or text_length(value) > limit:
                raise ValueError(f"Step {key}: {field} must be text of at most {limit} characters.")
            if field in ("name", "prompt", "agent") and not value.strip():
                raise ValueError(f"Step {key}: {field} is required.")
        if step["agent"] != step["agent"].strip():
            raise ValueError(f"Step {key}: remove whitespace around the agent key.")
        mode = step.get("modelMode", "default")
        if mode not in ("default", "catalog", "custom") or (mode == "custom" and not step.get("model", "").strip()):
            raise ValueError(f"Step {key}: use default, catalog or custom modelMode and provide a model for custom.")
        timeout = step.get("timeout", 30)
        if type(timeout) not in (int, float) or not 1 <= timeout <= 360:
            raise ValueError(f"Step {key}: timeout must be 1–360 minutes.")
        if step.get("upstreamContext", "summary_files") not in ("summary_files", "files", "off"):
            raise ValueError(f"Step {key}: invalid upstreamContext.")
        parents = step.get("upstream")
        if not isinstance(parents, list) or not all(isinstance(parent, str) for parent in parents):
            raise ValueError(f"Step {key}: upstream must be an array of step IDs.")
        if len(set(parents)) != len(parents):
            raise ValueError(f"Step {key}: duplicate prerequisite.")
        graph[key] = parents
        requests = step.get("upstreamRequests", {})
        if not isinstance(requests, dict):
            raise ValueError(f"Step {key}: upstreamRequests must be an object.")
        for parent, question in requests.items():
            if parent not in parents:
                raise ValueError(f"Step {key}: handoff request for {parent} must refer to a direct prerequisite.")
            if question is not None and (not isinstance(question, str) or not question.strip() or text_length(question) > 500):
                raise ValueError(f"Step {key}: request for {parent} must be 1–500 characters or null to wait only.")

    # A prerequisite can appear later in the array. TopologicalSorter would add missing ones implicitly.
    for key, parents in graph.items():
        for parent in parents:
            if parent not in graph:
                raise ValueError(f"Step {key}: missing prerequisite {parent}.")
    try:
        TopologicalSorter(graph).prepare()
    except CycleError as error:
        raise ValueError("Dependency cycle: " + " -> ".join(error.args[1])) from error


def request_envelope(workflow, request_id):
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,47}", request_id) or request_id in RESERVED_IDS:
        raise ValueError("Invalid request ID; use 1–48 lowercase letters, digits, underscores or hyphens.")
    if not isinstance(workflow, dict) or not {"name", "steps"} <= set(workflow) <= {"name", "brief", "steps"}:
        raise ValueError("Workflow must contain name and steps, and may contain brief; the mod assigns its ID.")
    if "brief" in workflow and (not isinstance(workflow["brief"], str) or text_length(workflow["brief"]) > BRIEF_LIMIT):
        raise ValueError(f"The brief must be text of at most {BRIEF_LIMIT} characters.")
    if not isinstance(workflow["name"], str) or not workflow["name"].strip() or text_length(workflow["name"]) > 160:
        raise ValueError("Provide a workflow name of 1–160 characters.")
    if not isinstance(workflow["steps"], list) or not 1 <= len(workflow["steps"]) <= 50:
        raise ValueError("Provide 1–50 steps.")
    validate_steps(workflow["steps"])
    envelope = {"schemaVersion": 1, "requestId": request_id, "workflow": workflow}
    if text_length(json.dumps(envelope, ensure_ascii=False, sort_keys=True, indent=2) + "\n") > 200000:
        raise ValueError("Request exceeds 200000 characters.")
    return envelope


def write_request(path, envelope):
    """Publish atomically and exclusively, including simultaneous retries."""
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    data = json.dumps(envelope, ensure_ascii=False, sort_keys=True, indent=2) + "\n"
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, prefix=".request-", delete=False) as stream:
        temp = Path(stream.name)
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
    try:
        try:
            os.link(temp, path)
        except FileExistsError:
            if path.is_symlink() or not same_json(json.loads(path.read_text(encoding="utf-8")), envelope):
                raise ValueError("Request ID already has different input. Reuse its original input or choose a new ID.")
    finally:
        temp.unlink(missing_ok=True)


def app_call(arguments, app_home):
    env = dict(os.environ, HERDR_APP_HOME=str(app_home))
    result = subprocess.run(["herdr-app", *arguments], capture_output=True, text=True, timeout=8, env=env)
    if result.returncode:
        raise RuntimeError((result.stderr or result.stdout).strip() or "Herdr command failed.")
    value = json.loads(result.stdout)
    if not isinstance(value, dict) or "error" in value:
        raise RuntimeError("Herdr did not accept the command: " + str(value))
    return value


def read_receipt(path, envelope, delivery_id):
    if not path.exists():
        return None
    if path.is_symlink() or path.stat().st_size > 2000000:
        raise ValueError("Creation receipt is not a normal bounded file.")
    receipt = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(receipt, dict) or receipt.get("schemaVersion") != 1 or receipt.get("requestId") != envelope["requestId"] or receipt.get("deliveryId") != delivery_id:
        raise ValueError("Creation receipt has an invalid version or request ID.")
    if receipt.get("status") == "error":
        error = receipt.get("error", {})
        if not isinstance(error, dict):
            raise ValueError("Creation error receipt is malformed.")
        raise ValueError(f"{error.get('code', 'CREATE_FAILED')}: {error.get('message', 'Workflow creation failed.')}")
    if receipt.get("status") != "created" or not same_json(receipt.get("_request"), envelope) or receipt.get("workflowId") != "wf-" + envelope["requestId"]:
        raise ValueError("Creation receipt does not acknowledge this exact request. Inspect it before retrying.")
    if not isinstance(receipt.get("name"), str) or type(receipt.get("stepCount")) is not int or not 1 <= receipt["stepCount"] <= 50 or type(receipt.get("available")) is not bool:
        raise ValueError("Creation receipt is missing its workflow summary.")
    return {key: value for key, value in receipt.items() if not key.startswith("_")}


def submit(workflow, request_id, app_home, timeout=20):
    envelope = request_envelope(workflow, request_id)
    root = app_home / "data" / "herdr-workflows" / "requests"
    delivery_id = uuid.uuid4().hex
    request_path, result_path = root / f"{request_id}.json", root / f"{request_id}.{delivery_id}.reply.json"
    write_request(request_path, envelope)
    status = app_call(["status"], app_home)
    if status.get("layout") != "herdr-workflows":
        raise RuntimeError("Open the herdr-workflows layout, then retry with the same request ID.")
    app_call(["do", "layout.select", json.dumps({"stack": "panel-body", "child": "herdr-workflows"})], app_home)
    app_call(["do", "layout.show", json.dumps({"id": "panel"})], app_home)
    app_call(["do", "herdr-workflows.create:" + request_id + ":" + delivery_id], app_home)
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        receipt = read_receipt(result_path, envelope, delivery_id)
        if receipt is not None:
            return receipt
        time.sleep(0.1)
    raise TimeoutError(f"No receipt yet. Keep request {request_id} and retry with the same --request-id; do not create a duplicate. Request: {request_path}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--file", type=Path, help="Workflow JSON; defaults to stdin.")
    parser.add_argument("--request-id", default=uuid.uuid4().hex, help="Reuse this ID after a timeout.")
    parser.add_argument("--app-home", type=Path, default=Path(os.environ.get("HERDR_APP_HOME", str(Path.home() / ".config/herdr-app"))))
    parser.add_argument("--timeout", type=float, default=20, help="Receipt wait in seconds, 1–60.")
    parser.add_argument("--dry-run", action="store_true", help="Validate the steps, dependencies and handoffs, then print the request and advice without writing files or contacting Herdr.")
    args = parser.parse_args()
    try:
        if not 1 <= args.timeout <= 60:
            raise ValueError("Timeout must be 1–60 seconds.")
        text = args.file.read_text(encoding="utf-8") if args.file else sys.stdin.read(1000001)
        if len(text) > 1000000:
            raise ValueError("Input JSON is too large.")
        workflow = json.loads(text)
        if args.dry_run:
            result = request_envelope(workflow, args.request_id)
        else:
            result = submit(workflow, args.request_id, args.app_home.expanduser().resolve(), args.timeout)
        notes = advice(workflow)
        print(json.dumps({**result, "advice": notes} if notes else result, ensure_ascii=False, indent=2))
        return 0
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired, TimeoutError) as error:
        print(json.dumps({"status": "error", "requestId": args.request_id, "message": str(error)}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
