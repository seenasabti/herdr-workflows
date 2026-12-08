import test from 'node:test';
import assert from 'node:assert/strict';
const { reset, setKnownAgents } = await import('./herdr-stub.js');
const { discover } = await import('../mods/herdr-workflows/discovery.js');

const help = text => ({ code: 0, stdout: text, stderr: '' });

test('discovery gives Claude Code the effort levels its CLI advertises', async () => {
  setKnownAgents([]);
  const catalog = { catalog: { config: { models: [{ id: 'claude-opus-5-5', name: 'Opus 5.5', section: 'main', runtime: { effort_levels: ['low', 'xhigh'] } }] } } };
  reset(async (cmd, args, options) => {
    if (cmd === 'sh') { assert.match(args[1], /cache\/model-catalog\/\*-cc\.json/); assert.equal(options.on, null); return help(JSON.stringify(catalog)); }
    assert.deepEqual(args.at(-1), '--help');
    if (cmd === 'claude') return help('  --effort <level>   Effort level for the current session\n                     (low, medium, high, xhigh, max)\n  --model <model>    Model for the current session.');
    if (cmd === 'old-claude/claude') return help('  --model <model>    Model for the current session.');
    return help('  --model <model>');
  });
  setKnownAgents([
    { key: 'claude', name: 'Claude Code', run: ['claude'], installed: true },
    { key: 'claude-old', name: 'Old Claude', run: ['old-claude/claude'], installed: true },
    { key: 'other', name: 'Other', run: ['other-cli'], installed: true }
  ]);
  const caps = Object.fromEntries((await discover(null)).map(c => [c.key, c]));
  assert.equal(caps.claude.executionKind, 'claude');
  assert.deepEqual(caps.claude.efforts, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(caps.claude.modelFlag, '--model');
  assert.deepEqual(caps.claude.models.map(m => [m.id, m.name, m.reasoningLevels.map(r => r.id)]), [['claude-opus-5-5', 'Opus 5.5', ['low', 'xhigh']]]);
  assert.match(caps.claude.note, /cached catalog/);
  assert.equal(caps['claude-old'].executionKind, undefined);
  assert.equal(caps.other.executionKind, undefined);
});

test('discovery keeps Claude Code usable with no cached catalog', async () => {
  reset(async cmd => cmd === 'sh' ? help('') : help('  --effort <level>   Effort level\n   (low, high)\n  --model <model>   Model'));
  setKnownAgents([{ key: 'claude', name: 'Claude Code', run: ['claude'], installed: true }]);
  const [cap] = await discover(null);
  assert.equal(cap.executionKind, 'claude'); assert.deepEqual(cap.models, []); assert.deepEqual(cap.efforts, ['low', 'high']);
});

test('discovery reruns once its result is older than the allowed age, and a background refresh never blocks Run', async () => {
  const { default: Workflows } = await import('../mods/herdr-workflows/main.js');
  let refreshes = 0;
  const view = Object.assign(Object.create(Workflows.prototype), { agents: [{ key: 'codex' }], refreshing: false, refresh() { refreshes++; } });
  view.refreshIfStale(null, 60000);
  assert.equal(refreshes, 1, 'never discovered');
  view.discoveredAt = Date.now(); view.refreshIfStale(null, 60000);
  assert.equal(refreshes, 1, 'still fresh');
  view.discoveredAt = Date.now() - 61000; view.refreshIfStale(null, 60000);
  assert.equal(refreshes, 2, 'stale');
  view.refreshing = true; view.refreshIfStale(null, 0);
  assert.equal(refreshes, 2, 'one discovery at a time');
  assert.equal(view.findingAgents(), false, 'known agents stay usable while refreshing');
  view.agents = [];
  assert.equal(view.findingAgents(), true, 'a first discovery blocks Run');
});

test('a failed discovery waits for the next interval instead of retrying at once', async () => {
  const { default: Workflows } = await import('../mods/herdr-workflows/main.js');
  reset(async () => help(''));
  setKnownAgents(null);
  const view = Object.assign(Object.create(Workflows.prototype), { agents: [], refreshing: false });
  const pending = [], cx = { notify() {}, spawn(fn) { pending.push(fn(cx)); } };
  view.refresh(cx); await Promise.all(pending);
  assert.ok(view.agentError);
  assert.ok(Date.now() - view.discoveredAt < 1000);
  assert.equal(view.refreshing, false);
});
