# herdr-workflows

Describe a task in Claude Code or Codex. The included `herdr-workflows` skill turns it into a multi-step workflow you can edit and run in [Herdr Desktop](https://herdr.dev).

## Create workflows with the skill

[Install the panel](#install) and [add the skill](#install-the-skill), then try a prompt in your project.

**Claude Code**

```text
/herdr-workflows Add Markdown export for notes. Include tests for empty notes.
```

**Codex**

```text
$herdr-workflows Find out why the login test is flaky, fix it, and verify the fix.
```

The skill inspects your project, asks which agents it may use, and picks a model for each step. Open the saved workflow in **Library** to review the steps and their dependencies. Choose **Run** when you're ready.

![A five-step workflow in the graph editor, with the selected step's agent, model and prompt in the side panel](docs/editor.png)

- Connect steps in a graph or list. Up to four independent steps run at once.
- Pick the agent, model, speed and reasoning effort for each step, using Claude Code, Codex or Cursor.
- Pass each step's findings to the steps that need them.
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

### Install the skill

The skill requires Python 3.9+ and Herdr open with the `herdr-workflows` layout selected. From this checkout, run the line for your agent.

```sh
mkdir -p ~/.claude/skills && cp -R skills/herdr-workflows ~/.claude/skills/   # Claude Code
mkdir -p ~/.codex/skills && cp -R skills/herdr-workflows ~/.codex/skills/     # Codex
```

Try one of the [example prompts](#create-workflows-with-the-skill) or read how the skill [chooses agents and models](docs/guide.md#creating-workflows-with-an-agent).

## Create a workflow manually

1. Open **Workflows** and create a workflow, or try the **Plan → Build → Review** starter.
2. Select each step to set its prompt and agent, and connect the steps it waits for.
3. Save, then choose **Run**. Each step opens in its own tab in the selected worktree.

The [guide](docs/guide.md) covers handoffs, timeouts, result recovery and stored data.

## Development

There are no npm dependencies. Run `npm test` with Node.js 22.15+ and Python 3.9+. See [Development](docs/guide.md#development) for the Core transport test and context reports.
