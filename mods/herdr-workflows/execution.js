const effortNames = { none: "None", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Maximum", ultra: "Ultra" };
export const effortName = value => effortNames[value] ?? value;
export const speedName = value => ({ default: "Standard", standard: "Standard", priority: "Fast", fast: "Fast", ultrafast: "Ultrafast" })[value] ?? value;
export const normalizeSpeed = value => value === "fast" ? "priority" : value === "standard" ? "default" : value;

export function catalogModels(data) {
  return (data?.models ?? []).filter(m => m.visibility === "list").map(m => ({
    id: m.slug, name: m.display_name || m.slug,
    reasoningLevels: (m.supported_reasoning_levels ?? []).map(r => ({ id: r.effort, name: effortName(r.effort), description: r.description })),
    speeds: (m.service_tiers?.length ? m.service_tiers
      : (m.additional_speed_tiers ?? []).map(id => ({ id: normalizeSpeed(id), name: speedName(id), description: "Faster processing with higher usage" })))
      .map(t => ({ id: normalizeSpeed(t.id), name: t.name || speedName(t.id), description: t.description })),
    defaultReasoning: m.default_reasoning_level
  }));
}

// Best-effort display metadata only. Default selections never override CLI configuration.
export function configuredModel(text, argv = []) {
  let explicit = "";
  for (let i = 1; i < argv.length; i++) {
    if (["-m", "--model"].includes(argv[i])) explicit = argv[i + 1] || "";
    else if (/^(--model|-m)=/.test(argv[i])) explicit = argv[i].slice(argv[i].indexOf("=") + 1);
  }
  if (explicit) return explicit;
  if (argv.some(a => ["-p", "--profile", "--oss", "--local-provider"].includes(a) || a.startsWith("--profile="))) return "";
  const root = (text ?? "").split(/^\s*\[/m)[0];
  const match = root.match(/^\s*model\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')\s*(?:#.*)?$/m);
  if (!match) return "";
  try { return match[1][0] === '"' ? JSON.parse(match[1]) : match[1].slice(1, -1); } catch { return ""; }
}

export function executionOptions(agent, model = "") {
  const defaults = {
    speeds: [{ id: "", name: "Default speed", description: "Use your agent’s configured speed" }],
    efforts: [{ id: "", name: "Default effort", description: "Use your agent’s configured reasoning effort" }]
  };
  // Claude Code takes `--effort <level>`, and speed as the `fastMode` setting.
  // A catalog model offers its own levels and, if it has fast mode, Standard
  // and Fast. Default or a custom ID offers the CLI's efforts and no speeds.
  if (agent?.executionKind === "claude") {
    const selected = model && (agent.models ?? []).find(m => m.id === model);
    const efforts = selected ? selected.reasoningLevels ?? [] : (agent.efforts ?? []).map(id => ({ id, name: effortName(id) }));
    return { speeds: [...defaults.speeds, ...(selected?.speeds ?? [])], efforts: [...defaults.efforts, ...efforts.map(o => ({ ...o, description: `claude --effort ${o.id}` }))] };
  }
  if (agent?.executionKind === "cursor") {
    const selected = model && (agent.models ?? []).find(m => m.id === model);
    if (!selected) return defaults;
    const fallback = selected.defaultReasoning ? `Cursor's default for this model: ${effortName(selected.defaultReasoning)}` : "Cursor's default for this model";
    return { speeds: [...defaults.speeds, ...selected.speeds], efforts: [{ ...defaults.efforts[0], description: fallback }, ...selected.reasoningLevels] };
  }
  if (agent?.executionKind !== "codex") return defaults;
  const models = agent.models ?? [];
  const selected = models.find(m => m.id === (model || agent.defaultModel));
  const common = key => models.length ? (models[0][key] ?? []).filter(o => models.every(m => (m[key] ?? []).some(x => x.id === o.id))) : [];
  // An unknown custom model gets no speculative performance options.
  const efforts = selected?.reasoningLevels ?? (model ? [] : common("reasoningLevels"));
  const speeds = selected?.speeds ?? (model ? [] : common("speeds"));
  return {
    speeds: [...defaults.speeds, { id: "default", name: "Standard", description: "Use standard processing" },
      ...speeds.filter(t => t.id !== "default" && (t.id !== "priority" || agent.fastFeature) && (t.id !== "ultrafast" || agent.ultrafastFeature))],
    efforts: [...defaults.efforts, ...efforts]
  };
}

// Claude Code's cached catalog (`~/.claude/cache/model-catalog/*-cc.json`):
// main models first, then older ones, each with the efforts it accepts and,
// when it offers fast mode, Standard and Fast speeds.
export function claudeCatalogModels(data) {
  const models = (data?.catalog?.config?.models ?? []).filter(m => typeof m?.id === "string" && m.id);
  const rank = m => m.section === "main" ? 0 : 1;
  return [...models].sort((a, b) => rank(a) - rank(b)).map(m => ({
    id: m.id, name: m.name || m.id, ...(m.description ? { description: m.description } : {}),
    reasoningLevels: (m.runtime?.effort_levels ?? []).map(id => ({ id, name: effortName(id) })),
    speeds: (m.fast_mode?.options ?? []).some(o => o?.id === "fast") ? [
      { id: "default", name: "Standard", description: "Fast mode off for this session" },
      { id: "priority", name: "Fast", description: "Fast mode on for this session, at a higher cost per token" }
    ] : [],
    defaultReasoning: m.runtime?.default_effort
  }));
}

// Cursor lists every variant as its own ID: `claude-opus-5-5-xhigh-fast -
// Claude Opus 5.5 1M Extra High Fast`. Group the variants into one model with
// its efforts and, when it has Fast variants, Standard and Fast speeds, and
// keep the exact ID of each combination to launch.
const CURSOR_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
const CURSOR_VARIANT = /^(.+?)-(extra-high|none|minimal|low|medium|high|xhigh|max)(-thinking)?$/;
const EFFORT_WORDS = /\s*\b(?:None|Minimal|Low|Medium|Extra High|High|Max)\b/g;
const variantKey = (effort, fast) => `${effort}|${fast ? "fast" : ""}`;
export function cursorModels(text) {
  const groups = new Map();
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const match = line.match(/^\s*(\S+)\s+-\s+(.+?)\s*$/);
    if (!match) continue;
    // Cursor marks its default and the current model after the name, e.g. "Auto (default)".
    const id = match[1], name = match[2].replace(/[\u200b-\u200f\u2060\ufeff]/g, "").replace(/\s*\((?:current|default)(?:,\s*(?:current|default))?\)$/, "").trim();
    const fast = id.endsWith("-fast"), unsuffixed = fast ? id.slice(0, -5) : id;
    const parts = unsuffixed.match(CURSOR_VARIANT);
    const base = parts ? parts[1] + (parts[3] ?? "") : unsuffixed;
    const effort = !parts ? "" : parts[2] === "extra-high" ? "xhigh" : parts[2];
    if (!groups.has(base)) groups.set(base, []);
    groups.get(base).push({ id, name, effort, fast });
  }
  return [...groups].map(([base, variants]) => {
    const plain = variants.filter(v => !v.fast);
    // Cursor names its default variant without an effort, as in "Claude Opus 5.5 1M".
    const fallback = plain.find(v => !v.name.replace(/\s+Fast$/, "").match(EFFORT_WORDS))
      ?? plain.find(v => !v.effort) ?? plain.find(v => v.effort === "medium") ?? plain[0] ?? variants[0];
    const efforts = CURSOR_EFFORTS.filter(effort => variants.some(v => v.effort === effort));
    return {
      id: base, name: variants[0].name.replace(/\s+Fast$/, "").replace(EFFORT_WORDS, "").replace(/\s+/g, " ").trim(),
      reasoningLevels: efforts.map(id => ({ id, name: effortName(id) })),
      speeds: variants.some(v => v.fast) ? [
        { id: "default", name: "Standard", description: "Cursor's standard variant" },
        { id: "priority", name: "Fast", description: "Cursor's fast variant, at a higher cost" }
      ] : [],
      defaultReasoning: fallback.effort,
      variants: Object.fromEntries(variants.map(v => [variantKey(v.effort, v.fast), v.id]))
    };
  });
}
// The listed ID for a step's Cursor model, effort and speed. A model outside
// the list (Default or a custom ID) passes through; a missing combination is null.
export function cursorModelId(agent, model, tuning = {}) {
  const selected = model && (agent?.models ?? []).find(m => m.id === model);
  if (!selected?.variants) return model;
  const effort = tuning.reasoningEffort || selected.defaultReasoning;
  return selected.variants[variantKey(effort, normalizeSpeed(tuning.speed || "") === "priority")] ?? null;
}

// Levels from `claude --help`: "--effort <level> ... (low, medium, high, xhigh, max)".
export function claudeEfforts(help) {
  const match = (help ?? "").match(/--effort\s+<level>[\s\S]{0,300}?\(([a-z]+(?:\s*,\s*[a-z]+)*)\)/i);
  return match ? match[1].split(",").map(level => level.trim().toLowerCase()).filter(Boolean) : [];
}

const subagentFeatures = ["multi_agent_v2", "multi_agent"];
export function codexSubagentFeature(list) {
  const available = new Set(list.split(/\r?\n/).map(line => line.trim().match(/^(\S+)\s+(?:stable|experimental|beta|deprecated)\s+(?:true|false)$/)?.[1]));
  return subagentFeatures.find(feature => available.has(feature)) ?? null;
}

function launcherSetsSubagents(argv) {
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    const feature = ["--enable", "--disable"].includes(arg) ? argv[i + 1] : arg.match(/^--(?:enable|disable)=(.+)$/)?.[1];
    const config = ["--config", "-c"].includes(arg) ? argv[i + 1] : arg.match(/^(?:--config=|-c=?)(.+)$/)?.[1];
    if (subagentFeatures.includes(feature) || /^features\.(?:multi_agent_v2|multi_agent)\s*=/.test(config ?? "")) return true;
  }
  return false;
}

// Claude Code reads one `--settings` value per session. Merge into inline JSON
// with `update`, which returns its argument unchanged when nothing is needed.
// A settings file stays with Claude: return null rather than copy its contents.
export function claudeSettingsArgs(argv, update) {
  const index = argv.findLastIndex(arg => arg === "--settings" || arg.startsWith("--settings="));
  const separate = argv[index] === "--settings";
  const input = index < 0 ? "{}" : separate ? argv[index + 1] : argv[index].slice("--settings=".length);
  if (typeof input !== "string" || !input.trimStart().startsWith("{")) return null;
  let settings;
  try { settings = JSON.parse(input); } catch { settings = null; }
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new Error("The Claude Code launch command passes --settings that is not a JSON object. Fix it in programs.json, then run again.");
  }
  const next = update(settings);
  if (next === settings && index >= 0) return argv;
  const value = JSON.stringify(next);
  if (index < 0) return [...argv, "--settings", value];
  return [...argv.slice(0, index), "--settings", value, ...argv.slice(index + (separate ? 2 : 1))];
}

