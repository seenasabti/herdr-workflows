---
name: herdr-workflows
description: Design and save an editable workflow in Herdr Desktop when the user asks for a Herdr workflow or invokes $herdr-workflows with a task. Project actions in that request describe steps for a future run. Ordinary project requests alone do not trigger this skill.
---

# Create a Herdr workflow

When a user says “use $herdr-workflows to …”, the default deliverable is a workflow saved in Herdr’s Library. Read the project as needed to design the steps. Put the requested actions, their sequence, and the definition of done into the step prompts, even when the user addresses you directly across several sentences.

For example, “Use $herdr-workflows to upgrade everything. Commit and push often. Afterward, list the missing features and implement them” calls for upgrade, planning, and implementation steps with Git checkpoints. Complete the authoring task when Herdr confirms the save. Keep dependency installs, project edits, service startup, commits, and pushes for the executors.

An explicit instruction such as “then run the saved workflow now” authorizes a Herdr run. A separate instruction such as “fix the typo in this checkout now, then create a workflow for the upgrade” assigns only that fix to the current session. Broad discretion such as “do what you need” applies within the requested workflow scope.

Read [references/workflow-input.md](references/workflow-input.md) for execution context, the definition schema, submission contract and examples. Inspect the target project's instructions and relevant code enough to write useful prompts. Preserve the user's outcome, task type and chosen agents/models. Include implementation steps when the requested outcome calls for them. Apart from the agent question below, ask only about missing information that materially changes the workflow.

## Where planning decisions belong

Check the project’s instructions and look for a relevant spec, plan or architecture decision record. Reuse the authoritative document and follow local conventions for paths, names and revisions. Base the choice on who needs the decisions and for how long, regardless of step count.

- **One step.** Put its requirements in its prompt and let it resolve local choices.
- **Several steps in this run.** Put requirements everyone needs in the `brief`. When several steps depend on an unresolved decision, give a planning step a concrete question. Tell it to save the plan in its Herdr result and leave project files untouched unless edits are in scope. Connect each consumer directly to that step and use `upstreamRequests` to ask for just the decisions and checks it needs.
- **Future workflows or maintainers.** Point to the relevant sections of an existing document. If future work needs a new document, suggest a project-relative path and explain who will use it. Ask for approval during authoring, alongside the agent question when applicable. Skip that question if the user already requested or approved the file, ruled it out, or asked for read-only work.

A request to plan alone is satisfied in Herdr. Without approval, leave new planning files out of the workflow. For an authorized document, assign the path and scope to an executor. Keep the plan focused on requirements, design decisions, rationale and acceptance criteria. Update only the sections affected by changed decisions. Keep execution history, test output and raw audit findings in Activity unless the user requests them as project artifacts.

## Agents and models

