---
name: herdr-workflows
description: Turn a feature description or implementation goal into a saved, editable workflow in Herdr Desktop. Use when asked to create a Herdr workflow or agent execution graph; ordinary implementation requests do not by themselves request workflow creation.
---

# Create a Herdr workflow

Translate the requested outcome into an executable workflow and save it to Herdr's Library. Creating a workflow does not authorize running it or implementing its steps.

Read [references/workflow-input.md](references/workflow-input.md) for the definition schema, submission contract and example. Inspect the target project's instructions and relevant code enough to write useful prompts. Preserve the user's feature scope and chosen agents/models. Ask only about missing information that materially changes the workflow.

Choose steps that fit the work. A small feature may need implementation and review; complex changes may need discovery, independent branches or a join. Herdr executes one ready step at a time, so branches describe dependencies rather than parallel execution. Prompts should name the goal, relevant files when known, boundaries and concrete checks. Connected steps receive direct-parent context and share the worktree; independent steps receive no upstream notes. Do not prescribe a worktree path in a prompt unless requested: the user chooses the space/worktree when running.

Use stable short step IDs, an acyclic `upstream` graph and only the agent program keys the user can run. For the installed defaults, inspect `herdr-app ls` or the local `programs.json` and installed CLI before choosing an agent; do not invent model IDs, speed tiers or reasoning levels. Prefer empty model/speed/effort fields unless the user selected them or the runtime's catalog confirms them. An agent without a supported model flag must use its default model.

Write a JSON definition containing `name` and `steps` to a temporary file. Submit it with this skill's helper, resolving the helper relative to this `SKILL.md`:

```sh
python3 <skill-directory>/scripts/create_workflow.py --file /tmp/my-workflow.json
```

The helper opens the Workflows panel in an already selected `herdr-workflows` layout, submits a unique request and waits for the mod's receipt. The workflow appears in Library; the current draft stays intact. If a different layout is selected, report the required layout switch rather than switching the user's entire workspace silently. Honor `HERDR_APP_HOME` or pass `--app-home` for a custom installation.

Only report success after a `status: created` receipt acknowledges the exact input. Report the workflow name, step order/dependencies and that it is saved for review. If `available` is false, the request was accepted earlier but its workflow has since been removed; explain that rather than claiming a workflow is now available. On validation failure, correct the definition and submit a new request. On timeout or uncertain delivery, retry the original definition with the returned `--request-id` once; if it remains unacknowledged, report that ID and stop. Never overwrite `shared.json`, bypass the mod's validator or invoke `run`/`run-saved` just to create a workflow.
