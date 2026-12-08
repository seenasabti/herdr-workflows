# Changelog

The version is in `mods/herdr-workflows/mod.json`, and `package.json` matches it. Changes before 1.17.0 are in the Git history.

## Unreleased

### Added

- A workflow **brief**: background every step needs, written once under the workflow name and added to each step's task. The skill helper and import accept it; it is limited to 4,000 characters.
- `npm run context-report` shows, for each step of a run, Claude Code's context at the first turn, its peak, how often it compacted and what filled it.
- The skill helper's `--dry-run` gives advice on long prompts, a long brief, text repeated across prompts and instructions to read a whole document.

### Changed

- Every step is asked to use its context carefully: search before reading, read ranges and document sections rather than whole files, hand broad exploration to subagents, keep command output short, and not re-read instruction files its CLI already loaded. Steps in a measured run spent about 70% of their context before the first compaction on whole documents and broad source reads.
- A handoff note to a consumer can hold 4,000 characters, up from 1,800, so a planning step can give each consumer its decisions and starting files.
- The `herdr-workflows` skill writes the shared background into the brief and keeps step prompts to each step's scope, binding decisions, starting files and checks. It cites long documents by section, sizes steps by what they must read, and has a plan or audit step hand each consumer a map of the code.

- Result files are the only way a step's result is captured. Runs started before file results existed, and settings from before the `herdr-workflows` rename, are no longer read.
- Run history keeps a step's result metadata, not its text. Activity reads an archived result from Herdr's app data when you open it. On a typical history this makes the saved run state about 70% smaller, so each update re-renders less.
- Run ownership renews in its own small state key instead of rewriting the run history every two seconds.
- The **Plan → Build → Review** starter passes each step's result to the steps that wait for it, instead of writing `WORKFLOW_PLAN.md` and `WORKFLOW_RESULT.md` into your project. Review waits for Plan directly as well as Build.
- Claude Code steps merge Herdr's settings, such as fast mode and the result folder, into the launch command's inline `--settings` JSON.

### Fixed

- A launch error whose message mentions "blocked" no longer marks the step **Needs input**. Only a CLI that Core reports as blocked does.
- A cycle elsewhere in the workflow no longer disables every connection in **Wait for other steps**. Only connections that would close a cycle are disabled.
- Cancelling a step clears its saved Git baseline.

### Development

- The runner and the panel are split into modules by concern. `status.js` defines every step status once.
- Tests load one shared setup (`tests/setup.js`) for the Herdr and GPUI stubs.
- `npm run sync:colors` copies the agents mod's `colors.js` to the other two companion mods. `npm run upstream-diff` shows how each companion mod differs from the Herdr built-in it was cloned from.
