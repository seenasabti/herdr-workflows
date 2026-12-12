# herdr-workflows

Build reusable agent workflows in a native panel beside **Files** and **Changes**.

- Switch between graph and list views; connect, reorder and edit steps.
- Choose an agent, model, speed and reasoning effort for each step. Codex offers the speeds and efforts in its model catalog. Claude Code lists the models in its cached model catalog, each with its own effort levels, passed as `--effort`. Models that offer fast mode also get Standard and Fast, passed as a one-session `--settings '{"fastMode": …}'`; on Fable 5.2 Claude Code also needs `/fast` in the session. Cursor lists every model variant as its own ID; Workflows groups them so you pick a model, then its reasoning effort and Fast, and launches the matching variant (for example `claude-opus-5-5-xhigh-fast`). Cursor steps need its status hook; see [Install](#install).
- Model lists stay current. Workflows checks agents and models when it opens, every 10 minutes while it is open, and when you open the Agent or Model list if the last check is over a minute old. Codex's catalog is refreshed through `codex debug models`, Cursor's list comes from its server, and Claude Code's catalog is the one its latest session downloaded. **Run** stays available during a background check.
- Run steps in fresh tabs, sharing the selected worktree and optional upstream summaries.
- Track progress in Activity, pause and resume runs, answer blocked agents, cancel runs or retry failed steps.

## Install

Tested with Herdr Desktop **0.1.16** and its matching Core. Install your preferred agent CLI separately.

Workflows knows a step's agent is ready, working or finished only because the agent reports it to Herdr. Claude Code and Codex do this themselves. Cursor's CLI doesn't, so if you use Cursor, install its status hook on each machine that runs Cursor steps, from this checkout:

```sh
npm run install:cursor-hook
```

It copies `scripts/cursor-herdr-status.sh` to `~/.cursor/hooks/herdr-status.sh` and adds it to `~/.cursor/hooks.json` for three events: session start (ready), prompt submitted (working) and turn stopped (finished). Your other hooks stay, and the previous file is saved as `hooks.json.bak`. Running it again only updates its own entries. Outside Herdr the hook does nothing. Cursor sessions started afterwards report their status, in Workflows and in Herdr's sidebar. Until the hook is installed, Workflows won't run a Cursor step and says why.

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

The repository and local checkout are named `herdr-workflows`. The layout and primary mod use that exact name; supporting mods use the `herdr-workflows-` prefix. Mod commands use `herdr-workflows.<command>`, and workflow imports use `herdr-workflows-import.json` in the Herdr app home.

## Use

Workflows follows the active Herdr theme. Selected steps and their connections use the theme’s accent color. Buttons and other controls use its neutral colors.

Each agent’s sidebar row, tab and pane header share a tint drawn from the theme’s terminal palette. Switching themes updates all three together. Switch back and the agent gets its previous tint. On the first upgrade, existing agents may change color as Workflows moves them to the active palette.

Workflow tabs show the step number from Activity, the step name and the workflow name, as in `02 · Build · Release`. Retries and reruns include the attempt number. Hover over a tab to read the full title or double-click to give it your own name.

1. Open **Workflows** and create a workflow, or try the **Plan → Build → Review** starter.
2. Select each step to configure its prompt and agent. Open **Wait for other steps** and connect the prerequisites. For each connected parent, choose **Request evidence** to enter a question, **Wait only** to enforce order, or **Default** to use the step’s upstream context setting. For example, Release can ask Tests for failing test names while waiting for Build to finish.
3. Use the **Save icon**, then **Run** in your selected space and worktree. Follow progress in **Activity**.

Open **Brief for every step** under the workflow name to write the background every step needs: the outcome, branch, build and test commands, shared rules and where a plan lives. Herdr adds the brief to each step's task, so each prompt can stay with its own scope, decisions, starting files and checks. The brief is limited to 4,000 characters.

Hover over a step in Graph or List to read its prompt preview. Expand a run in **Activity** to see the preview captured for each step. To write your own summary, start the prompt with `TL;DR:` and a short sentence on the same line. Prompts without one show a short excerpt.

Open **Library** to select a saved workflow without starting a run. Switching workflows saves your edits in Library and skips the blank **Untitled workflow** with its empty **New step**. If you’ve only picked an agent, use **Save** to keep that choice.

The saved list scrolls within a bounded area, with a visible scrollbar. **New workflow** and **Duplicate** stay outside the list.

Drag the divider between the workflow map and step settings to adjust their heights. The split is remembered in both Graph and List views.

The graph opens at a readable zoom. **Links → All** is the default. Each arrow starts at a prerequisite listed under **Wait for other steps** and points to the step that waits for it. **Selected step** isolates every incoming and outgoing dependency of one step. **Order only** simplifies the diagram by hiding arrows already implied by another path. Scroll to pan or choose **Fit** to see the whole workflow.

Use the **pop-out icon beside WORKFLOW** to expand just the graph/list into the center workspace. Step settings and run controls stay in the sidebar. **Restore** switches to a floating view; **Maximize** fills the center again. Selecting a node opens its settings in the sidebar. **Dock back**, or closing Workflows, returns the map to the sidebar and shows your agents again.

Runs start up to four ready steps concurrently. A step becomes ready when all its direct prerequisites finish and their required results are captured. Saved order sets priority when more steps are ready than there are slots. A step waiting for input occupies one slot. Herdr must remain open for scheduling and the panel can be closed.

Parallel agents share the selected worktree. Give independent edits separate files and connect steps that need the same mutable files or test environment. During overlapping steps, the file list in Activity and Files only handoffs includes paths that the step reported changing and Git observed changing. A missing or invalid declaration leaves attribution unavailable when changes were observed. The saved result is still available.

When a run has queued steps, expand it in **Activity** and choose **Pause run** to hold them. Steps that have already started keep their normal timeouts and can finish saving their results. The pause survives a Desktop restart. Choose **Resume run** to launch steps whose prerequisites are ready.

A failed step, timeout or missing result also holds new launches until the issue is resolved. The step timeout starts when Herdr requests the tab. It defaults to 30 minutes and can be set from 1 to 360 minutes under **Advanced → Step timeout**. At the deadline, Herdr allows up to two minutes to save a handoff before stopping the agent. It can stop sooner once the handoff is saved. Retry includes the progress report.

Each step agent may spawn subagents when useful, The agent can use its CLI’s native tools or directly linked Core helpers on the same machine. It gathers and verifies their work and writes one combined result for the next step. Explicit solo-work instructions take precedence. For Codex, the runner enables an advertised multi-agent feature for the session and preserves explicit launcher switches. Model, speed and reasoning effort are selected independently.

Each step starts a fresh conversation. Herdr supplies its workflow and step identity, selected worktree, direct prerequisites and consumers, the workflow brief, its task, and enabled parent context. The brief and prompts must still state the actual project goal and requirements: agents do not inherit the creator's conversation. Herdr also asks every step to use its context window carefully: search before reading, read long documents by section, hand broad exploration to subagents and keep command output short. Steps that read whole plans and long logs compact sooner and lose detail. Connect each required producer directly so the consumer receives its result, or explicitly share project files.

Runs save each step's final deliverable under **Result** in Activity, including the final report of an analysis workflow. Every CLI receives a concrete result-file path outside the project. The agent writes its complete deliverable there with the runtime's attempt-specific delimiters, using a temporary file and rename, with a concise transfer summary first. A final chat reply does not replace this artifact. Expanded Result and Report text scrolls within its own pane, with Copy kept above the text. Captured results are limited to 64,000 characters. Each producer sees the evidence explicitly requested by each direct consumer, or a task preview for consumers using the **Targeted handoff** default. It can send up to 4,000 characters of relevant findings and paths to each one, enough for a planning step to give each consumer its decisions and starting files. For example, an audit can send a failing test to the implementation step and a reproduction path to the reviewer. A wait-only connection carries no handoff. A missing, malformed or null answer to an explicit request gives the consumer its question and the full result path. Joins share a 24,000-character budget for handoff details. **Files only** sends observed paths and **Off** skips the handoff. Larger requested artifacts need explicit shared-file contracts.

The runner checks that the parent’s submitted turn has finished, its direct Core helpers have settled, and the current attempt has a complete result file. A helper finishing on its own cannot release another step. Runs never scrape terminal output or depend on provider-specific chat logs. Before launch, Herdr checks that it can create and rename the result file on the agent’s host. Herdr adds the step’s result directory to Codex and Cursor with `--add-dir` and to Claude Code through the session’s `permissions.additionalDirectories` setting. A custom Claude launcher that passes a settings file uses `--add-dir` so Claude can load that file directly. Each agent uses its configured permission mode. Remote agents write to their own host's state directory; the Desktop archives the captured output locally and tracks both locations for cleanup. Timeout handoffs use the same file contract with a separate phase tag.

A missing result appears in Activity as **Result missing**. Once the agent’s completion is verified, Herdr automatically retries capture from the same attempt up to twice, waiting 5 seconds before the first retry and 15 seconds before the second. The retry count survives a restart. If both fail, automatic capture stops and the run waits for manual recovery. When the result is recovered, scheduling resumes with the original file-change evidence. **Recapture result** checks immediately and also works for older completed runs with unavailable results. Terminal excerpts remain diagnostic output, and truncation is explicit. A completed final step can be run again with **Rerun step**, using the current parent handoffs; its previous attempt's result files are retained. Earlier steps with dependents require a new run to repeat their work.

During startup, the runner rechecks readiness in the same terminal when Core confirms it withheld the prompt. A CLI can report idle while its startup screen is still drawing. The runner gives the output up to the shared 60-second delivery deadline to settle. Repeated idle-status mismatches stop after four rejections. If delivery is uncertain, the runner leaves the step for inspection.

Cancel and Retry verify that the previous agent and its child agents have stopped. A failed shutdown keeps the run halted and available to retry.

Reports live in Herdr’s application data, outside your project. Deleting a workflow also removes its agents, Activity entries, each run's whole notes folder (including files agents wrote there) and its creation request and receipt. Only a record of the deleted ID and name remains, so an editor still showing the workflow cannot save it again. A finished deletion shows no notice; progress and failures still appear.

## Create workflows with an agent

The included `herdr-workflows` skill turns a feature description into a saved workflow. To install it, copy `skills/herdr-workflows/` into your agent's skills folder: `~/.codex/skills/` (or `$CODEX_HOME/skills/`) for Codex, or `~/.claude/skills/` for Claude Code. In Codex, invoke it as `$herdr-workflows`; in Claude Code, as `/herdr-workflows`. It uses Python 3.9+ and the local `herdr-app` CLI. Keep the `herdr-workflows` layout selected.

For example, ask **“Use $herdr-workflows to create a workflow for adding Markdown export, including empty-note handling and tests.”** The agent inspects the project and shows the remaining usage it can determine before asking which agents the workflow may use. Claude Code reports through `claude -p /usage`. The helper compares Codex usage timestamps across recent sessions and accounts for resets. Cursor's remaining usage is unknown.

The skill selects a supported agent, model, speed and reasoning effort for each step. It considers task complexity, remaining usage and your preferences. It puts your agent restrictions in the brief so every step can apply them to helpers. For authorized Git operations, it orders commits, pushes and branch switches with dependencies in the shared worktree. The workflow appears in **Library** for review. Saving preserves your current draft and leaves execution to you.

For **“Use $herdr-workflows to create a workflow for analyzing user friendly-ness of the accord project”**, the skill preserves analysis scope, writes self-contained tasks and connects synthesis to its evidence producers. Independent walkthroughs can run together and save their findings in their own result files outside the project. This produces an expert review; browser observations and source evidence must remain distinct from user research or hosted validation.

The skill [keeps plans in Herdr by default](skills/herdr-workflows/SKILL.md#where-planning-decisions-belong). A step can pass its decisions directly to the steps that need them. For work that spans workflows, the skill looks for an existing project spec or plan. If future work needs a new document, it proposes a location that fits the repository and asks unless you already requested one. The assigned step writes it when you run the workflow.

Other agents can use the same [JSON input contract](skills/herdr-workflows/references/workflow-input.md). A unique request file and `herdr-workflows.create:<request-id>:<delivery-id>` command produce a correlated receipt. This avoids a shared import-file race and makes retries safe. Acceptance receipts prevent retries from overwriting edits or recreating deleted workflows. Input is bounded and validated by the mod; unknown execution fields and automatic-run options are rejected.

Request and receipt files contain the submitted definition and stay under `data/herdr-workflows/requests/` in the Herdr app home. They are separate from run notes and stay as local creation history until the workflow is deleted, which removes them. Keep pending files until their outcome is known. The helper's `--dry-run` checks the envelope, step fields, dependencies and handoff requests offline. Submission repeats those checks before writing a request. Herdr validates the definition on receipt and checks installed agent capabilities when you start a run.

## Development

No npm dependencies. Run the JavaScript and helper tests with Node.js 22.15 or newer and Python 3.9 or newer:

```sh
npm test
```

To see how much context each step of a run used in Claude Code, and what filled it, run `npm run context-report -- "<workflow name or run id>"` (the latest run by default; add `--json` for raw numbers). It reads the run from Herdr's app data and each step's transcript from Claude Code's projects folder.

With a running local Herdr Core, test the real transport with temporary simulated agents:

```sh
npm run test:core
```

This exercises request acceptance/retry, four fresh terminals, two concurrent audits that must reach each other before finishing, multiline prompt delivery, a parent that goes idle while a linked helper is still working, delayed long replies, direct-parent context and final-result persistence. It makes no model calls and leaves the native window and existing workflows alone. It removes its temporary Core terminals and prints the location of its test artifacts. The unit suite also covers blocked agents, cancellation, timeout/retry, model settings, imports and graph editing. Agent behavior requires separate forward tests of the skill and the delivered task packets.