export function applyExecutionArgs(argv, tuning, agent, model) {
  const speed = normalizeSpeed(tuning?.speed || ""), effort = tuning?.reasoningEffort || "";
  if (agent?.executionKind === "codex" && subagentFeatures.includes(agent.subagentFeature) && !launcherSetsSubagents(argv)) {
    argv = [...argv, "--config", `features.${agent.subagentFeature}=true`];
  }
  if (agent?.executionKind === "cursor") return cursorArgs(argv, tuning, agent, model);
  if (!speed && !effort) return argv;
  const options = executionOptions(agent, model);
  if (!options.speeds.some(o => o.id === speed)) throw new Error("This model or agent does not support the selected speed. Choose Default speed or another model.");
  if (!options.efforts.some(o => o.id === effort)) throw new Error("This model or agent does not support the selected reasoning effort. Choose Default effort or another model.");
  if (agent?.executionKind === "claude") {
    // The step's effort replaces any `--effort` already in the launch command.
    let result = effort ? argv.filter((arg, i) => arg !== "--effort" && argv[i - 1] !== "--effort" && !arg.startsWith("--effort=")) : [...argv];
    if (effort) result.push("--effort", effort);
    if (speed) {
      // `--settings` applies to this session only and is never saved.
      const merged = claudeSettingsArgs(result, settings => ({ ...settings, fastMode: speed === "priority" }));
      if (!merged) throw new Error("This agent’s launch command passes a --settings file. Choose Default speed, or pass its settings as inline JSON.");
      result = merged;
    }
    return result;
  }
  const result = [...argv];
  const set = (key, value) => {
    // Replace only the chosen setting; preserve other launcher configuration.
    for (let i = result.length - 1; i >= 1; i--) {
      if (["-c", "--config"].includes(result[i]) && result[i + 1]?.split("=")[0].trim() === key) result.splice(i, 2);
      else if (result[i].startsWith("--config=") && result[i].slice(9).split("=")[0].trim() === key) result.splice(i, 1);
      else if (/^-c[^-]/.test(result[i]) && result[i].slice(2).split("=")[0].trim() === key) result.splice(i, 1);
    }
    result.push("--config", `${key}=${JSON.stringify(value)}`);
  };
  if (speed) {
    set("service_tier", speed);
    if (speed === "priority") set("features.fast_mode", true);
    if (speed === "ultrafast") set("features.ultrafast_mode", true);
  }
  if (effort) set("model_reasoning_effort", effort);
  return result;
}

