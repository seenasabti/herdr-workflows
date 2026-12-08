import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'herdr') return { url: new URL('./herdr-stub.js', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
const { handoffTag, extractHandoff, resultFileInstruction } = await import('../mods/herdr-workflows/result-file.js');

test('handoff framing is scoped to the run, step, attempt and completion phase', () => {
  const run = { id: 'run' }, step = { id: 'a', attempt: 0 }, tag = handoffTag(run, step, 'complete');
  assert.equal(tag, handoffTag(run, step, 'complete'));
  for (const other of [handoffTag({ id: 'other' }, step, 'complete'), handoffTag(run, { ...step, id: 'b' }, 'complete'), handoffTag(run, { ...step, attempt: 1 }, 'complete'), handoffTag(run, step, 'timeout')]) assert.notEqual(other, tag);
});
test('an echoed result-file instruction cannot be mistaken for an agent handoff', () => {
  const prompt = resultFileInstruction({ path: '/data/result.md', tag: 'example' });
  assert.equal(extractHandoff(prompt, 'example'), null);
  assert.ok(!prompt.includes('HERDR_HANDOFF_BEGIN_example'));
});
test('a result file yields the latest complete matching handoff', () => {
  const old = 'HERDR_HANDOFF_BEGIN_tag\nold\nHERDR_HANDOFF_END_tag';
  const file = old + '\n`HERDR_HANDOFF_BEGIN_tag`\nDone: edited a.ts.\nChecks: passed.\n  HERDR_HANDOFF_END_tag  \nHERDR_CHANGED_FILES_tag []';
  assert.equal(extractHandoff(file, 'tag'), 'Done: edited a.ts.\nChecks: passed.');
  assert.equal(extractHandoff(file, 'wrong'), null);
  assert.equal(extractHandoff('HERDR_HANDOFF_BEGIN_tag\nunfinished', 'tag'), null);
  assert.equal(extractHandoff('HERDR_HANDOFF_END_tag\nHERDR_HANDOFF_BEGIN_tag\nreversed', 'tag'), null);
  assert.equal(extractHandoff('HERDR_HANDOFF_BEGIN_tag\nHERDR_HANDOFF_END_tag', 'tag'), null);
  assert.equal(extractHandoff('HERDR_HANDOFF_BEGIN_tag\r\nWindows line endings\r\nHERDR_HANDOFF_END_tag\r\n', 'tag'), 'Windows line endings');
});
