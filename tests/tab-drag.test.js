import test from 'node:test';
import assert from 'node:assert/strict';
import { tabRelease } from '../mods/herdr-workflows-tabs/tab-drag.js';

const space = (ids, id = 'space') => ({ id, tabs: ids.map(id => ({ id })) });
const at = (tab, space = 'space') => ({ tab, space });

test('ordinary tab clicks select the pressed tab and drags retain one-based move positions', () => {
  const current = space(['a', 'b', 'c']);
  assert.deepEqual(tabRelease(at('b'), at('b'), current), { command: 'tab.select', args: { id: 'b' } });
  assert.deepEqual(tabRelease(at('c'), at('a'), current), { command: 'tab.move', args: { id: 'c', index: 1 } });
  assert.deepEqual(tabRelease(at('a'), at('c'), current), { command: 'tab.move', args: { id: 'a', index: 3 } });
});

test('closing the pressed tab cancels a drag instead of selecting or moving another tab', () => {
  assert.equal(tabRelease(at('b'), at('a'), space(['a', 'c'])), null);
  assert.equal(tabRelease(at('c'), at('a'), space(['a', 'b'])), null);
});

test('closing an earlier tab preserves the dragged source identity', () => {
  const pressed = at('c');
  assert.deepEqual(tabRelease(pressed, at('b'), space(['b', 'c', 'd'])), { command: 'tab.move', args: { id: 'c', index: 1 } });
  assert.deepEqual(tabRelease(pressed, at('c'), space(['b', 'c', 'd'])), { command: 'tab.select', args: { id: 'c' } });
});

test('live reordering resolves the target position from the current list', () => {
  assert.deepEqual(tabRelease(at('b'), at('a'), space(['c', 'b', 'a'])), { command: 'tab.move', args: { id: 'b', index: 3 } });
});

test('space switches, missing targets and cancelled presses do not act on tabs', () => {
  assert.equal(tabRelease(at('a'), at('b', 'other'), space(['a', 'b'], 'other')), null);
  assert.equal(tabRelease(at('a'), at('b'), space(['a', 'b'], 'other')), null);
  assert.equal(tabRelease(at('a'), at('b', 'other'), space(['a', 'b'])), null);
  assert.equal(tabRelease(at('a'), at('b'), space(['a'])), null);
  assert.equal(tabRelease(at('a'), at('b'), null), null);
  assert.equal(tabRelease(null, at('b'), space(['a', 'b'])), null);
  assert.equal(tabRelease(at('a'), null, space(['a', 'b'])), null);
});

test('resolving a drag does not mutate the press, target or space snapshot', () => {
  const pressed = at('a'), target = at('c'), current = space(['a', 'b', 'c']);
  const before = structuredClone({ pressed, target, current });
  tabRelease(pressed, target, current);
  assert.deepEqual({ pressed, target, current }, before);
});