// Cursor takes effort and speed as part of the model ID, so a listed model is
// always launched as the exact variant, even with Default effort and speed.
// Herdr learns an agent's status only from the agent; Cursor reports it through
// the hook that scripts/install-cursor-hook.mjs installs.
export const CURSOR_HOOK_MISSING = "Cursor can’t tell Herdr when it’s ready or done until its status hook is installed: run `npm run install:cursor-hook` in the herdr-workflows checkout on this machine, then refresh agents.";

// A step runs in a folder Cursor may not have opened before; --trust skips
// its trust prompt, which would otherwise stop the step before its prompt.
function cursorArgs(launch, tuning, agent, model) {
  const argv = launch.includes("--trust") ? launch : [...launch, "--trust"];
  const selected = model && (agent.models ?? []).find(m => m.id === model);
  if (!selected) {
    if (tuning?.speed || tuning?.reasoningEffort) throw new Error("Choose a listed Cursor model to set its speed or reasoning effort.");
    return argv;
  }
  const id = cursorModelId(agent, model, tuning);
  if (!id) throw new Error(`Cursor doesn't list ${selected.name} with this reasoning effort and speed. Choose another combination.`);
  const index = argv.lastIndexOf("--model");
  return index < 0 ? [...argv, "--model", id] : [...argv.slice(0, index + 1), id, ...argv.slice(index + 2)];
}

export const tuningSummary = s => [s.speed ? speedName(s.speed) : "", s.reasoningEffort ? `${effortName(s.reasoningEffort)} reasoning` : ""].filter(Boolean).join(" · ");
