import test from 'node:test';
import assert from 'node:assert/strict';
const { settingsView } = await import('../mods/herdr-workflows/settings-view.js');

function view() {
  const scrolled = [];
  return {
    scrolled, width: 400, menu: null, refreshing: true, pickerHandles: { model: {} },
    pickerScroll: { scroll_to_item: index => scrolled.push(index) },
    refreshIfStale() {}, draft() {}, populate() {}
  };
}
const cx = { notify() {}, stop_propagation() {} };
const options = Array.from({ length: 40 }, (_, i) => ({ id: `m${i}`, name: `Model ${i}`, selected: i === 25 }));

test('a long picker opens at the selected option and keeps the highlighted one in view', () => {
  const v = view();
  const popover = settingsView.picker.call(v, 'model', 'Model 25', options, () => {}, 'model');
  const list = popover.contentNode;
  assert.equal(list.nodes.length, options.length, 'option i is child i, even while discovery refreshes');
  assert.equal(list.values.h, 380, 'a long list has a definite height to scroll within');
  assert.ok(list.nodes.every(row => 'flex_none' in row.values), 'rows keep their height instead of shrinking');
  const short = settingsView.picker.call(view(), 'model', 'Model 1', options.slice(0, 3), () => {}, 'model').contentNode;
  assert.equal(short.values.h, undefined, 'a short list fits its options');
  popover.values.on_open_change(true, cx);
  assert.equal(v.highlight, 25);
  assert.deepEqual(v.scrolled, [25]);
  list.values.on_key_down({ key: 'down' }, cx);
  list.values.on_key_down({ key: 'pagedown' }, cx);
  list.values.on_key_down({ key: 'pagedown' }, cx);
  assert.equal(v.highlight, 39, 'paging stops at the last option');
  list.values.on_key_down({ key: 'down' }, cx);
  assert.equal(v.highlight, 0, 'the arrow keys wrap');
  list.values.on_key_down({ key: 'end' }, cx);
  list.values.on_key_down({ key: 'up' }, cx);
  assert.deepEqual(v.scrolled, [25, 26, 34, 39, 0, 39, 38]);
});
