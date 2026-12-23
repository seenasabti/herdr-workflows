# herdr-workflows

Describe a task in Claude Code or Codex. The included `herdr-workflows` skill turns it into a multi-step workflow you can edit and run in [Herdr Desktop](https://herdr.dev).

## Create workflows with the skill

[Install the panel](#install) and [add the skill](#install-the-skill). This example uses Codex and Claude Code to add Markdown export to a TypeScript notes app. Paste the prompt into Codex as written, or replace `$herdr-workflows` with `/herdr-workflows` in Claude Code.

```text
$herdr-workflows Create a five-step workflow called "Add Markdown export".
Let users save the current note as a .md file from the menu without ever
overwriting an existing file. Use Standard speed for both Codex steps.

1. Plan the export format (Claude Code, high reasoning)
   Inspect the note model. Define how to render the title and body, name
   untitled notes, and resolve filename collisions. Send sample notes with
   expected filenames and Markdown to steps 2, 3 and 4.

Steps 2 and 3 should run in parallel once the plan is ready.

2. Build the exporter (Codex, medium reasoning)
   Use GPT-6.3-Astra if available. Edit only src/export.ts.
   Implement toMarkdown(note) and fileName(note, taken) using the plan.

3. Add the menu action (Claude Code, medium reasoning)
   Wire "Export as Markdown" to those functions in the menu code. Handle
   cancellation and write errors without changing the note.

4. Test the export (Codex, low reasoning)
   After steps 2 and 3 finish, export the sample notes through the menu and
   compare the files with the plan. Cover empty notes and cancelled saves.
   Export "Trip", edit its body and export it again. Verify that each
   version survives in a separate file.

5. Review the change (Claude Code, high reasoning)
   Review the changed files from steps 2 and 3 alongside the test results
   from step 4. Check for data loss and missed edge cases. Report each
   issue with a file, line number and steps to reproduce it.
```

The skill saves the workflow in **Library** for you to review and **Run**. The direct link from **Plan the export format** to **Test the export** lets the tester compare the saved files against the planner's original examples.

![Add Markdown export in Herdr. The exporter and menu steps run in parallel after planning, then feed into testing and review. Build the exporter is selected.](docs/editor.png)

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

Try the [Markdown export example](#create-workflows-with-the-skill) or read how the skill [chooses agents and models](docs/guide.md#creating-workflows-with-an-agent).

## Create a workflow manually

1. Open **Workflows** and create a workflow, or try the **Plan → Build → Review** starter.
2. Select each step to set its prompt and agent, and connect the steps it waits for.
3. Save, then choose **Run**. Each step opens in its own tab in the selected worktree.

The [guide](docs/guide.md) covers handoffs, timeouts, result recovery and stored data.

## Development

There are no npm dependencies. Run `npm test` with Node.js 22.15+ and Python 3.9+. See [Development](docs/guide.md#development) for the Core transport test and context reports.
