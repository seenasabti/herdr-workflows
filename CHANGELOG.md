# Changelog

The version is in `mods/herdr-workflows/mod.json`, and `package.json` matches it. Changes before 1.17.0 are in the Git history.

## Unreleased

### Added

- Cursor is a full agent option. Its models, reasoning efforts and Fast variants appear in the Model, Reasoning effort and Speed pickers, and a step launches the exact listed variant. A Cursor step can write its result file, through `--add-dir`, and skips Cursor's trust prompt with `--trust`.
- `npm run install:cursor-hook` installs a Cursor hook that reports Cursor's status to Herdr (ready, working, finished), as Claude Code and Codex do themselves. Workflows needs it to know when a Cursor step is ready and done, so it refuses Cursor steps until it is installed.
- Model lists stay current: Workflows rediscovers agents every 10 minutes while open and when you open the Agent or Model list after a minute. Codex's catalog comes from `codex debug models`, which refreshes it, instead of its cache file. A background check no longer disables **Run**.
- A workflow **brief**: background every step needs, written once under the workflow name and added to each step's task. The skill helper and import accept it; it is limited to 4,000 characters.
- `npm run context-report` shows, for each step of a run, Claude Code's context at the first turn, its peak, how often it compacted and what filled it.
- The skill helper checks step fields, dependencies and handoff requests before submission. Its `--dry-run` performs the same checks offline and gives advice on long prompts, a long brief, repeated text and instructions to read a whole document.

### Changed

- The workflow skill carries agent restrictions into helper instructions and orders Git operations that share a branch or index.
- The workflow skill keeps plans in Herdr by default. For decisions that outlast a run, it reuses project documentation and asks before adding a new plan unless you already requested one.
- Selected steps and connections now use the active Herdr theme’s accent. Agent rows, tabs and pane headers use matching tints from its terminal palette, with text contrast adjusted for light and dark backgrounds.
- Workflow tabs now start with the step number and name so parallel agents are easy to tell apart. Hover to read the full title. Existing tabs keep any name you gave them.
- Every step is asked to use its context carefully: search before reading, read ranges and document sections rather than whole files, hand broad exploration to subagents, keep command output short, and not re-read instruction files its CLI already loaded. Steps in a measured run spent about 70% of their context before the first compaction on whole documents and broad source reads.
- A handoff note to a consumer can hold 4,000 characters, up from 1,800, so a planning step can give each consumer its decisions and starting files.
- The `herdr-workflows` skill writes the shared background into the brief and keeps step prompts to each step's scope, binding decisions, starting files and checks. It cites long documents by section, sizes steps by what they must read, and has a plan or audit step hand each consumer a map of the code.
- The skill asks which installed agents a workflow may use, then gives each step the best model for its job among those agents, comparing across agents. Its report lists each step's agent.
- The skill checks each installed agent's remaining usage with `scripts/agent_usage.py` and shows it when asking which agents a workflow may use. From 75% of a limit, it moves heavy steps to another allowed agent that offers the same model, such as a Claude model through Cursor. From 90%, it keeps only the steps no other allowed agent can do well. Claude Code's figures come live from `claude -p /usage`, which doesn't call the model; Codex's come from its latest session that recorded them. Cursor reports no usage.

- Result files are the only way a step's result is captured. Runs started before file results existed, and settings from before the `herdr-workflows` rename, are no longer read.
- Run history keeps a step's result metadata, not its text. Activity reads an archived result from Herdr's app data when you open it. On a typical history this makes the saved run state about 70% smaller, so each update re-renders less.
- Run ownership renews in its own small state key instead of rewriting the run history every two seconds.
- The **Plan → Build → Review** starter passes each step's result to the steps that wait for it, instead of writing `WORKFLOW_PLAN.md` and `WORKFLOW_RESULT.md` into your project. Review waits for Plan directly as well as Build.
- Claude Code steps merge Herdr's settings, such as fast mode and the result folder, into the launch command's inline `--settings` JSON.

### Fixed

- The usage helper compares Codex readings by event time across recent sessions, clears expired limit flags and keeps other agents' results when one check fails.
- Switching workflows no longer adds the editor’s blank one-step draft to Library, including after a deletion. A draft with just a brief is now kept.
- Long Agent, Model, Speed and Effort lists scroll. Their rows no longer shrink to fit a maximum height, which left nothing to scroll. A list opens at the selected option, and the arrow, Page Up/Down, Home and End keys keep the highlighted option in view.
- A launch error whose message mentions "blocked" no longer marks the step **Needs input**. Only a CLI that Core reports as blocked does.
- A cycle elsewhere in the workflow no longer disables every connection in **Wait for other steps**. Only connections that would close a cycle are disabled.
- Cancelling a step clears its saved Git baseline.

### Development

- The runner and the panel are split into modules by concern. `status.js` defines every step status once.
- Tests load one shared setup (`tests/setup.js`) for the Herdr and GPUI stubs.
- `npm run sync:colors` copies the agents mod's `colors.js` to the other two companion mods. `npm run upstream-diff` shows how each companion mod differs from the Herdr built-in it was cloned from.
