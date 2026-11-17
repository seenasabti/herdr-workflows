import test from 'node:test';
import assert from 'node:assert/strict';
import { handoffTag, inlineHandoffInstruction, extractHandoff } from '../mods/herdr-workflows/handoff.js';

test('handoff framing is scoped to the run, step, attempt and completion phase', () => {
  const run = { id: 'run' }, step = { id: 'a', attempt: 0 }, tag = handoffTag(run, step, 'complete');
  assert.equal(tag, handoffTag(run, step, 'complete'));
  for (const other of [handoffTag({ id: 'other' }, step, 'complete'), handoffTag(run, { ...step, id: 'b' }, 'complete'), handoffTag(run, { ...step, attempt: 1 }, 'complete'), handoffTag(run, step, 'timeout')]) assert.notEqual(other, tag);
});
test('an echoed instruction cannot be mistaken for an agent handoff', () => {
  const prompt = inlineHandoffInstruction('example');
  assert.equal(extractHandoff(prompt, 'example'), null);
  assert.ok(!prompt.includes('HERDR_HANDOFF_BEGIN_example'));
});
test('capture takes the latest complete matching handoff and tolerates native bullets and ANSI color', () => {
  const old = 'HERDR_HANDOFF_BEGIN_tag\nold\nHERDR_HANDOFF_END_tag';
  const output = old + '\n• \u001b[32mHERDR_HANDOFF_BEGIN_tag\u001b[0m\nDone: edited a.ts.\nChecks: passed.\nHERDR_HANDOFF_END_tag\nCLI footer';
  assert.equal(extractHandoff(output, 'tag'), 'Done: edited a.ts.\nChecks: passed.');
  assert.equal(extractHandoff(output, 'wrong'), null);
  assert.equal(extractHandoff('HERDR_HANDOFF_BEGIN_tag\nunfinished', 'tag'), null);
});
test('native wrapping can split either delimiter without admitting prose or the echoed instruction', () => {
  const output = '\u001b]0;Codex\u0007• HERDR_HANDOFF_BEGIN_\n  longtag\nEvidence: reviewed ReviewWorkspacePage.tsx:42.\n  HERDR_HANDOFF_END_\n  longtag\nCLI footer';
  assert.equal(extractHandoff(output, 'longtag'), 'Evidence: reviewed ReviewWorkspacePage.tsx:42.');
  assert.equal(extractHandoff(inlineHandoffInstruction('longtag'), 'longtag'), null);
  assert.equal(extractHandoff('HERDR_HANDOFF_BEGIN_\nthis is prose longtag\ncontent\nHERDR_HANDOFF_END_longtag', 'longtag'), null);
  assert.equal(extractHandoff('HERDR_HANDOFF_BEGIN_longtag\nHERDR_HANDOFF_END_longtag', 'longtag'), null);
});
