import test from 'node:test';
import assert from 'node:assert/strict';
import { restoreRemovedStep, validate } from '../mods/herdr-workflows/graph.js';

const step = (id, upstream = []) => ({ id, name: id, prompt: `Task ${id}`, agent: 'codex', model: '', timeout: 30, upstream });
function remove(steps, id) {
  const index = steps.findIndex(s => s.id === id);
  const removed = { step: structuredClone(steps[index]), index, links: steps.map(s => ({ id: s.id, upstream: [...s.upstream] })) };
  const remaining = steps.filter(s => s.id !== id).map(s => ({ ...structuredClone(s), upstream: s.upstream.filter(parent => parent !== id) }));
  return { remaining, removed };
}

test('Undo removal exactly restores a branch and join, including upstream order and step settings', () => {
  const original = [step('root'), { ...step('left', ['root']), model: 'custom', speed: 'priority', reasoningEffort: 'high', timeout: 12 }, step('right', ['root']), step('join', ['left', 'right'])];
  const { remaining, removed } = remove(original, 'left');
  const before = structuredClone({ remaining, removed });
  const restored = restoreRemovedStep(remaining, removed);
  assert.deepEqual(restored, original);
  assert.deepEqual({ remaining, removed }, before, 'restoring never mutates either input');
  assert.equal(validate({ name: 'Workflow', steps: restored }).length, 0);
});

test('Undo rejects new cycles atomically and can be retried after adjusting the newer connection', () => {
  const { remaining, removed } = remove([step('a'), step('b', ['a']), step('c', ['b'])], 'b');
  remaining[0].upstream = ['c'];
  const before = structuredClone({ remaining, removed });
  assert.equal(validate({ name: 'Workflow', steps: remaining }).length, 0);
  assert.throws(() => restoreRemovedStep(remaining, removed), /connections conflict.*edits were kept.*Undo again/);
  assert.deepEqual({ remaining, removed }, before);
  remaining[0].upstream = [];
  assert.deepEqual(restoreRemovedStep(remaining, removed).map(s => [s.id, s.upstream]), [['a', []], ['b', ['a']], ['c', ['b']]]);
});

test('Undo preserves newer field edits, steps and connections instead of replacing the graph snapshot', () => {
  const { remaining, removed } = remove([step('a'), step('b', ['a']), step('c', ['b'])], 'b');
  remaining[0].prompt = 'A newly edited task';
  remaining.push(step('d', ['a']));
  remaining.find(s => s.id === 'c').upstream.push('d');
  const restored = restoreRemovedStep(remaining, removed);
  assert.equal(restored[0].prompt, 'A newly edited task');
  assert.deepEqual(restored.map(s => [s.id, s.upstream]), [['a', []], ['b', ['a']], ['c', ['b', 'd']], ['d', ['a']]]);
  assert.equal(validate({ name: 'Workflow', steps: restored }).length, 0);
});

test('Undo rejects duplicate step IDs without changing the current graph or undo snapshot', () => {
  const { remaining, removed } = remove([step('a'), step('b', ['a'])], 'b');
  remaining.push(step('b'));
  const before = structuredClone({ remaining, removed });
  assert.throws(() => restoreRemovedStep(remaining, removed), /ID is already in use/);
  assert.deepEqual({ remaining, removed }, before);
});

test('Undo skips old parents and children that no longer exist and keeps incomplete drafts editable', () => {
  const { remaining, removed } = remove([step('a'), step('b', ['a']), step('c', ['b'])], 'b');
  remaining.splice(0, 1);
  remaining[0].prompt = '';
  const restored = restoreRemovedStep(remaining, removed);
  assert.deepEqual(restored.map(s => [s.id, s.upstream]), [['c', ['b']], ['b', []]]);
  assert.equal(restored[0].prompt, '');
  assert.ok(validate({ name: 'Workflow', steps: restored }).every(error => !/Cycle|missing step|Duplicate step IDs/.test(error)));
  assert.deepEqual(removed.step.upstream, ['a'], 'the removed snapshot remains available unchanged');
});
