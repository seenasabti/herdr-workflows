---
name: herdr-workflows
description: Turn a requested outcome into a saved, editable workflow in Herdr Desktop. Use when asked to create a Herdr workflow or agent execution graph; ordinary project work does not by itself request workflow creation.
---

# Create a Herdr workflow

Translate the requested outcome into an executable workflow and save it to Herdr's Library. Creating a workflow does not authorize running it or implementing its steps.

Read [references/workflow-input.md](references/workflow-input.md) for execution context, the definition schema, submission contract and examples. Inspect the target project's instructions and relevant code enough to write useful prompts. Preserve the user's outcome, task type and chosen agents/models; include implementation only when requested. Ask only about missing information that materially changes the workflow.

Each step runs in a fresh agent session, without the creator's conversation. Every prompt must identify the project and overall outcome, assign that step's exact scope, and supply the requirements, boundaries, expected output and concrete checks it needs. Name relevant files when known. References to "the request" or "the earlier plan" are insufficient unless that input is explicitly supplied or assigned as an accessible artifact. Describe the project task, not an invocation of this creation skill or instructions to create, run or schedule the other steps; Herdr handles orchestration.

Choose manageable steps that fit the work and configured timeout. A small feature may need implementation and review; complex work may need discovery, independent branches or a join. Herdr executes one ready step at a time, so branches express dependencies, not parallel execution. Steps share the selected worktree, but automatic upstream context comes only from direct parents. Execution order does not convey sibling results or transitive context. Connect synthesis to every evidence producer it needs, or define explicit durable artifact contracts and their producer dependencies. Do not prescribe a worktree path unless requested: the user chooses it when running.

Plan handoffs separately from full deliverables. Automatic parent excerpts are bounded, so do not depend on an entire discovery report surviving them. Ask for concise final replies with the decisions, evidence locations, checks and unresolved matters the next step needs. On new runs the runtime captures final replies outside the project; analysis can therefore return its findings without repository edits. Require project-relative report/evidence files only when needed for a complete shared input or requested deliverable, and tell each reader exactly which files to open. Runtime-supplied task and handoff framing governs the delivered context and paths; executors should not need knowledge of Herdr's UI, Activity panel or local app home.

Use stable short step IDs, an acyclic `upstream` graph and only the agent program keys the user can run. For the installed defaults, inspect `herdr-app ls` or the local `programs.json` and installed CLI before choosing an agent; do not invent model IDs, speed tiers or reasoning levels. Prefer empty model/speed/effort fields unless the user selected them or the runtime's catalog confirms them. An agent without a supported model flag must use its default model.

Write a JSON definition containing `name` and `steps` to a temporary file. Submit it with this skill's helper, resolving the helper relative to this `SKILL.md`:

```sh
python3 <skill-directory>/scripts/create_workflow.py --file /tmp/my-workflow.json
```

The helper opens the Workflows panel in an already selected `herdr-workflows` layout, submits a unique request and waits for the mod's receipt. The workflow appears in Library; the current draft stays intact. If a different layout is selected, report the required layout switch rather than switching the user's entire workspace silently. Honor `HERDR_APP_HOME` or pass `--app-home` for a custom installation.

Only report success after a `status: created` receipt acknowledges the exact input. Report the workflow name, step order/dependencies and that it is saved for review. If `available` is false, the request was accepted earlier but its workflow has since been removed; explain that rather than claiming a workflow is now available. On validation failure, correct the definition and submit a new request. On timeout or uncertain delivery, retry the original definition with the returned `--request-id` once; if it remains unacknowledged, report that ID and stop. Never overwrite `shared.json`, bypass the mod's validator or invoke `run`/`run-saved` just to create a workflow.