Which agents a workflow may use is the user's decision: each has its own subscription, cost and data rules. Unless the request already names them, ask before choosing execution settings. First read the target machine's capabilities (see [execution selection](references/workflow-input.md#execution-selection)) and check the installed agents' [remaining usage](#remaining-usage). Then ask one question that lists every installed agent by name with its usage, so the user can allow several. Mark an agent that can't run steps yet and say what fixes it, such as Cursor with `statusHook: false`. If the user can't be asked, use only the agent you are running as and say so in your report. Ask about agents once per workflow, together with any other question you need, not step by step.

Give each step the best model among the allowed agents for its job, using the [execution selection](references/workflow-input.md#execution-selection) guidance. Compare models across all the allowed agents, not only within one. A step that has to weigh conflicting evidence needs the strongest reasoning model available. A mechanical edit, or a check whose answer is plain, does well on a fast, inexpensive one. When more than one allowed agent offers the same model, prefer its maker's own CLI, such as Claude Code for a Claude model and Codex for an OpenAI model, unless the user prefers otherwise. Cursor fills in model families that no other allowed agent offers. Then adjust the assignments for remaining usage.

Write each step's choices into its `model`, `modelMode`, `speed` and `reasoningEffort` fields; do not merely mention them in its prompt. Choose by the step's actual demands rather than leaving all steps on CLI defaults or assigning the most expensive settings uniformly. Preserve explicit user choices and budget constraints. Leave a setting empty only when the user requested its configured default or the runtime cannot verify or pass an explicit choice, and explain that fallback. Never invent model IDs, speed tiers, reasoning levels or CLI flags, or modify global CLI configuration.

### Remaining usage

Check how much of each agent's allowance is left:

```sh
python3 <skill-directory>/scripts/agent_usage.py --agents claude,codex,cursor
```

Pass the keys of the installed agents, or of the agents the request names. The check calls no model. Each figure comes from the agent's own CLI or files:

- **Claude Code's** figures are live. A limit named for one model, such as "Current week (Fable)", applies only to steps on that model; the others apply to every Claude Code step.
- **Codex's** figures come from the newest usage record across recent sessions. Check `ageHours`. Records more than a day old may miss recent use. A window that reset since the reading shows an estimated 0% and may miss use elsewhere. Treat a nonempty `limitReached` as an active limit.
- **Cursor's** CLI reports no usage, so its headroom is unknown.

Limits belong to each agent's account, not to the machine. If the workflow will run on a machine signed in to other accounts, treat the figures as unknown. Treat a missing figure, or one the helper couldn't read, as unknown too, never as spare capacity.

For each step, take its agent's most-used limit that applies to the step's model, then:

- **Under 75%:** keep the step where it is.
- **75% to 90%:** move it if it is heavy, such as a long implementation or a wide audit, and another allowed agent offers the same model. Keep light steps, since moving a short check saves little, and heavy steps whose model only this agent offers.
- **90% or more, or a limit reached:** move it if another allowed agent can do it well, on the same model where one offers it, otherwise on the best comparable model. Keep only steps no other allowed agent can do well.

Don't count on a limit resetting during the run. A step that runs out of allowance usually ends without its result, which pauses the run.

Preserve the user's explicit agent and model choices. Before moving a step, check the destination's applicable limits and verify the model ID, effort and speed against its installed catalog. Prefer an agent with known room and keep the same settings where supported. Never move work onto an exhausted agent. If no allowed alternative fits, keep the assignment and flag the risk.

The figures describe the moment you check, not when the user starts the workflow, so include them in your report with their reset times.

## The brief and step prompts

Each step runs in a fresh agent session, without the creator's conversation. Its CLI fills part of the context window before the task arrives, and everything the step reads afterwards competes for the rest. When the window fills, the session compacts and loses detail, which costs quality. Give each step what it needs to be correct, in the form that costs least to use.

Write the background every step needs once, in the workflow's `brief`. Herdr adds it to each step's task. Keep it under 2,500 characters, the point at which the helper's dry run warns. The hard limit is 4,000. Include the project and overall outcome, the branch and base revision, the commands to build and test, shared rules and locks, and the location of any spec everyone needs. Leave out anything only some steps need. When a rule applies to a group of steps, such as every audit step, write it once in the brief as one short line that names the group. The dry run flags text repeated in three or more prompts.

Start each step prompt with a standalone `TL;DR:` line. In one sentence of up to 180 characters, say what this step will do and what it will produce or verify. Herdr shows that line on node hover and in the Activity step preview. Put the full instructions in the next paragraph, aiming for under 3,000 characters. Assign the step's exact scope and supply:

- the decisions already known for this step and which direct parent will supply any remaining decisions;
- where to start: files, symbols and, when known, line anchors;
- its boundaries: the files it owns and what it must not change;
- its concrete checks, and what it hands to which consumers.

References to "the request" or "the earlier plan" are insufficient unless that input is explicitly supplied or assigned as an accessible artifact. Describe the project task, not an invocation of this creation skill or instructions to create, run or schedule the other steps; Herdr handles orchestration.

For long documents, give each reader the path and only the headings or sections it needs. If a step needs newly written sections, make it depend on their writer and ask for the section names in the handoff. Herdr already tells every step to search before reading and keep command output short.

Build the graph around the inputs each step needs. Independent audits can start together. If they share a prerequisite, make both its children. Connect synthesis to every producer whose evidence it needs. Herdr can run up to four ready steps per run, with saved order breaking ties. Each step shares the selected worktree and receives automatic context only from direct parents.

Give concurrent edits disjoint file ownership. Add a dependency when steps may change the same files, consume unfinished work, or contend for the same test environment. Preserve the user's sequence and let them choose the worktree when running.

Disjoint files are not always enough in a shared worktree. A step's build or type-check reads code another running step is halfway through changing, such as a shared package one step edits while another step's app imports it. Either add a dependency between them, or tell each step that a failure in files it doesn't own means wait and rerun, never fix them. Give a shared document one writer who collects changes through handoffs, or order its writers with dependencies.

The Git index and current branch are shared too. When Git changes are authorized, order staging, commits and pushes with dependencies. Parallel editors can leave their changes unstaged for one checkpoint after they finish. Tell the checkpoint to verify the branch and staged diff, commit only the intended changes and preserve unrelated work. For separate commits, order the writers. Switch branches only after every step using the previous branch finishes, including readers. Make work on the new branch depend on the switch.

A started workflow runs to its final product without a person. No step waits for, polls for or asks for a person's action, such as merging a pull request, deploying, approving, or running a check on production. When later work depends on such an action, build on the unfinished result instead: stack the next branch on the open pull request's branch, or take what you need from that branch. Put every action a person must take in the deliverable's release plan: the separate pull requests, their merge order, and what a person checks or does before and after each merge.

## Sizing steps and handoffs

Favor several smaller steps so each fresh agent can focus on one outcome. Choose the count to fit the work. Size steps by what they must read as well as by outcome: a step that needs a wide survey of the code, a long document and long test output will compact before it finishes. Split it where the reading divides, such as by area or package, and pass compact findings forward. Planning across several areas works better as parallel area audits that feed a synthesis step than as one long session. Look for places where the next piece of work needs different files or evidence, or can start from a concrete result. For example, a reproducible failure gives the agent fixing a bug a precise starting point. Keep a change and its focused check together when they use the same context.

Before saving, skim the step TL;DRs. If one step still carries most of the work, look for a useful handoff inside it. Name the output and its acceptance check. Identify the steps that will use that output, even when they appear later on a different branch.

Before saving a long workflow, consider an interruption halfway through a step. What evidence would tell a fresh agent where to resume? For work with side effects, have the executor inspect the actual state on retry, identify the last verified action, and continue from the first unfinished check. Use an existing artifact, revision, or receipt as evidence where appropriate.

When discovery determines later work, define what findings block the requested outcome. Use what is already known to plan bounded steps for distinct deliverables. Route each required finding to a responsible step with an observable acceptance check. Group findings when they contribute to one coherent result and their combined work fits the time limit. Give final verification access to the findings and the evidence from their owners. If a blocker exceeds the saved graph's scope or budget, record its impact, evidence, and the smallest viable revision in the handoff. An unresolved blocker keeps the outcome incomplete. Use runtime result files unless the user also wants a project artifact.

## Delegation within a step

Write the user's allowed agents and any provider restrictions once in the `brief`, covering steps, native subagents and Herdr Core helpers. Use the full approved list, even when only some agents own steps. Include the single-agent fallback if the user couldn't be asked. For example, “Use only Codex for all work, including helpers. Work directly if you cannot verify that choice.” Put narrower restrictions or solo-work instructions in the affected prompts. Pass the same limits to helpers.

Within those limits and the step's budget, permissions and time, let the agent decide whether to delegate a bounded question. The step agent verifies and integrates the answers and publishes the handoff. Give an output its own workflow step when another step needs a durable handoff or an independent retry.

## Handoffs

Design handoffs from the receiving step’s point of view. For each proposed parent, identify what the receiver will do with its output. Record that choice in the saved definition.

- **Specific evidence.** Put the producer’s ID in the receiver’s `upstream` list and its question in `upstreamRequests`. Ask for the facts that will change the receiver’s decision. An implementation step might ask an audit for reproduction steps and the failing assertion. A documentation step consuming the same audit might ask which behavior users will see.
- **A map of the code.** When several steps work in code that a plan or audit step has already explored, have each one ask that step for the decisions binding it and the files and symbols to start from, with line anchors. Each note holds up to 4,000 characters. The consumers then start from that map instead of exploring the same code again.
- **Ordering only.** Keep the parent in `upstream` and set its `upstreamRequests` entry to JSON `null`. For example, Release can wait for Build while asking Tests for the exact failures that would block release.
- **Default context.** Omit the parent’s entry when the receiver’s `upstreamContext` already fits. Use `files` for observed paths, `off` for scheduling alone, or `summary_files` for a handoff based on the receiver’s task preview. Steps that share neither data nor an ordering requirement can run independently.

The runtime supplies result paths and handoff instructions. Each executor saves its full deliverable outside the project. Before saving the workflow, check that each reader can access the decisions it needs and that every planned document edit is within scope.

## Save the workflow

Write a JSON definition containing `name`, `brief` and `steps` to a temporary file, with stable short step IDs, an acyclic `upstream` graph and only the agent keys the user allowed. Check it with this skill's helper, resolving the helper relative to this `SKILL.md`, then submit it:

```sh
python3 <skill-directory>/scripts/create_workflow.py --file /tmp/my-workflow.json --dry-run
python3 <skill-directory>/scripts/create_workflow.py --file /tmp/my-workflow.json
```

The dry run checks fields, dependencies and handoff requests offline. Its `advice` flags long prompts, a long brief, text repeated across prompts and instructions to read a whole document. Revise where applicable. Check the agent restrictions in the brief, execution settings against the target machine and Git ordering yourself.

The helper opens the Workflows panel in an already selected `herdr-workflows` layout, submits a unique request and waits for the mod's receipt. The workflow appears in Library; the current draft stays intact. If a different layout is selected, report the required layout switch rather than switching the user's entire workspace silently. Honor `HERDR_APP_HOME` or pass `--app-home` for a custom installation.

Only report success after a `status: created` receipt acknowledges the exact input. Report the workflow name, step order/dependencies and that it is saved for review. Include a concise per-step table of agent, model, speed and reasoning effort, with a brief rationale for meaningful differences and any default/unsupported fallbacks. Give each allowed agent's usage and reset times in one line, and name each step you moved because of usage and the agent it moved to. If `available` is false, the request was accepted earlier but its workflow has since been removed; explain that rather than claiming a workflow is now available. On validation failure, correct the definition and submit a new request. On timeout or uncertain delivery, retry the original definition with the returned `--request-id` once; if it remains unacknowledged, report that ID and stop. Never overwrite `shared.json`, bypass the mod's validator or invoke `run`/`run-saved` just to create a workflow.
