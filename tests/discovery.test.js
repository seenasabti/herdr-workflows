import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'herdr') return { url: new URL('./herdr-stub.js', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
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
