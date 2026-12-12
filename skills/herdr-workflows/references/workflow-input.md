# Workflow input

The helper accepts a UTF-8 JSON object containing `name`, `steps` and an optional `brief`. The mod assigns a new workflow ID from the request ID and never updates an existing workflow through this interface.

## Execution context and outputs

A step receives the workflow brief, its own prompt, runtime task framing and the selected context from its direct `upstream` parents. It does not inherit the workflow creator's conversation, this skill, sibling sessions or all transitive ancestors. The brief gives every step the project, overall outcome and shared rules; each prompt states that step's requirements. The runtime's framing explains the assigned step and available handoffs; do not require an executor to navigate Herdr or guess internal result paths.

For example, two read-only walkthroughs named `setup` and `reviews` can each have `"upstream": []`. Give `decide` the parents `["setup", "reviews"]` so each walkthrough can send findings to the decision step. If a shared discovery step supplies necessary input, give both walkthroughs that same parent. Up to four ready nodes per run can work concurrently. List order gives priority when slots are full. Use dependencies for overlapping write scopes, shared mutable resources and requested sequencing.

The `agent` field selects the step's launcher. State the approved agents and provider restrictions in the `brief` so they also reach executors choosing native subagents or parent-linked Herdr Core helpers on the same machine. Tell executors to pass those restrictions along and work directly if they cannot verify compliance. Put stricter step-specific limits, including solo work, in that step's prompt. The step agent verifies helper results and publishes the combined handoff within its own permissions, budget and time limit.

For an authorized Git checkpoint after parallel edits, have each editor leave its changes unstaged. Give the checkpoint both parents, for example `"upstream": ["api", "ui"]` and `"upstreamRequests": {"api": "Which paths and checks belong to the API change?", "ui": "Which paths and checks belong to the UI change?"}`. Have it verify the branch, index and changes before committing only the intended work. Make the next branch switch wait for the checkpoint and any other users of that worktree.

The receiving step can specify `"upstreamRequests": {"tests": "Which tests failed, and where?", "build": null}` when both IDs appear in its `upstream` list. Tests receives the question and Build only gates scheduling. Other connections inherit `upstreamContext`. With the `summary_files` default, the producer uses the consumer’s task preview. Each note is capped at 4,000 characters and joins share a 24,000-character detail budget. For an explicit question, the producer should supply the evidence or identify what is missing. A missing, malformed or null answer gives the consumer the question and a reference to the full result. For a join that needs separate audits, include each audit in `upstream`.

