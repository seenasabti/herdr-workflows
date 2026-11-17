#!/usr/bin/env python3
"""Submit one immutable workflow request and wait for the mod's acknowledgement."""
import argparse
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


def request_envelope(workflow, request_id):
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,47}", request_id) or request_id in {"constructor", "prototype", "__proto__"}:
        raise ValueError("Invalid request ID; use 1–48 lowercase letters, digits, underscores or hyphens.")
    if not isinstance(workflow, dict) or set(workflow) != {"name", "steps"}:
        raise ValueError("Workflow must contain exactly name and steps; the mod assigns its ID.")
    if not isinstance(workflow["name"], str) or not workflow["name"].strip() or len(workflow["name"]) > 160:
        raise ValueError("Provide a workflow name of 1–160 characters.")
    if not isinstance(workflow["steps"], list) or not 1 <= len(workflow["steps"]) <= 50:
        raise ValueError("Provide 1–50 steps.")
    envelope = {"schemaVersion": 1, "requestId": request_id, "workflow": workflow}
    if len((json.dumps(envelope, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode("utf-16-le")) // 2 > 200000:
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
    parser.add_argument("--dry-run", action="store_true", help="Print the request without writing files or contacting Herdr.")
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
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired, TimeoutError) as error:
        print(json.dumps({"status": "error", "requestId": args.request_id, "message": str(error)}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
