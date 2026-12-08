import { exec, shared, setShared, knownAgents, readTextFile, home } from "herdr";
import { catalogModels, configuredModel, codexSubagentFeature, claudeEfforts, claudeCatalogModels, cursorModels, CURSOR_HOOK_MISSING } from "./execution.js";
import { CAPS } from "./keys.js";
import { message, parseJson } from "./core.js";

// How old discovered agents and models may get: in the background, and when
// you open the agent or model list.
export const AGENTS_MAX_AGE = 10 * 60 * 1000;
export const PICKER_MAX_AGE = 60 * 1000;

// Whether Cursor's hooks include the Herdr status reporter on each event it
// needs (scripts/install-cursor-hook.mjs). Without it Cursor never reports
// being ready or done, so Workflows can't run it.
const CURSOR_HOOK_EVENTS = ["sessionStart", "beforeSubmitPrompt", "stop"];
export function cursorStatusHook(text) {
  const hooks = parseJson(text)?.hooks;
  return CURSOR_HOOK_EVENTS.every(event => Array.isArray(hooks?.[event]) && hooks[event].some(h => String(h?.command ?? "").includes("herdr-status.sh")));
}

// The newest Claude Code model catalog for the signed-in account, if any.
const CLAUDE_CATALOG = `f=$(ls -t "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"/cache/model-catalog/*-cc.json 2>/dev/null | head -n 1); if [ -n "$f" ]; then cat -- "$f"; fi`;
export async function discover(machine) {
  const agents = await knownAgents({ on: machine });
  const result = [];
  for (const agent of agents.filter(a => a.installed)) {
    const cap = { ...agent, modelFlag: null, models: [], note: "Default model uses your CLI configuration." };
    try {
      const help = await exec(agent.run[0], [...agent.run.slice(1), "--help"], { on: machine, timeout: 12000 });
      const text = help.stdout + help.stderr;
      if (/--model(?:\s|[=<])/.test(text)) cap.modelFlag = "--model";
      const executable = agent.run[0].split(/[\\/]/).pop().replace(/\.exe$/, "");
      if (agent.key === "codex" || executable === "codex") {
        // `codex debug models` refreshes the catalog the way Codex does, so a
        // new model appears without opening Codex first. Its cache is the fallback.
        const live = await exec(agent.run[0], [...agent.run.slice(1), "debug", "models"], { on: machine, timeout: 20000 });
        cap.models = live.code === 0 ? catalogModels(parseJson(live.stdout)) : [];
        if (!cap.models.length) {
          const cache = await readTextFile(machine ? ".codex/models_cache.json" : `${home()}/.codex/models_cache.json`, { on: machine });
          cap.models = catalogModels(parseJson(cache));
        }
        if (/--config(?:\s|[=<])/.test(text)) {
          cap.executionKind = "codex";
          const config = await readTextFile(machine ? ".codex/config.toml" : `${home()}/.codex/config.toml`, { on: machine });
          cap.defaultModel = configuredModel(config, agent.run);
          const features = await exec(agent.run[0], [...agent.run.slice(1), "features", "list"], { on: machine, timeout: 12000 });
          if (features.code === 0) {
            cap.fastFeature = /^fast_mode\s/m.test(features.stdout);
            cap.ultrafastFeature = /^ultrafast_mode\s/m.test(features.stdout);
            cap.subagentFeature = codexSubagentFeature(features.stdout);
          }
        }
        cap.note = "Models from Codex’s catalog, refreshed when Workflows checks agents.";
      } else if (agent.key === "cursor" || executable === "cursor-agent") {
        // Cursor's list comes from its server each time, so it is never stale.
        cap.executionKind = "cursor";
        const list = await exec(agent.run[0], [...agent.run.slice(1), "--list-models"], { on: machine, timeout: 20000 });
        cap.models = list.code === 0 ? cursorModels(list.stdout) : [];
        cap.statusHook = cursorStatusHook(await readTextFile(machine ? ".cursor/hooks.json" : `${home()}/.cursor/hooks.json`, { on: machine }));
        cap.note = !cap.statusHook ? CURSOR_HOOK_MISSING
          : cap.models.length ? "Models from Cursor’s current list. Reasoning effort and speed pick the matching variant."
          : "Cursor did not list its models. Use Default model or a custom ID.";
      } else if (/--list-models/.test(text)) {
        const models = await exec(agent.run[0], ["--list-models"], { on: machine, timeout: 15000 });
        if (models.code === 0) {
          try {
            const data = JSON.parse(models.stdout);
            cap.models = (Array.isArray(data) ? data : data.models ?? []).map(m => typeof m === "string" ? { id: m, name: m } : { id: m.id, name: m.name || m.id }).filter(m => m.id);
          } catch { cap.note = "CLI catalog is not machine-readable. Use Default model or a custom ID."; }
        }
      }
      if (executable === "claude") {
        const efforts = claudeEfforts(text);
        if (efforts.length) { cap.executionKind = "claude"; cap.efforts = efforts; }
        const catalog = await exec("sh", ["-c", CLAUDE_CATALOG], { on: machine, timeout: 12000 });
        cap.models = catalog.code === 0 ? claudeCatalogModels(parseJson(catalog.stdout)) : [];
        if (cap.models.length) cap.note = "Models from Claude Code’s cached catalog. Open Claude Code to refresh it.";
      }
      if (!cap.modelFlag) cap.note = "This CLI did not advertise --model. Only Default model can be passed safely.";
    } catch (e) { cap.note = `Could not verify model options: ${message(e)}. Default model is available.`; }
    result.push(cap);
  }
  setShared(CAPS, { ...(shared(CAPS) ?? {}), [machine ?? ""]: result });
  return result;
}
