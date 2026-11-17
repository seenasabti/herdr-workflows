# herdr-workflows

Build reusable agent workflows in a native panel beside **Files** and **Changes**.

- Switch between graph and list views; connect, reorder and edit steps.
- Choose an agent, model, speed and reasoning effort for each step.
- Run steps in fresh tabs, sharing the selected worktree and optional upstream summaries.
- Track progress in Activity, answer blocked agents, cancel runs or retry failed steps.

## Install

Tested with Herdr Desktop **0.1.16** and its matching Core. Install your preferred agent CLI separately.

Copy all folders in `mods/` and both files in `layouts/` into the matching directories under `~/.config/herdr-app/` (or your `HERDR_APP_HOME`). Review existing files before replacing them.

The included layout uses the separate `over9k-usage` mod. Install it or remove that block from your copy of the layout.

Then validate and select the layout:

```sh
herdr_home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
herdr-app check "$herdr_home/mods/herdr-workflows"
herdr-app check "$herdr_home/mods/herdr-workflows-tabs"
herdr-app check "$herdr_home/mods/herdr-workflows-agents"
herdr-app check "$herdr_home/mods/herdr-workflows-pane"
herdr-app do layout.switch '{"name":"herdr-workflows"}'
```

The repository and local checkout are named `herdr-workflows`. The layout and primary mod use that exact name; supporting mods use the `herdr-workflows-` prefix. Mod commands use `herdr-workflows.<command>`, and workflow imports use `herdr-workflows-import.json` in the Herdr app home.

When upgrading from the old names, finish or cancel active runs first. Copy per-mod `data/workflows-tabs/` to `data/herdr-workflows-tabs/` and `data/pastel-agents/` to `data/herdr-workflows-agents/` before switching layouts to preserve panel choices and agent timestamps. Saved workflows, drafts, run history and editor preferences migrate automatically. After switching successfully, remove the old `workflows-desktop` layout and the old `workflows`, `workflows-tabs`, `pastel-agents` and `pastel-pane` mod folders. Historical run labels and report paths remain readable for retries and cleanup; new reports go into `data/herdr-workflows/`.

## Use

Each running agent gets a persistent Catppuccin pastel color, matched across its sidebar row, tab and pane header. New agents use unused colors first; after the saved palette is exhausted, colors are reused deterministically. The palette follows the custom Oh My Zsh theme, with a small gap between sidebar agents.

1. Open **Workflows** and create a workflow, or try the **Plan → Build → Review** starter.
2. Select each step to configure its prompt and agent. Use **Wait for other steps** to set dependencies and upstream context.
3. **Save**, then **Run workflow** in your selected space and worktree. Follow progress in **Activity**.

Drag the divider between the workflow map and step settings to adjust their heights. The split is remembered in both Graph and List views.

Use the **pop-out icon beside WORKFLOW** to expand just the graph/list into the center workspace. Step settings and run controls stay in the sidebar. **Restore** switches to a floating view; **Maximize** fills the center again. Selecting a node opens its settings in the sidebar. **Dock back**, or closing Workflows, returns the map to the sidebar and shows your agents again.

Steps run one at a time after their prerequisites finish. Closing the panel keeps runs going; Herdr must remain open for scheduling. Timeouts save a progress report, allow a short handoff, stop the agent and halt the workflow. Retrying includes that report.

During startup, the runner rechecks readiness and retries a guarded send only when Core confirms nothing was typed. These retries stay in the same terminal and are bounded to four attempts within 60 seconds. If delivery cannot be confirmed, inspect the tab before retrying.

Cancel and Retry verify that the previous agent and its child agents have stopped. A failed shutdown keeps the run halted and available to retry.

Reports live in Herdr’s application data, outside your project. Deleting a workflow also removes its agents, Activity entries and generated notes.

## Create workflows with an agent

The included `herdr-workflows` skill turns a feature description into a saved workflow. Install it by copying `skills/herdr-workflows/` into `~/.codex/skills/` (or `$CODEX_HOME/skills/`). It uses Python 3.9+ and the local `herdr-app` CLI. Keep the `herdr-workflows` layout selected.

For example: **“Use $herdr-workflows to create a workflow for adding Markdown export, including empty-note handling and tests.”** The agent inspects the relevant project, writes the steps and dependencies, then submits them through the skill's helper. The saved definition appears in **Library**, ready to inspect and run. Creation preserves your current draft and does not launch agents.

Other agents can use the same [JSON input contract](skills/herdr-workflows/references/workflow-input.md). A unique request file and `herdr-workflows.create:<request-id>:<delivery-id>` command produce a correlated receipt. This avoids a shared import-file race and makes retries safe. Acceptance receipts prevent retries from overwriting edits or recreating deleted workflows. Input is bounded and validated by the mod; unknown execution fields and automatic-run options are rejected.

Request and receipt files contain the submitted definition and stay under `data/herdr-workflows/requests/` in the Herdr app home. They are separate from run notes and are retained as local creation history. Keep pending files until their outcome is known; deleting them removes that creation history and retry acknowledgement. The helper's `--dry-run` checks the envelope without contacting Herdr; full step and graph validation happens in the mod.

## Development

No npm dependencies. Run the JavaScript and helper tests with Node.js 22 or newer and Python 3.9 or newer:

```sh
npm test
```
