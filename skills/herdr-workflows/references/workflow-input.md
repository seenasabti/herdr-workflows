# Workflow input

The helper accepts a UTF-8 JSON object containing exactly `name` and `steps`. The mod assigns a new workflow ID from the request ID and never updates an existing workflow through this interface.

```json
{
  "name": "Add a project export",
  "steps": [
    {
      "id": "implement",
      "name": "Implement export",
      "agent": "codex",
      "prompt": "Inspect the project instructions and existing export/data-access code. Add the requested project export using existing conventions. Preserve authorization rules and run the relevant checks. Summarize changes, test results and remaining issues.",
      "upstream": [],
      "timeout": 30
    },
    {
      "id": "review",
      "name": "Review export",
      "agent": "codex",
      "prompt": "Review the export implementation and upstream summary against the requested behavior. Check authorization, empty datasets, pagination and error paths as relevant to this project. Run focused checks and report actionable findings.",
      "upstream": ["implement"],
      "upstreamContext": "summary_files",
      "timeout": 20
    }
  ]
}
```

`codex` is an example program key. Choose an installed agent appropriate to the user's request. No model call happens during creation; the selected agent runs only when the user starts the workflow.

| Field | Contract |
| --- | --- |
| `name` | Nonblank workflow name, at most 160 characters. |
| `steps` | 1–50 step objects. |
| `id` | Unique step ID: letters, digits, `_` or `-`, at most 64 characters. No `constructor`, `prototype` or `__proto__`. |
| `name` (step) | Nonblank, at most 120 characters. |
| `prompt` | Nonblank, at most 16,000 characters. |
| `agent` | Installed program key, nonblank, at most 80 characters. |
| `upstream` | Array of existing step IDs. No duplicate edges, self-links or cycles. Array order of steps sets priority among ready steps. |
| `model` | Optional model ID, at most 200 characters; empty uses CLI configuration. |
| `modelMode` | Optional `default`, `catalog` or `custom`; custom requires a model. |
| `speed`, `reasoningEffort` | Optional verified execution settings, at most 24 characters each; empty preserves defaults. Runner checks availability before launch. |
| `upstreamContext` | `summary_files` (default), `files` or `off`. Independent steps receive no upstream context. |
| `timeout` | Optional number from 1 to 180 minutes; default 30. Includes launch and waiting for input. |

The complete request is limited to 200,000 UTF-16 code units, including its JSON envelope. Unknown fields, top-level workflow IDs, runtime state, arbitrary CLI arguments and automatic execution options are rejected.

## Submission contract

Normal use goes through `scripts/create_workflow.py`. Other local agents may use the same protocol:

1. Generate a unique request ID of 1–48 lowercase letters, digits, `_` or `-`, starting with a letter or digit.
2. Atomically create `$HERDR_APP_HOME/data/herdr-workflows/requests/<id>.json` (default app home: `~/.config/herdr-app`). Envelope:

   ```json
   {"schemaVersion":1,"requestId":"unique-request-id","workflow":{"name":"...","steps":[]}}
   ```

   The empty steps above illustrate the envelope; accepted workflows need 1–50 steps. Treat each request file as immutable.
3. With Workflows visible, invoke `herdr-app do herdr-workflows.create:<id>:<delivery-id>`. `do` returning `ok` means delivery only.
4. Use a fresh delivery ID with the same ID syntax on each invocation. Read `<id>.<delivery-id>.reply.json` in the same directory. The durable `<id>.result.json` records acceptance; a fresh reply confirms this delivery. `status: created` includes `workflowId`, `name`, `stepCount` and `available`. `status: error` includes a stable code and message. Internal `_request` records the acknowledged input; exclude it from normal summaries.

Repeating a request is safe and does not duplicate a workflow. An ID cannot replace an existing or edited definition. Receipts retain the original acceptance after later edits or deletion; retry never resurrects a deleted workflow. Keep pending requests and results until their outcome is known. These files contain prompts and should remain local to the Herdr app home.
