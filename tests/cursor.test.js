import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
const { reset, setKnownAgents, files } = await import('./herdr-stub.js');
const { cursorModels, cursorModelId, executionOptions } = await import('../mods/herdr-workflows/execution.js');
const { argvFor, validate } = await import('../mods/herdr-workflows/graph.js');
const { discover, cursorStatusHook } = await import('../mods/herdr-workflows/discovery.js');
const { resultFileLocation, prepareResultFile } = await import('../mods/herdr-workflows/result-file.js');

// The shape of `agent --list-models`, including its irregular IDs.
const LIST = `Available models

auto - Auto (default)
gpt-5.3-codex-low - Codex 5.3 Low
gpt-5.3-codex - Codex 5.3
gpt-5.3-codex-high-fast - Codex 5.3 High Fast
claude-opus-5-5-low - Claude Opus 5.5 1M Low (current)
claude-opus-5-5-medium - Claude Opus 5.5 1M
claude-opus-5-5-xhigh - Claude Opus 5.5 1M Extra High
claude-opus-5-5-xhigh-fast - Claude Opus 5.5 1M Extra High Fast
gpt-5.5-none - GPT-5.5 1M None
gpt-5.5-extra-high - GPT-5.5 1M Extra High
claude-4.6-opus-high-thinking - Claude Opus 4.6 1M Thinking
claude-4.6-opus-max-thinking - Claude Opus 4.6 1M Max Thinking
grok-4.7-low - Grok 4.7 Low
grok-4.7-medium-fast - Grok 4.7 Medium Fast​​
grok-4.7-medium - Grok 4.7 Medium
`;
const models = cursorModels(LIST);
const agent = { key: 'cursor', name: 'Cursor', installed: true, run: ['agent'], modelFlag: '--model', executionKind: 'cursor', models, statusHook: true };
const byId = Object.fromEntries(models.map(m => [m.id, m]));

test('Cursor variants group into models with their efforts, Fast and default', () => {
  assert.deepEqual(models.map(m => m.id), ['auto', 'gpt-5.3-codex', 'claude-opus-5-5', 'gpt-5.5', 'claude-4.6-opus-thinking', 'grok-4.7']);
  const opus = byId['claude-opus-5-5'];
  assert.equal(opus.name, 'Claude Opus 5.5 1M');
  assert.deepEqual(opus.reasoningLevels.map(l => [l.id, l.name]), [['low', 'Low'], ['medium', 'Medium'], ['xhigh', 'Extra high']]);
  assert.equal(opus.defaultReasoning, 'medium', 'the variant named without an effort is the default');
  assert.deepEqual(opus.speeds.map(s => s.id), ['default', 'priority']);
  assert.equal(byId['gpt-5.3-codex'].defaultReasoning, '', 'a plain ID is the default variant');
  assert.deepEqual(byId['gpt-5.5'].reasoningLevels.map(l => l.id), ['none', 'xhigh'], '-extra-high is xhigh');
  assert.deepEqual(byId['claude-4.6-opus-thinking'].reasoningLevels.map(l => l.id), ['high', 'max'], 'an effort before -thinking');
  assert.equal(byId['claude-4.6-opus-thinking'].name, 'Claude Opus 4.6 1M Thinking');
  assert.equal(byId['grok-4.7'].name, 'Grok 4.7');
  assert.equal(byId['grok-4.7'].defaultReasoning, 'medium', 'with every variant named by effort, medium is the default');
  assert.deepEqual(byId.auto.speeds, []);
  assert.equal(byId.auto.name, 'Auto', 'without the (default) marker');
  const listed = LIST.split('\n').filter(line => line.includes(' - ')).map(line => line.split(' - ')[0]);
  assert.deepEqual(models.flatMap(m => Object.values(m.variants)).sort(), listed.sort(), 'every listed ID stays reachable');
});

