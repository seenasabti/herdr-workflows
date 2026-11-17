# Workflow input

The helper accepts a UTF-8 JSON object containing exactly `name` and `steps`. The mod assigns a new workflow ID from the request ID and never updates an existing workflow through this interface.

## Execution context and outputs

A step receives its own prompt, runtime task framing and the selected context from its direct `upstream` parents. It does not inherit the workflow creator's conversation, this skill, sibling sessions or all transitive ancestors. State the project, overall outcome and that step's requirements in every prompt. The runtime's framing explains the assigned step and available handoffs; do not require an executor to navigate Herdr or guess internal result paths.

Parent context is an excerpt, roughly 7,000 characters per parent and 24,000 total. These are bounds, not promised space for a full report; `upstreamContext` does not make an indirect ancestor's output available. For a join that needs separate audits, include each audit in `upstream`. If a step instead needs complete evidence in files, specify the producer's project-relative output paths and the consumer's explicit reads, with dependencies ensuring those files exist.

On new runs, the runtime captures the step's final reply outside the repository. Use that reply for analysis findings and concise handoffs without adding report files or editing project status. A handoff should foreground the conclusions, evidence references, checks and open questions needed downstream; it need not repeat the entire final deliverable. If full evidence cannot fit in bounded context, intentionally assign accessible shared-worktree files rather than assuming automatic context is complete. Creating such artifacts is an output choice, not a requirement of analysis workflows. Keep analysis, review and implementation scopes explicit.

## Concrete implementation example

This example assumes inspection found Taskboard's task-list component and the package commands shown. Adapt paths and checks to the actual project; carry the actual feature requirements into both implementation and review prompts.

```json
{
  "name": "Filter completed tasks in Taskboard",
  "steps": [
    {
      "id": "implement",
      "name": "Add the completed-task filter",
      "agent": "codex",
      "prompt": "Project: Taskboard, a React/TypeScript task-list app. Outcome: let users hide completed tasks without losing them. Read the project instructions and inspect src/tasks/TaskList.tsx and its existing tests. Implement a labelled Hide completed checkbox, initially unchecked. When checked, show only incomplete tasks; unchecking restores every task in its original order. Change the view only: preserve task data, persistence and existing task actions. Show No active tasks when the filter is checked and no tasks remain visible; preserve the existing empty state when unchecked. Keep other UI unchanged. Add focused tests for the default view, toggling, all-complete data and preservation of task data/order. Run npm run typecheck, npm test -- --run and npm run lint. In your final reply give changed files, checks/results and remaining limitations for review. Perform this implementation step only; Herdr handles the workflow.",
      "upstream": [],
      "timeout": 30
    },
    {
      "id": "review",
      "name": "Review the completed-task filter",
      "agent": "codex",
      "prompt": "Project: Taskboard, a React/TypeScript task-list app. Outcome: let users hide completed tasks without losing them. Review only; do not edit the implementation. Read project instructions, the direct-parent handoff and src/tasks/TaskList.tsx with its tests. Verify that a labelled Hide completed checkbox starts unchecked, checking it shows only incomplete tasks, and unchecking restores every task in original order. Task data, persistence and existing actions must remain intact. No active tasks should appear for an empty filtered view; the existing unfiltered empty state should remain. Check keyboard access and tests for toggling, all-complete data and data/order preservation. Run the relevant existing tests and, as needed, npm run typecheck and npm run lint. Return findings with severity, file:line, failing scenario and recommended correction, plus checks/results and remaining limits; state explicitly if no defects were found. Do not implement fixes or orchestrate other steps.",
      "upstream": ["implement"],
      "upstreamContext": "summary_files",
      "timeout": 20
    }
  ]
}
```

`codex` is an example program key. Choose an installed agent appropriate to the user's request. No model call happens during creation; the selected agent runs only when the user starts the workflow.

## Analysis-only example

A narrow analysis can be one step. Its deliverable can be the final reply; neither a code change nor a repository report file is needed.

```json
{
  "name": "Assess Taskboard's completed-task filter",
  "steps": [
    {
      "id": "assess",
      "name": "Assess filter usability",
      "agent": "codex",
      "prompt": "Project: Taskboard, a React/TypeScript task-list app. Outcome: assess whether users can discover and understand its completed-task filter. Analysis only: read project instructions, src/tasks/TaskList.tsx, its styles and tests; do not modify the repository. If an existing local preview and browser tools are available, inspect the labelled checkbox, keyboard focus, filtered/unfiltered empty states and narrow layout. Do not install tooling or change live data. Return a concise usability assessment with prioritized findings, route or file:line evidence, expected versus observed behavior, impact, scoped recommendations and verification criteria. Distinguish browser observations from source-based concerns and list checks that could not run. This is expert analysis, not measured user research. Deliver findings in your final reply; do not create a workflow or implement fixes.",
      "upstream": [],
      "timeout": 20
    }
  ]
}
```

## Definition fields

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
