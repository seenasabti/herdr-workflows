# herdr-workflows

Build and run multi-step agent workflows in a [Herdr Desktop](https://herdr.dev) panel.

![A five-step workflow in the graph editor, with the selected step's agent, model and prompt in the side panel](docs/editor.png)

- Connect steps in a graph or list. Up to four independent steps run at once.
- Pick the agent, model, speed and reasoning effort for each step, using Claude Code, Codex or Cursor.
- Pass each step's findings to the steps that need them.
- Describe a feature and let the included [skill](#create-workflows-with-the-skill) write the workflow for you.
- Follow runs in **Activity**, where you can pause, answer a blocked agent, retry or cancel.

## Install

Tested with Herdr Desktop **0.1.16** and its matching Core. Install your agent CLIs separately. For Cursor, also run `npm run install:cursor-hook` ([why](docs/guide.md#cursor-status-hook)).

Copy all folders in `mods/` and both files in `layouts/` into the matching directories under `~/.config/herdr-app/` (or your `HERDR_APP_HOME`). Review existing files before replacing them.

The included layout uses the separate `over9k-usage` mod. Install it, or install the layout without it:

```sh
node scripts/layout-without-usage.mjs > "${HERDR_APP_HOME:-$HOME/.config/herdr-app}/layouts/herdr-workflows.json"
```

Then validate and select the layout:

```sh
herdr_home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
herdr-app check "$herdr_home/mods/herdr-workflows"
herdr-app check "$herdr_home/mods/herdr-workflows-tabs"
herdr-app check "$herdr_home/mods/herdr-workflows-agents"
herdr-app check "$herdr_home/mods/herdr-workflows-pane"
herdr-app do layout.switch '{"name":"herdr-workflows"}'
```

## Use

1. Open **Workflows** and create a workflow, or try the **Plan → Build → Review** starter.
2. Select each step to set its prompt and agent, and connect the steps it waits for.
3. Save, then choose **Run**. Each step opens in its own tab in the selected worktree.

The [guide](docs/guide.md) covers handoffs, timeouts, result recovery, stored data and the skill in detail.

## Create workflows with the skill

The `herdr-workflows` skill lets Claude Code or Codex build a workflow from a description. Install it from this checkout:

```sh
mkdir -p ~/.claude/skills && cp -R skills/herdr-workflows ~/.claude/skills/   # Claude Code
mkdir -p ~/.codex/skills && cp -R skills/herdr-workflows ~/.codex/skills/     # Codex
```

Then ask for what you want, with `/herdr-workflows` in Claude Code or `$herdr-workflows` in Codex:

> /herdr-workflows create a workflow for adding Markdown export, including empty-note handling and tests

It inspects your project, asks which agents it may use, and picks a model for each step. The workflow is saved in **Library** for you to review and run. It needs Python 3.9+ and Herdr open with the `herdr-workflows` layout.

## Development

There are no npm dependencies. Run `npm test` with Node.js 22.15+ and Python 3.9+. See [Development](docs/guide.md#development) for the Core transport test and context reports.
