import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogModels, configuredModel, executionOptions, applyExecutionArgs, codexSubagentFeature, claudeEfforts, claudeCatalogModels } from '../mods/herdr-workflows/execution.js';
import { argvFor, validate } from '../mods/herdr-workflows/graph.js';

const models = catalogModels({ models: [
  { slug: 'deep', display_name: 'Deep model', visibility: 'list', supported_reasoning_levels: [{ effort: 'low', description: 'Lighter reasoning' }, { effort: 'high' }, { effort: 'ultra' }], service_tiers: [{ id: 'priority', name: 'Fast', description: 'Faster processing' }] },
  { slug: 'light', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }], additional_speed_tiers: ['fast'] },
  { slug: 'hidden', visibility: 'hide', supported_reasoning_levels: [{ effort: 'max' }] }
] });
const agent = { key: 'codex', name: 'Codex', installed: true, run: ['codex', '--no-daemon'], modelFlag: '--model', executionKind: 'codex', models, defaultModel: 'deep', fastFeature: true };

test('speed and effort options follow the selected model and installed catalog', () => {
  assert.equal(models.length, 2);
  assert.deepEqual(executionOptions(agent, 'deep').efforts.map(o => o.id), ['', 'low', 'high', 'ultra']);
  assert.deepEqual(executionOptions(agent, 'light').efforts.map(o => o.id), ['', 'low', 'high']);
  assert.deepEqual(executionOptions(agent, 'light').speeds.map(o => o.id), ['', 'default', 'priority']);
  assert.deepEqual(executionOptions(agent).efforts.map(o => o.id), ['', 'low', 'high', 'ultra']);
  assert.deepEqual(executionOptions({ ...agent, defaultModel: '' }).efforts.map(o => o.id), ['', 'low', 'high']);
  assert.deepEqual(executionOptions(agent, 'unknown-custom-model').efforts.map(o => o.id), ['']);
  assert.deepEqual(executionOptions(agent, 'unknown-custom-model').speeds.map(o => o.id), ['', 'default']);
  assert.deepEqual(executionOptions({ ...agent, fastFeature: false }, 'deep').speeds.map(o => o.id), ['', 'default']);
});

test('Default preserves existing CLI speed, reasoning and unrelated configuration', () => {
  const argv = ['codex', '-c', 'service_tier="fast"', '--config', 'model_reasoning_effort="xhigh"', '-c', 'approval_policy="on-request"'];
  assert.deepEqual(applyExecutionArgs(argv, {}, agent, 'deep'), argv);
  assert.deepEqual(applyExecutionArgs(argv, { speed: '', reasoningEffort: '' }, agent, 'deep'), argv);
});

test('explicit speed and effort replace conflicting settings using supported Codex arguments', () => {
  const argv = ['codex', '-c', 'service_tier="fast"', '--config=model_reasoning_effort="xhigh"', '-cfeatures.fast_mode=false', '-c', 'approval_policy="on-request"'];
  const fast = applyExecutionArgs(argv, { speed: 'priority', reasoningEffort: 'low' }, agent, 'deep');
  assert.deepEqual(fast, ['codex', '-c', 'approval_policy="on-request"', '--config', 'service_tier="priority"', '--config', 'features.fast_mode=true', '--config', 'model_reasoning_effort="low"']);
  assert.deepEqual(applyExecutionArgs(['codex'], { speed: 'default' }, agent, 'deep'), ['codex', '--config', 'service_tier="default"']);
  assert.deepEqual(argvFor(agent, 'light', agent, { speed: 'fast', reasoningEffort: 'high' }), ['codex', '--no-daemon', '--model', 'light', '--config', 'service_tier="priority"', '--config', 'features.fast_mode=true', '--config', 'model_reasoning_effort="high"']);
  assert.ok(argv.includes('service_tier="fast"'), 'the launcher definition remains unchanged');
});

test('unsupported model/agent tuning is rejected before a workflow launches', () => {
  assert.throws(() => applyExecutionArgs(['codex'], { reasoningEffort: 'ultra' }, agent, 'light'), /reasoning effort/);
  assert.throws(() => applyExecutionArgs(['other-cli'], { speed: 'priority' }, {}, ''), /selected speed/);
  const s = { id: 'a', name: 'Step', prompt: 'Task', agent: 'codex', model: 'light', speed: 'ultrafast', reasoningEffort: 'ultra', timeout: 30, upstream: [] };
  const errors = validate({ name: 'Workflow', steps: [s] }, [agent]).join('\n');
  assert.match(errors, /selected speed is unavailable/); assert.match(errors, /selected reasoning effort is unavailable/);
});

