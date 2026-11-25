import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'herdr') return { url: new URL('./herdr-stub.js', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
const { reset, setKnownAgents } = await import('./herdr-stub.js');
const { discover } = await import('../mods/herdr-workflows/runner.js');

const help = text => ({ code: 0, stdout: text, stderr: '' });

test('discovery gives Claude Code the effort levels its CLI advertises', async () => {
  setKnownAgents([]);
  reset(async (cmd, args) => {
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
  assert.equal(caps['claude-old'].executionKind, undefined);
  assert.equal(caps.other.executionKind, undefined);
});