For a [plan shared within a run](../SKILL.md#where-planning-decisions-belong), suppose `design` decides a file format and `implement` builds the exporter. A later `verify` step can use `"upstream": ["design", "implement"]` with `"upstreamRequests": {"design": "Which compatibility rules and edge cases must the exported file satisfy?", "implement": "Where are the exporter and its tests?"}`. This gives verification the original decisions even if the implementation omits one. A future run does not automatically inherit these handoffs.

Every agent CLI receives a concrete result-file path outside the repository. The executor must save its complete deliverable there using the runtime's attempt-specific envelope before finishing; the terminal and final chat reply are not the result transport. The runner validates both task completion and the result file before releasing dependencies. Writing this generated result does not authorize edits to project code or status files. Keep analysis, review and implementation scopes explicit.

Begin the saved result with the principal findings. In each recipient’s note, include the decisions, evidence references, checks or open questions that matter to its task. The runtime supplies the full result-file path for further reading. Additional requested artifacts can use explicit shared-worktree paths; do not invent internal result paths or require agents to inspect Herdr's UI or provider logs.

A missing result pauses new launches while agents already running can finish. Recapture retries collection without executing the task again. Do not design a join around silently reconstructing missing audits. Its required evidence should arrive from every direct producer, with any intentionally unverified checks clearly identified in that producer's handoff.

## Execution selection

Choose execution settings per step before submitting the definition, from the agents the user allowed (see SKILL.md, "Agents and models"). Honor the user's explicit model, agent, speed, effort and budget choices first. Otherwise pick the best fit for each step's job across all allowed agents, given their remaining usage (`scripts/agent_usage.py`; see SKILL.md, "Remaining usage"), balancing cost and quality: a capable everyday model for bounded work, a stronger reasoning model for difficult debugging, architecture, high-consequence reviews or synthesis across conflicting evidence, and a model with verified visual/computer-use strengths for browser-heavy inspection. Consult current installed model descriptions rather than hardcoding a model-name hierarchy. The same settings can suit several steps; variation is useful only when their demands differ.

Inspect `herdr-app ls` or the installed CLI to confirm agent availability. The Workflows panel's normalized capabilities are stored read-only under `herdr-workflows.agents.v1` in `$HERDR_APP_HOME/shared.json` (default `~/.config/herdr-app`). Read only that entry, for example:

```sh
python3 - <<'PY'
import json, os
from pathlib import Path
app = Path(os.environ.get("HERDR_APP_HOME", str(Path.home() / ".config/herdr-app")))
state = json.loads((app / "shared.json").read_text())
print(json.dumps(state.get("herdr-workflows.agents.v1", {}), indent=2))
PY
```

Use the intended machine's entry (`""` means local). Workflows rediscovers agents and models every 10 minutes while it is open, so new models appear there. If the entry is missing, or you need a model released in the last few minutes, refresh agent discovery with `herdr-app do herdr-workflows.refresh` in that machine's active Herdr space, then re-read its capabilities after discovery finishes. Command delivery alone does not confirm discovery finished. Discovery and capability reads do not start a workflow. For Codex, current suitability descriptions are also in `$CODEX_HOME/models_cache.json` (default `~/.codex/models_cache.json`); use descriptions only for IDs present in the verified runtime catalog. Do not dump unrelated configuration or shared state.

| Setting | Selection rule |
| --- | --- |
| `model` | Select an exact supported catalog ID suitable for the task, and set `modelMode: "catalog"`. Preserve a requested custom ID with `modelMode: "custom"` only when the installed CLI supports a model argument. A CLI without a supported model flag must use its configured model. |
| `speed` | Set an explicit supported tier. Standard (`"default"` for Codex) is the balanced choice for background or long-running steps. Fast (`"priority"`) suits short interactive iterations, tight turnaround or a user request for speed when the extra usage is justified. Use higher-usage tiers only when their latency benefit fits the task and budget. Speed changes processing latency; it does not replace reasoning effort. |
| `reasoningEffort` | Start with low for mechanical inventory/extraction, medium for bounded implementation or straightforward audits, and high for difficult diagnosis, security-sensitive review or substantive synthesis. Reserve extra-high or maximum effort for exceptional complexity. Use the nearest appropriate level actually supported by the chosen model. Optional subagents are available independently of reasoning effort. Choose an automatic-delegation tier only when its extra cost and behavior suit the task and the user’s preferences. |

Validate every combination against the installed adapter: the agent must be installed and accept explicit model selection; efforts must occur in the selected model's `reasoningLevels`. For the current Codex adapter, Standard is supported, Fast additionally requires `fastFeature` and the model's `priority` speed, and Ultrafast requires `ultrafastFeature` and the model's `ultrafast` speed. The Claude Code adapter (`executionKind: "claude"`) lists models from Claude Code's cached catalog, each with its own `reasoningLevels`, passed as `--effort <level>`; Default model or a custom ID can use the agent's `efforts` array from the CLI's `--effort` help. A model with fast mode also lists `default` (Standard) and `priority` (Fast) speeds, passed as a one-session `--settings` value for `fastMode`; leave `speed` empty for models without them. On Fable 5.2, Claude Code ignores the setting until `/fast` is run in the session, so prefer an Opus model when Fast matters. The Cursor adapter (`executionKind: "cursor"`) groups the variants of `agent --list-models` into models: `model` is the group ID, such as `claude-opus-5-5`, and `reasoningEffort` and `speed` (`default` or `priority`) choose the listed variant, such as `claude-opus-5-5-xhigh-fast`. Empty effort uses the variant Cursor names as that model's default. Validation rejects a combination Cursor doesn't list. A Cursor step also needs `statusHook: true` in Cursor's capabilities: without the hook, Cursor never reports being ready or done. If it is `false`, tell the user to run `npm run install:cursor-hook` in the herdr-workflows checkout on that machine, then refresh discovery; don't save Cursor steps for that machine until it is `true`. Use canonical tier IDs rather than display labels. A catalog entry alone does not prove the installed CLI can pass every option. When the adapter exposes only default speed or effort, leave that unsupported field empty and explain why. If a requested option is unavailable, report it rather than silently substituting another.

Before saving, check that every step contains its supported explicit choices, or has a justified default fallback. Keep selection rationale in the user-facing creation summary; the definition schema has no rationale field. Do not change global CLI defaults or run agents to test these selections. The runner validates settings again when the user starts the workflow.

## Concrete implementation example

This example assumes inspection found Taskboard's task-list component and the package commands shown. Adapt paths and checks to the actual project. The requirements both steps share live in the brief; each prompt adds its own scope, starting files and output. The examples below omit machine-specific execution choices to keep them portable; populate each step's model, speed and effort from the verified catalog before submitting.

```json
{
  "name": "Filter completed tasks in Taskboard",
  "brief": "Use only Codex for all work, including helpers. Work directly if you cannot verify that choice. Taskboard is a React/TypeScript task-list app. Add a labelled Hide completed checkbox, initially unchecked. Checking it shows incomplete tasks only. Unchecking it restores all tasks in their original order. Preserve task data, persistence and all task actions. If the filter hides every task, show No active tasks. Preserve the unfiltered empty state. Run npm run typecheck, npm test -- --run and npm run lint.",
  "steps": [
    {
      "id": "implement",
      "name": "Add the completed-task filter",
      "agent": "codex",
      "prompt": "TL;DR: Add a checkbox that hides completed tasks and test that toggling it preserves task order and data.\n\nImplement the filter in src/tasks/TaskList.tsx, starting from the task list's render and its existing empty state. Keep other UI unchanged. Add focused tests beside the existing TaskList tests for the default view, toggling, all-complete data and preservation of task data and order. Run the brief's checks. Save the changed files, check results and remaining limitations in your step result.",
      "upstream": [],
      "timeout": 30
    },
    {
      "id": "review",
      "name": "Review the completed-task filter",
      "agent": "codex",
      "prompt": "TL;DR: Review the completed-task filter for keyboard access, correct empty states and preservation of task data.\n\nReview only; do not edit the implementation. Check the change in src/tasks/TaskList.tsx and its tests against each requirement in the brief, plus keyboard access to the checkbox. Run the relevant existing tests and, as needed, the brief's other checks. Return findings with severity, file:line, failing scenario and recommended correction, plus checks run and remaining limits; state explicitly if no defects were found.",
      "upstream": [
        "implement"
      ],
      "upstreamRequests": {
        "implement": "Which tests cover keyboard access, the empty state and restoration of the original task order? Give test names and flag any unverified behavior."
      },
      "timeout": 20
    }
  ]
}
```

Both examples assume the user allowed only Codex. Adapt the brief and step agents to the user's choices. The selected agent runs only when the user starts the workflow.

## Analysis-only example

In this example, finding and operating the control calls for different evidence than understanding the filtered list. Each walkthrough supplies a short set of observations to the agent writing the assessment. Choose a split that suits the question and the evidence available.

```json
{
  "name": "Assess Taskboard's completed-task filter",
  "brief": "Use only Codex for all work, including helpers. Work directly if you cannot verify that choice. Assess the usability of the Hide completed checkbox in src/tasks/TaskList.tsx in Taskboard, a React/TypeScript task-list app. Do not edit files. Distinguish behavior observed in a running preview from conclusions drawn from source.",
  "steps": [
    {
      "id": "control",
      "name": "Inspect the filter control",
      "agent": "codex",
      "prompt": "TL;DR: Check whether users can find, understand and operate the completed-task filter.\n\nFocus on the checkbox label, placement, keyboard focus and activation. Start from the checkbox in src/tasks/TaskList.tsx, its styles and relevant tests. Use an existing local preview if available. Record what you could verify, the route or file location, and any gaps. Save a compact handoff and the evidence in your step result.",
      "upstream": [],
      "timeout": 15
    },
    {
      "id": "states",
      "name": "Inspect filtered list states",
      "agent": "codex",
      "prompt": "TL;DR: Check whether the filtered list and its empty states make it clear which tasks are visible.\n\nTrace the mixed, all-complete and empty lists when the filter changes. Start from the rendering branches in src/tasks/TaskList.tsx and their tests. For each state, identify what the user sees and how they can return to the full list. Save a compact handoff with file locations and gaps, followed by your evidence in the step result.",
      "upstream": [],
      "timeout": 15
    },
    {
      "id": "assess",
      "name": "Prioritize usability findings",
      "agent": "codex",
      "prompt": "TL;DR: Combine the control and list-state findings into a prioritized usability assessment.\n\nUse the direct-parent handoffs from control and states. Prioritize issues by their impact on finding the filter, operating it or understanding the list. For each issue, give the evidence location, proposed improvement and a way to verify it. Check each conclusion against the cited evidence and identify gaps. Save the assessment in your step result.",
      "upstream": [
        "control",
        "states"
      ],
      "upstreamRequests": {
        "control": "Which keyboard or labeling issues did you observe, and where?",
        "states": "Which filtered list states were ambiguous, and what evidence supports each finding?"
      },
      "upstreamContext": "summary_files",
      "timeout": 15
    }
  ]
}
```

## Definition fields

| Field | Contract |
| --- | --- |
| `name` | Nonblank workflow name, at most 160 characters. |
| `brief` | Optional background every step receives before its own prompt, at most 4,000 characters. Keep it under 2,500, where the dry run warns. Include the project and outcome, branch and base revision, build and test commands, shared rules and any spec everyone needs. |
| `steps` | 1–50 step objects. |
| `id` | Unique step ID: letters, digits, `_` or `-`, at most 64 characters. No `constructor`, `prototype` or `__proto__`. |
| `name` (step) | Nonblank, at most 120 characters. |
| `prompt` | Nonblank, at most 16,000 characters including the opening `TL;DR:` line and full instructions. |
| `agent` | Installed program key, nonblank, at most 80 characters. |
| `upstream` | Array of existing step IDs. No duplicate edges, self-links or cycles. Array order of steps sets priority among ready steps. |
| `model` | Optional model ID, at most 200 characters; empty uses CLI configuration. |
| `modelMode` | Optional `default`, `catalog` or `custom`; custom requires a model. |
| `speed`, `reasoningEffort` | Optional verified execution settings, at most 24 characters each; empty preserves defaults. Runner checks availability before launch. |
| `upstreamContext` | `summary_files` (default) requests a targeted handoff on connections without overrides. `files` requests observed paths and `off` skips incoming handoffs. |
| `upstreamRequests` | Optional object keyed by direct parent ID. A nonblank question of up to 500 characters requests evidence even when the default is `files` or `off`. A `null` value makes the connection wait-only. Omitted keys inherit `upstreamContext`. |
| `timeout` | Optional number from 1 to 360 minutes (6 hours), default 30. Includes launch and waiting for input. After it expires, the agent has up to two additional minutes to save a handoff for retry. |

The complete request is limited to 200,000 UTF-16 code units, including its JSON envelope. Unknown fields, top-level workflow IDs, runtime state, arbitrary CLI arguments and automatic execution options are rejected.

## Submission contract

Use `scripts/create_workflow.py`. Both `--dry-run` and submission check the definition, including step fields, dependencies and handoff requests, before writing files or contacting Herdr. The mod validates the submitted request again. The runner checks installed agents and model settings at launch.

Other local agents can follow the same protocol.

1. Generate a unique request ID of 1–48 lowercase letters, digits, `_` or `-`, starting with a letter or digit.
2. Atomically create `$HERDR_APP_HOME/data/herdr-workflows/requests/<id>.json` (default app home: `~/.config/herdr-app`). Envelope:

   ```json
   {"schemaVersion":1,"requestId":"unique-request-id","workflow":{"name":"...","brief":"...","steps":[]}}
   ```

   The empty steps above illustrate the envelope; accepted workflows need 1–50 steps. Treat each request file as immutable.
3. With Workflows visible, invoke `herdr-app do herdr-workflows.create:<id>:<delivery-id>`. `do` returning `ok` means delivery only.
4. Use a fresh delivery ID with the same ID syntax on each invocation. Read `<id>.<delivery-id>.reply.json` in the same directory. The durable `<id>.result.json` records acceptance; a fresh reply confirms this delivery. `status: created` includes `workflowId`, `name`, `stepCount` and `available`. `status: error` includes a stable code and message. Internal `_request` records the acknowledged input; exclude it from normal summaries.

Repeating a request is safe and does not duplicate a workflow. An ID cannot replace an existing or edited definition. Receipts retain the original acceptance after later edits. Deleting the workflow removes its request, receipt and replies; a retry then reports that the request was not found, so it never resurrects a deleted workflow. Keep pending requests and results until their outcome is known. These files contain prompts and should remain local to the Herdr app home.
