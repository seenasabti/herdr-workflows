# herdr-workflows

Describe a task in Claude Code or Codex. The included `herdr-workflows` skill turns it into a multi-step workflow you can edit and run in [Herdr Desktop](https://herdr.dev).

## Create workflows with the skill

[Install the panel](#install) and [add the skill](#install-the-skill). Start your prompt with `$herdr-workflows` in Codex or `/herdr-workflows` in Claude Code.

### Stop duplicate shipments

In a sample fulfillment service, a repeated payment webhook and a lost warehouse reply each produced two shipping labels for one parcel. Together they produced four.

```text
$herdr-workflows A customer paid once for order #1842 and got the same
parcel twice. Our payment provider retried the webhook, and the warehouse
accepted the shipment but its reply never arrived. Reproduce each failure
in the simulator, then fix both.

What happens if two workers pick up the same job, or one crashes after
the warehouse prints a label? Prove that a retry produces no extra labels
and that an order split across two boxes still gets both labels.

Use Claude Code, Codex and Cursor. Rehearse the migration on a copy of
the queue. Flag old orders that need manual review without resending them.
Give me a rollout plan, a rollback plan and a recommendation on whether
to release the fix. Don't deploy.
```

The skill saved this request as a **12-step workflow** in **Library**. When you choose **Run**, three agents investigate in parallel. Their findings feed into **Choose the shipment key**, where the agent decides how to distinguish a retry from a second box in the same order.

![Stop duplicate shipments in Herdr. Three investigations feed into the selected step, Choose the shipment key. The graph branches into queue, dispatch and reporting changes, then tests and a release decision.](docs/editor.png)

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

See the [duplicate shipments example](#stop-duplicate-shipments) or read how the skill [chooses agents and models](docs/guide.md#creating-workflows-with-an-agent).

## Create a workflow manually

1. Open **Workflows** and create a workflow, or try the **Plan → Build → Review** starter.
2. Select each step to set its prompt and agent, and connect the steps it waits for.
3. Save, then choose **Run**. Each step opens in its own tab in the selected worktree.

The [guide](docs/guide.md) covers handoffs, timeouts, result recovery and stored data.

## Development

There are no npm dependencies. Run `npm test` with Node.js 22.15+ and Python 3.9+. See [Development](docs/guide.md#development) for the Core transport test and context reports.
