import test from 'node:test';
import assert from 'node:assert/strict';
import { AutoDismissNotices } from '../mods/herdr-workflows/notices.js';

function setup() {
  const timers = [], notices = new AutoDismissNotices();
  let renders = 0;
  const cx = { timer: { after: (ms, callback) => timers.push({ ms, callback }) }, notify: () => renders++ };
  return { notices, cx, timers, renders: () => renders };
}

test('a notice expires after five seconds without resetting on rerenders or reopening', () => {
  const { notices, cx, timers, renders } = setup();
  assert.equal(notices.visible('deleted:workflow', 123, cx), true);
  assert.equal(notices.visible('deleted:workflow', 123, cx), true);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 5000);
  timers[0].callback(cx);
  assert.equal(renders(), 1);
  assert.equal(notices.visible('deleted:workflow', 123, cx), false);
  assert.equal(timers.length, 1);
});

test('an old timer cannot dismiss a newer occurrence of the same edit notice', () => {
  const { notices, cx, timers, renders } = setup();
  const firstUndo = { steps: ['a', 'b'] }, nextUndo = { steps: ['b', 'a'] };
  notices.visible('step-moved', firstUndo, cx);
  notices.visible('step-moved', nextUndo, cx);
  timers[0].callback(cx);
  assert.equal(notices.visible('step-moved', nextUndo, cx), true);
  assert.equal(renders(), 0);
  timers[1].callback(cx);
  assert.equal(notices.visible('step-moved', nextUndo, cx), false);
  assert.deepEqual(nextUndo, { steps: ['b', 'a'] });
});

test('manual dismissal stays dismissed and does not hide a later notification', () => {
  const { notices, cx, timers, renders } = setup();
  notices.visible('deleted:workflow', 123, cx);
  notices.dismiss('deleted:workflow');
  assert.equal(notices.visible('deleted:workflow', 123, cx), false);
  timers[0].callback(cx);
  assert.equal(renders(), 0);
  assert.equal(notices.visible('deleted:workflow', 456, cx), true);
  assert.equal(timers.length, 2);
});
