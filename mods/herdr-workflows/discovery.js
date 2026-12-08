import { exec, shared, setShared, knownAgents, readTextFile, home } from "herdr";
import { catalogModels, configuredModel, codexSubagentFeature, claudeEfforts, claudeCatalogModels } from "./execution.js";
import { CAPS } from "./keys.js";
import { message, parseJson } from "./core.js";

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
      if (agent.key === "codex" || /(^|[\\/])codex(?:\.exe)?$/.test(agent.run[0])) {
        const cache = await readTextFile(machine ? ".codex/models_cache.json" : `${home()}/.codex/models_cache.json`, { on: machine });
        cap.models = catalogModels(parseJson(cache));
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
        cap.note = "Models from the installed Codex CLI’s cached catalog. Refresh in Codex if needed.";
      } else if (/--list-models/.test(text)) {
        const models = await exec(agent.run[0], ["--list-models"], { on: machine, timeout: 15000 });
        if (models.code === 0) {
          try {
            const data = JSON.parse(models.stdout);
            cap.models = (Array.isArray(data) ? data : data.models ?? []).map(m => typeof m === "string" ? { id: m, name: m } : { id: m.id, name: m.name || m.id }).filter(m => m.id);
          } catch { cap.note = "CLI catalog is not machine-readable. Use Default model or a custom ID."; }
        }
      }
      if (agent.run[0].split(/[\\/]/).pop().replace(/\.exe$/, "") === "claude") {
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
