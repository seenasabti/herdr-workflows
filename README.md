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

The Workflows panel uses Catppuccin Peach for node selection highlights. Action icons, buttons and control focus states use separate neutral colors from the active theme; surface and status colors also follow that theme.

1. Open **Workflows** and create a workflow, or try the **Plan → Build → Review** starter.
2. Select each step to configure its prompt and agent. Use **Wait for other steps** to set dependencies and upstream context.
3. Use the **Save icon**, then **Run** in your selected space and worktree. Follow progress in **Activity**.

Open **Library** to select a saved workflow. Opening preserves the previous draft in Library and does not start a run. The saved list scrolls within a bounded area, with a visible scrollbar; the header and New workflow/Duplicate actions stay outside it.

Drag the divider between the workflow map and step settings to adjust their heights. The split is remembered in both Graph and List views.

Use the **pop-out icon beside WORKFLOW** to expand just the graph/list into the center workspace. Step settings and run controls stay in the sidebar. **Restore** switches to a floating view; **Maximize** fills the center again. Selecting a node opens its settings in the sidebar. **Dock back**, or closing Workflows, returns the map to the sidebar and shows your agents again.

Steps run one at a time after their prerequisites finish. Closing the panel keeps runs going; Herdr must remain open for scheduling. Timeouts save a progress report, allow a short handoff, stop the agent and halt the workflow. Retrying includes that report.

Each step starts a fresh conversation. Herdr supplies its workflow and step identity, selected worktree, direct prerequisites and consumers, task, and enabled parent context. Prompts must still state the actual project goal and requirements: agents do not inherit the creator's conversation. Sequential execution does not pass sibling or indirect ancestor results; connect every required producer or explicitly share project files.

New runs save each step's final deliverable under **Result** in Activity, including the final report of an analysis workflow. Agents put the deliverable inside the runtime's handoff delimiters, with a concise summary first. Expanded Result, Handoff and Report text scrolls within its own pane, with Copy kept above the text. Captured results are limited to 64,000 characters; downstream excerpts to 7,000 per parent and roughly 24,000 total. Large reports need explicit shared-file contracts when later steps require their complete contents. Existing runs keep their original capture settings.

Capture tolerates delayed terminal rendering and long replies by retrying reads and expanding scrollback. Missing results are marked unavailable; terminal excerpts remain diagnostic output. Truncation is explicit. Agents must verify evidence or report missing input rather than assume an upstream task supplied it.

During startup, the runner rechecks readiness and retries a guarded send only when Core confirms nothing was typed. These retries stay in the same terminal and are bounded to four attempts within 60 seconds. If delivery cannot be confirmed, inspect the tab before retrying.

Cancel and Retry verify that the previous agent and its child agents have stopped. A failed shutdown keeps the run halted and available to retry.

Reports live in Herdr’s application data, outside your project. Deleting a workflow also removes its agents, Activity entries and generated notes.

## Create workflows with an agent

The included `herdr-workflows` skill turns a feature description into a saved workflow. Install it by copying `skills/herdr-workflows/` into `~/.codex/skills/` (or `$CODEX_HOME/skills/`). It uses Python 3.9+ and the local `herdr-app` CLI. Keep the `herdr-workflows` layout selected.

For example: **“Use $herdr-workflows to create a workflow for adding Markdown export, including empty-note handling and tests.”** The agent inspects the relevant project, writes the steps and dependencies, then submits them through the skill's helper. The saved definition appears in **Library**, ready to inspect and run. Creation preserves your current draft and does not launch agents.

For **“Use $herdr-workflows to create a workflow for analyzing user friendly-ness of the accord project”**, the skill preserves analysis scope, writes self-contained tasks and connects synthesis to its evidence producers. Findings can stay in captured final replies without changing the project. This produces an expert review; browser observations and source evidence must remain distinct from user research or hosted validation.

Other agents can use the same [JSON input contract](skills/herdr-workflows/references/workflow-input.md). A unique request file and `herdr-workflows.create:<request-id>:<delivery-id>` command produce a correlated receipt. This avoids a shared import-file race and makes retries safe. Acceptance receipts prevent retries from overwriting edits or recreating deleted workflows. Input is bounded and validated by the mod; unknown execution fields and automatic-run options are rejected.

Request and receipt files contain the submitted definition and stay under `data/herdr-workflows/requests/` in the Herdr app home. They are separate from run notes and are retained as local creation history. Keep pending files until their outcome is known; deleting them removes that creation history and retry acknowledgement. The helper's `--dry-run` checks the envelope without contacting Herdr; full step and graph validation happens in the mod.

## Development

No npm dependencies. Run the JavaScript and helper tests with Node.js 22 or newer and Python 3.9 or newer:

```sh
npm test
```

With a running local Herdr Core, test the real transport with temporary simulated agents:

```sh
npm run test:core
```

This exercises request acceptance/retry, three fresh terminals, multiline prompt delivery, delayed long replies, direct-parent context and final-result persistence. It makes no model calls and leaves the native window and existing workflows alone. It removes its temporary Core terminals and prints the location of its test artifacts. The unit suite also covers blocked agents, cancellation, timeout/retry, model settings, imports and graph editing. Agent behavior requires separate forward tests of the skill and the delivered task packets.