test('a Cursor model offers its own efforts and speeds, and resolves to the exact listed ID', () => {
  const options = executionOptions(agent, 'claude-opus-5-5');
  assert.deepEqual(options.efforts.map(o => o.id), ['', 'low', 'medium', 'xhigh']);
  assert.match(options.efforts[0].description, /Cursor's default for this model: Medium/);
  assert.deepEqual(options.speeds.map(o => o.id), ['', 'default', 'priority']);
  assert.deepEqual(executionOptions(agent, 'my-custom-model').efforts.map(o => o.id), ['']);
  assert.equal(cursorModelId(agent, 'claude-opus-5-5', {}), 'claude-opus-5-5-medium');
  assert.equal(cursorModelId(agent, 'claude-opus-5-5', { reasoningEffort: 'xhigh', speed: 'priority' }), 'claude-opus-5-5-xhigh-fast');
  assert.equal(cursorModelId(agent, 'claude-opus-5-5', { reasoningEffort: 'low', speed: 'priority' }), null);
  assert.equal(cursorModelId(agent, 'my-custom-model', {}), 'my-custom-model');
});

test('a Cursor launch trusts the step folder and passes the listed variant as its only model', () => {
  assert.deepEqual(argvFor(agent, 'claude-opus-5-5', agent, {}), ['agent', '--model', 'claude-opus-5-5-medium', '--trust']);
  assert.deepEqual(argvFor(agent, 'claude-opus-5-5', agent, { reasoningEffort: 'xhigh', speed: 'priority' }), ['agent', '--model', 'claude-opus-5-5-xhigh-fast', '--trust']);
  const configured = { ...agent, run: ['agent', '--model', 'auto', '--force'] };
  assert.deepEqual(argvFor(configured, 'gpt-5.5', configured, { reasoningEffort: 'xhigh' }), ['agent', '--force', '--model', 'gpt-5.5-extra-high', '--trust']);
  assert.deepEqual(argvFor(agent, 'my-custom-model', agent, {}), ['agent', '--model', 'my-custom-model', '--trust']);
  assert.deepEqual(argvFor(agent, '', agent, {}), ['agent', '--trust']);
  assert.deepEqual(argvFor({ ...agent, run: ['agent', '--trust'] }, '', agent, {}), ['agent', '--trust'], 'never twice');
  assert.throws(() => argvFor(agent, 'claude-opus-5-5', agent, { reasoningEffort: 'low', speed: 'priority' }), /doesn't list Claude Opus 5.5 1M with this reasoning effort and speed/);
  assert.throws(() => argvFor(agent, 'my-custom-model', agent, { reasoningEffort: 'high' }), /Choose a listed Cursor model/);
  const step = { id: 'a', name: 'Build', prompt: 'Build it.', agent: 'cursor', model: 'claude-opus-5-5', modelMode: 'catalog', reasoningEffort: 'low', speed: 'priority', upstream: [], timeout: 30 };
  assert.ok(validate({ name: 'W', steps: [step] }, [agent]).some(e => /Cursor doesn’t list this model/.test(e)));
  assert.deepEqual(validate({ name: 'W', steps: [{ ...step, reasoningEffort: 'xhigh' }] }, [agent]), []);
  assert.ok(validate({ name: 'W', steps: [{ ...step, reasoningEffort: 'xhigh' }] }, [{ ...agent, statusHook: false }]).some(e => /status hook is installed: run `npm run install:cursor-hook`/.test(e)),
    'without its status hook Cursor never reports ready, so the step cannot run');
});

test('discovery reads Cursor’s current model list through its launcher and checks its status hook', async () => {
  const calls = [];
  const installed = JSON.stringify({ version: 1, hooks: Object.fromEntries(['sessionStart', 'beforeSubmitPrompt', 'stop'].map(e => [e, [{ command: "'/test/.cursor/hooks/herdr-status.sh' idle" }]])) });
  reset(async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (args.at(-1) === '--help') return { code: 0, stdout: '  --model <model>   Model to use\n  --list-models   List available models and exit', stderr: '' };
    if (args.at(-1) === '--list-models') return { code: 0, stdout: LIST, stderr: '' };
    assert.fail(`Unexpected command ${cmd} ${args.join(' ')}`);
  });
  files.set('/test/.cursor/hooks.json', installed);
  setKnownAgents([{ key: 'cursor', name: 'Cursor', run: ['agent', '--trust'], installed: true }]);
  const [cap] = await discover(null);
  assert.equal(cap.statusHook, true);
  assert.deepEqual(calls.at(-1), ['agent', '--trust', '--list-models']);
  assert.equal(cap.executionKind, 'cursor');
  assert.deepEqual(cap.models.map(m => m.id), models.map(m => m.id));
  assert.match(cap.note, /Cursor’s current list/);

  reset(async (cmd, args) => args.at(-1) === '--help' ? { code: 0, stdout: '  --model <model>', stderr: '' } : { code: 1, stdout: '', stderr: 'Not logged in' });
  setKnownAgents([{ key: 'cursor', name: 'Cursor', run: ['agent'], installed: true }]);
  const [offline] = await discover(null);
  assert.equal(offline.executionKind, 'cursor', 'still launched as Cursor, with --trust');
  assert.deepEqual(offline.models, []);
  assert.equal(offline.statusHook, false);
  assert.match(offline.note, /npm run install:cursor-hook/, 'the missing hook is the first thing to fix');

  assert.equal(cursorStatusHook(installed), true);
  assert.equal(cursorStatusHook(JSON.stringify({ hooks: { sessionStart: [{ command: 'herdr-status.sh idle' }] } })), false, 'every event is needed');
  assert.equal(cursorStatusHook('not json'), false);
});

test('discovery refreshes Codex’s catalog through its CLI, falling back to the cache', async () => {
  const live = { models: [{ slug: 'gpt-new', display_name: 'GPT New', visibility: 'list', supported_reasoning_levels: [{ effort: 'high' }] }] };
  const cached = { models: [{ slug: 'gpt-old', visibility: 'list', supported_reasoning_levels: [] }] };
  let debug = { code: 0, stdout: JSON.stringify(live), stderr: '' };
  const calls = [];
  reset(async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (args.at(-1) === '--help') return { code: 0, stdout: '  -m, --model <MODEL>\n  -c, --config <key=value>', stderr: '' };
    if (args.at(-2) === 'debug' && args.at(-1) === 'models') return debug;
    return { code: 0, stdout: '', stderr: '' };
  });
  files.set('/test/.codex/models_cache.json', JSON.stringify(cached));
  setKnownAgents([{ key: 'codex', name: 'Codex', run: ['codex', '--no-daemon'], installed: true }]);
  const [cap] = await discover(null);
  assert.ok(calls.some(call => call.join(' ') === 'codex --no-daemon debug models'));
  assert.deepEqual(cap.models.map(m => m.id), ['gpt-new']);
  debug = { code: 1, stdout: '', stderr: 'unknown command' };
  assert.deepEqual((await discover(null))[0].models.map(m => m.id), ['gpt-old']);
});

test('a Cursor step can write its result folder as an added workspace root', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'herdr-cursor-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const execute = promisify(execFile);
  reset(async (command, args) => { const { stdout, stderr } = await execute(command, args); return { code: 0, stdout, stderr }; });
  const step = { id: 'audit', name: 'Audit', agent: 'cursor', upstream: [], attempt: 0, prompt: 'Audit.', argv: ['agent', '--model', 'claude-opus-5-5-medium'] };
  const run = { id: 'test', workflow: 'workflow', name: 'Workflow', folder: '/project', machine: null,
    artifactStore: { folder, machine: null }, resultStore: { folder, machine: null }, steps: [step] };
  const directory = dirname(resultFileLocation(run, step).path);
  assert.deepEqual(await prepareResultFile(run, step), [...step.argv, '--add-dir', directory]);
});