test('default model metadata respects explicit launcher model and avoids assuming a profile model', () => {
  const config = 'model = "deep" # default\nmodel_reasoning_effort = "high"\n[projects."/tmp"]\nmodel = "light"';
  assert.equal(configuredModel(config, ['codex']), 'deep');
  assert.equal(configuredModel(config, ['codex', '--model', 'light']), 'light');
  assert.equal(configuredModel(config, ['codex', '-p', 'other-profile']), '');
  assert.equal(configuredModel('model = \'light\'', ['codex']), 'light');
});

test('Codex enables an advertised subagent feature per launch, independently of tuning', () => {
  const old = 'multi_agent    experimental    false';
  assert.equal(codexSubagentFeature(old + '\nmulti_agent_v2     stable   false'), 'multi_agent_v2');
  assert.equal(codexSubagentFeature(old + '\nmulti_agent_v2     under development    false'), 'multi_agent');
  assert.equal(codexSubagentFeature('multi_agent removed true\nmulti_agent_v2_dynamic_tools stable true'), null);
  const cap = { ...agent, subagentFeature: 'multi_agent_v2' };
  assert.deepEqual(argvFor(agent, '', cap), [...agent.run, '--config', 'features.multi_agent_v2=true']);
  assert.deepEqual(argvFor(agent, 'deep', cap, { reasoningEffort: 'low' }),
    [...agent.run, '--model', 'deep', '--config', 'features.multi_agent_v2=true', '--config', 'model_reasoning_effort="low"']);
  for (const flags of [['--disable', 'multi_agent_v2'], ['--enable=multi_agent'], ['--config=features.multi_agent_v2=false'], ['-c=features.multi_agent_v2=false'], ['-c', 'features.multi_agent = false']]) {
    const run = [...agent.run, ...flags];
    assert.deepEqual(argvFor({ ...agent, run }, '', cap), run);
  }
  assert.deepEqual(argvFor({ key: 'other', run: ['other'] }, '', { subagentFeature: 'multi_agent_v2' }), ['other']);
});

const claudeHelp = `  --disallowedTools <tools...>          Comma or space-separated list\n  --effort <level>                      Effort level for the current session\n                                        (low, medium, high, xhigh, max)\n  --model <model>                       Model for the current session.`;
const claude = { key: 'claude', name: 'Claude Code', installed: true, run: ['claude'], modelFlag: '--model', executionKind: 'claude', efforts: claudeEfforts(claudeHelp), models: [] };

