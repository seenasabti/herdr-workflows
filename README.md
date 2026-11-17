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

Cancel and Retry verify that the previous agent and its child agents have stopped. A failed shutdown keeps the run halted and available to retry.

Reports live in Herdr’s application data, outside your project. Deleting a workflow also removes its agents, Activity entries and generated notes.

## Development

No npm dependencies. Run the tests with Node.js 22 or newer:

```sh
npm test
```
