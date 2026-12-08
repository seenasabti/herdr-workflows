# Working on herdr-workflows

This repository provides a native Herdr Desktop panel for editing and running agent workflows. Herdr supplies the `herdr`, `gpui-kit` and `gpui-base` modules at runtime. Edit the ES modules in `mods/` directly. The project has no npm dependencies or build step.

## Where to make changes

| Area | Start here |
| --- | --- |
| Workflow editor and Activity | `mods/herdr-workflows/main.js` holds the panel's state, editing actions and layout. In the same directory, `commands.js` maps every command to its action, `graph-panel.js`, `settings-view.js`, `activity-view.js` and `library-view.js` render the panel's sections, `ui.js` holds shared controls, `node-view.js` renders the graph and `diagram.js` computes its geometry. |
| Workflow execution | `graph.js` validates dependencies and determines which steps are ready. `status.js` defines every step status and what it means for scheduling. `runner.js` holds run state, ownership and the tick loop. Its other methods live with their work: `delivery.js` opens tabs and sends prompts, `capture.js` saves results, `timeouts.js` enforces time limits, `shutdown.js` stops agents and `deletion.js` deletes workflows. `core.js` wraps the `hc` CLI, `discovery.js` finds installed agents and `execution.js` handles model capabilities and launch settings. These files live in `mods/herdr-workflows/`. |
| Prompts, results and recovery | In the primary mod, `task-context.js` builds the step instructions, including the reading guidance and the workflow brief, `context.js` assembles upstream handoffs, `result-file.js` implements the result-file protocol and `checkpoint.js` handles timeout handoffs. |
| Desktop layout | `layouts/herdr-workflows.json` connects the main panel to the tabs, agents and pane mods under `mods/herdr-workflows-*/`. For docking changes, check both `herdr-workflows/hosting.js` and `herdr-workflows-tabs/workflow-panel.js` under `mods/`. Each companion mod keeps its own copy of `colors.js`: edit `herdr-workflows-agents/colors.js`, then run `npm run sync:colors`. The companion mods are clones of Herdr's built-in tabs, agents and pane mods; after a Herdr upgrade, `npm run upstream-diff` shows what to port. |
| Agent status | Workflows never reads status from the screen: each agent reports its own (OSC 7501 to Herdr Core). Claude Code and Codex do so natively. Cursor reports through `scripts/cursor-herdr-status.sh`, which `npm run install:cursor-hook` (`scripts/install-cursor-hook.mjs`) adds to `~/.cursor/hooks.json`. `discovery.js` checks for it and `graph.js` refuses Cursor steps without it. |
| Workflow creation | The helper in `skills/herdr-workflows/scripts/create_workflow.py` submits requests. The primary mod’s `creation.js` validates and accepts them. Keep changes to the input format aligned with the [workflow input contract](skills/herdr-workflows/references/workflow-input.md). |

## Behavior to preserve

- Route context by what each step needs. If a review needs findings from an early audit, connect the audit directly to the review. An intervening build step only needs those findings if they affect its task. List order sets scheduling priority.
- A step’s `upstream` array lists its direct prerequisites. Graph arrows point from prerequisite to consumer. Use `upstreamContext: "files"` when changed paths suffice, or `"off"` when all prerequisites are there only to enforce order. This is the default for each incoming connection. On the receiving step, set `upstreamRequests` by direct parent ID. A question requests evidence from that parent, and `null` makes that connection wait-only.
- On new runs, a producer answers the question on each connection that requests evidence. For an inherited targeted handoff, it uses the consumer’s task preview. Wait-only parents must finish and supply no incoming context. If an explicit request receives an empty or malformed note, include the question and the parent result path for lookup. Keep the complete deliverable in Activity.
- New runs start up to four ready steps in saved order. Each runs in a fresh tab in the selected worktree. Release a dependent once its prerequisites have finished, their linked helpers have settled and the required results have been captured.
- Each attempt writes its result atomically to the assigned file outside the project, in Herdr’s app data (or the remote host’s state directory). The result file is the only capture path: never read results from terminal output.
- Keep each step's starting context small. The workflow brief carries background every step needs once; the reading guidance in `task-context.js` keeps steps from filling their context with whole documents and long output. Check prompt or guidance changes against a past run with `npm run context-report`.
- Creating a workflow saves it in Library and preserves the current draft. A retry uses the same immutable request ID and a fresh delivery ID. Read the matching reply to distinguish command delivery from acceptance. A retry must never overwrite an edited workflow or recreate a deleted one.

## Setting up a machine

Follow the [README install section](README.md#install). If the machine runs Cursor, run `npm run install:cursor-hook` there too: without the hook, Cursor never tells Herdr it is ready, and Workflows refuses Cursor steps. The script is safe to run again, so run it after pulling changes to `scripts/cursor-herdr-status.sh`. After installing, refresh agents in Workflows and check that Cursor's Model note no longer asks for the hook.

## Verification

Run commands from the repository root. Use Node.js 22.15 or later, for `node:module.registerHooks`, and Python 3.9+.

- `npm test` runs the JavaScript suite followed by the Python helper tests. The JavaScript tests use Herdr and GPUI stubs, so the unit suite can run with Desktop closed.
- For a focused check, use `node --import ./tests/setup.js --test tests/runner.test.js` or `python3 -m unittest discover -s tests -p 'skill_helper_test.py'`. `tests/setup.js` resolves `herdr`, `gpui-kit` and `gpui-base` to the test stubs.
- For changes to Core transport or prompt delivery, `npm run test:core` exercises real terminals with simulated agents. It requires a running local Herdr Core and the `hc` CLI.
- `npm run context-report -- "<workflow name or run id>"` measures a run's Claude Code sessions: context at the first turn, peak, compactions and what filled each step's context. Use it to compare runs before and after changing prompts, the skill or the runner's step instructions.
- For native layout or mod changes, see the [README install section](README.md#install) for the per-mod `herdr-app check` commands and layout setup.

## Response formatting

Use normal-weight Markdown blockquotes (`> ...`) for progress updates. Keep progress updates and whole response paragraphs in normal weight.