test('Claude Code effort levels come from its --effort help text', () => {
  assert.deepEqual(claudeEfforts(claudeHelp), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(claudeEfforts('  --model <model>  Model for the current session'), []);
  assert.deepEqual(executionOptions(claude, 'claude-opus-5-5').efforts.map(o => o.id), ['', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(executionOptions(claude).speeds.map(o => o.id), ['']);
});

test('Claude Code steps pass their effort with --effort, replacing a launcher effort', () => {
  assert.deepEqual(argvFor(claude, 'claude-opus-5-5', claude, { reasoningEffort: 'xhigh' }), ['claude', '--model', 'claude-opus-5-5', '--effort', 'xhigh']);
  assert.deepEqual(argvFor({ ...claude, run: ['claude', '--effort', 'low', '--verbose'] }, '', claude, { reasoningEffort: 'high' }), ['claude', '--verbose', '--effort', 'high']);
  assert.deepEqual(argvFor({ ...claude, run: ['claude', '--effort=low'] }, '', claude, { reasoningEffort: 'max' }), ['claude', '--effort', 'max']);
  assert.deepEqual(argvFor({ ...claude, run: ['claude', '--effort', 'low'] }, '', claude, {}), ['claude', '--effort', 'low']);
  assert.throws(() => argvFor(claude, '', claude, { reasoningEffort: 'ultra' }), /reasoning effort/);
  assert.throws(() => argvFor(claude, '', claude, { speed: 'priority' }), /selected speed/);
  const s = { id: 'a', name: 'Step', prompt: 'Task', agent: 'claude', model: 'claude-opus-5-5', modelMode: 'custom', speed: 'priority', reasoningEffort: 'xhigh', timeout: 30, upstream: [] };
  const errors = validate({ name: 'Workflow', steps: [s] }, [claude]).join('\n');
  assert.match(errors, /selected speed is unavailable/); assert.doesNotMatch(errors, /reasoning effort is unavailable/);
});

const claudeCatalog = { version: 2, catalog: { config: { models: [
  { id: 'claude-opus-4-6', name: 'Opus 4.6', section: 'overflow', runtime: { effort_levels: ['low', 'medium', 'high', 'max'], default_effort: 'high' } },
  { id: 'claude-opus-5-5', name: 'Opus 5.5', description: 'For complex work and everyday tasks', section: 'main', runtime: { effort_levels: ['low', 'medium', 'high', 'xhigh', 'max'], default_effort: 'medium' }, fast_mode: { type: 'toggle', options: [{ id: 'fast' }, { id: 'off' }] } },
  { id: 'claude-haiku-4-5-20251001', name: 'Haiku 4.5', section: 'overflow' },
  { name: 'No id' }
] } } };

test('Claude Code catalog models list main models first, each with its own effort levels', () => {
  const models = claudeCatalogModels(claudeCatalog);
  assert.deepEqual(models.map(m => m.id), ['claude-opus-5-5', 'claude-opus-4-6', 'claude-haiku-4-5-20251001']);
  assert.equal(models[0].name, 'Opus 5.5'); assert.equal(models[0].description, 'For complex work and everyday tasks'); assert.equal(models[0].defaultReasoning, 'medium');
  assert.deepEqual(claudeCatalogModels(null), []);
  const agent = { ...claude, models };
  assert.deepEqual(executionOptions(agent, 'claude-opus-5-5').efforts.map(o => o.id), ['', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(executionOptions(agent, 'claude-opus-4-6').efforts.map(o => o.id), ['', 'low', 'medium', 'high', 'max']);
  assert.deepEqual(executionOptions(agent, 'claude-haiku-4-5-20251001').efforts.map(o => o.id), ['']);
  assert.deepEqual(executionOptions(agent, '').efforts.map(o => o.id), ['', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(executionOptions(agent, 'some-custom-id').efforts.map(o => o.id), ['', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.throws(() => argvFor(agent, 'claude-opus-4-6', agent, { reasoningEffort: 'xhigh' }), /reasoning effort/);
  assert.deepEqual(argvFor(agent, 'claude-opus-5-5', agent, { reasoningEffort: 'xhigh' }), ['claude', '--model', 'claude-opus-5-5', '--effort', 'xhigh']);
  const s = { id: 'a', name: 'Step', prompt: 'Task', agent: 'claude', model: 'claude-opus-5-5', modelMode: 'catalog', reasoningEffort: 'xhigh', timeout: 30, upstream: [] };
  assert.deepEqual(validate({ name: 'Workflow', steps: [s] }, [agent]), []);
});

test('Claude Code offers Standard and Fast only for catalog models with fast mode, passed as a session setting', () => {
  const agent = { ...claude, models: claudeCatalogModels(claudeCatalog) };
  assert.deepEqual(executionOptions(agent, 'claude-opus-5-5').speeds.map(o => o.id), ['', 'default', 'priority']);
  assert.deepEqual(executionOptions(agent, 'claude-opus-4-6').speeds.map(o => o.id), ['']);
  assert.deepEqual(executionOptions(agent, '').speeds.map(o => o.id), ['']);
  assert.deepEqual(argvFor(agent, 'claude-opus-5-5', agent, { speed: 'priority', reasoningEffort: 'xhigh' }), ['claude', '--model', 'claude-opus-5-5', '--effort', 'xhigh', '--settings', '{"fastMode":true}']);
  assert.deepEqual(argvFor(agent, 'claude-opus-5-5', agent, { speed: 'fast' }), ['claude', '--model', 'claude-opus-5-5', '--settings', '{"fastMode":true}']);
  assert.deepEqual(argvFor(agent, 'claude-opus-5-5', agent, { speed: 'default' }), ['claude', '--model', 'claude-opus-5-5', '--settings', '{"fastMode":false}']);
  assert.deepEqual(argvFor({ ...agent, run: ['claude', '--effort', 'low'] }, 'claude-opus-5-5', agent, { speed: 'priority' }), ['claude', '--effort', 'low', '--model', 'claude-opus-5-5', '--settings', '{"fastMode":true}']);
  assert.throws(() => argvFor(agent, 'claude-opus-4-6', agent, { speed: 'priority' }), /selected speed/);
  assert.deepEqual(argvFor({ ...agent, run: ['claude', '--settings', '{"model":"x"}'] }, 'claude-opus-5-5', agent, { speed: 'priority' }), ['claude', '--settings', '{"model":"x","fastMode":true}', '--model', 'claude-opus-5-5']);
  assert.throws(() => argvFor({ ...agent, run: ['claude', '--settings', './settings.json'] }, 'claude-opus-5-5', agent, { speed: 'priority' }), /passes a --settings file/);
  assert.throws(() => argvFor({ ...agent, run: ['claude', '--settings={oops'] }, 'claude-opus-5-5', agent, { speed: 'priority' }), /not a JSON object/);
});
