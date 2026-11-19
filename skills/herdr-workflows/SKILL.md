---
name: herdr-workflows
description: Design and save an editable workflow in Herdr Desktop when the user asks for a Herdr workflow or invokes $herdr-workflows with a task. Project actions in that request describe steps for a future run. Ordinary project requests alone do not trigger this skill.
---

# Create a Herdr workflow

When a user says “use $herdr-workflows to …”, the default deliverable is a workflow saved in Herdr’s Library. Read the project as needed to design the steps. Put the requested actions, their sequence, and the definition of done into the step prompts, even when the user addresses you directly across several sentences.

For example, “Use $herdr-workflows to upgrade everything. Commit and push often. Afterward, list the missing features and implement them” calls for upgrade, planning, and implementation steps with Git checkpoints. Complete the authoring task when Herdr confirms the save. Keep dependency installs, project edits, service startup, commits, and pushes for the executors.

An explicit instruction such as “then run the saved workflow now” authorizes a Herdr run. A separate instruction such as “fix the typo in this checkout now, then create a workflow for the upgrade” assigns only that fix to the current session. Broad discretion such as “do what you need” applies within the requested workflow scope.

Read [references/workflow-input.md](references/workflow-input.md) for execution context, the definition schema, submission contract and examples. Inspect the target project's instructions and relevant code enough to write useful prompts. Preserve the user's outcome, task type and chosen agents/models. Include implementation steps when the requested outcome calls for them. Ask only about missing information that materially changes the workflow.

Each step runs in a fresh agent session, without the creator's conversation. Start each prompt with a standalone `TL;DR:` line. In one sentence of up to 180 characters, say what this step will do and what it will produce or verify. Herdr shows that line on node hover and in the Activity step preview. Put the full instructions in the next paragraph. Every prompt must identify the project and overall outcome, assign that step's exact scope, and supply the requirements, boundaries, expected output and concrete checks it needs. Name relevant files when known. References to "the request" or "the earlier plan" are insufficient unless that input is explicitly supplied or assigned as an accessible artifact. Describe the project task, not an invocation of this creation skill or instructions to create, run or schedule the other steps; Herdr handles orchestration.

Build the graph around the inputs each step needs. Independent audits can start together. If they share a prerequisite, make both its children. Connect synthesis to every producer whose evidence it needs. Herdr can run up to four ready steps per run, with saved order breaking ties. Each step shares the selected worktree and receives automatic context only from direct parents.

Give concurrent edits disjoint file ownership. Add a dependency when steps may change the same files, read another step's unfinished work, or contend for the same test environment. Preserve any user-requested sequence. Keep steps small enough for their timeout and let the user choose the worktree when running.

## Sizing steps and handoffs

Favor several smaller steps so each fresh agent can focus on one outcome. Choose the count to fit the work. Look for places where the next piece of work needs different files or evidence, or can start from a concrete result. For example, a reproducible failure gives the agent fixing a bug a precise starting point. Keep a change and its focused check together when they use the same context.

Before saving, skim the step TL;DRs. If one step still carries most of the work, look for a useful handoff inside it. Name the output and its acceptance check, then give the next agent the decisions, evidence locations and open questions it needs.

Leave optional delegation to the agent executing each step. If a task calls for independent checks, describe the questions or evidence needed and let that agent decide whether to use subagents. Herdr supplies this permission and the parent’s reporting instructions at launch. Preserve an explicit solo-work requirement in the affected step prompts. Keep required deliverables and dependencies in the saved graph even when an executor can delegate parts of its own task.

Plan handoffs separately from full deliverables. Automatic parent excerpts are bounded, so require a compact transfer summary first with decisions, evidence locations, checks and unresolved matters the next step needs. On new runs the runtime supplies a durable result-file contract outside the project for every agent CLI; each executor must save its complete deliverable there before finishing. Parent context supplies the full result-file path when a consumer needs omitted details. Do not hardcode internal result paths or rely on terminal output. Require project-relative report/evidence files only for additional requested artifacts, and tell each reader exactly which files to open. Runtime-supplied task and handoff framing governs the delivered context and paths; executors should not need knowledge of Herdr's UI, Activity panel or local app home.

Use stable short step IDs, an acyclic `upstream` graph and only the agent program keys the user can run. Select an appropriate model, speed and reasoning effort for every step using the target machine's installed capability catalog and the [execution selection guidance](references/workflow-input.md#execution-selection). Preserve explicit user choices and budget constraints. Write supported selections into each step's `model`, `modelMode`, `speed` and `reasoningEffort` fields; do not merely mention them in its prompt. Choose by the step's actual demands rather than leaving all steps on CLI defaults or assigning the most expensive settings uniformly. Leave a setting empty only when the user requested its configured default or the runtime cannot verify or pass an explicit choice; explain that fallback. Never invent model IDs, speed tiers, reasoning levels or CLI flags, or modify global CLI configuration.

Write a JSON definition containing `name` and `steps` to a temporary file. Submit it with this skill's helper, resolving the helper relative to this `SKILL.md`:

```sh
python3 <skill-directory>/scripts/create_workflow.py --file /tmp/my-workflow.json
```

The helper opens the Workflows panel in an already selected `herdr-workflows` layout, submits a unique request and waits for the mod's receipt. The workflow appears in Library; the current draft stays intact. If a different layout is selected, report the required layout switch rather than switching the user's entire workspace silently. Honor `HERDR_APP_HOME` or pass `--app-home` for a custom installation.

Only report success after a `status: created` receipt acknowledges the exact input. Report the workflow name, step order/dependencies and that it is saved for review. Include a concise per-step table of model, speed and reasoning effort, with a brief rationale for meaningful differences and any default/unsupported fallbacks. If `available` is false, the request was accepted earlier but its workflow has since been removed; explain that rather than claiming a workflow is now available. On validation failure, correct the definition and submit a new request. On timeout or uncertain delivery, retry the original definition with the returned `--request-id` once; if it remains unacknowledged, report that ID and stop. Never overwrite `shared.json`, bypass the mod's validator or invoke `run`/`run-saved` just to create a workflow.
