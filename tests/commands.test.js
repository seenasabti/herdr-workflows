import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'herdr') return { url: new URL('./ui-herdr-stub.js', import.meta.url).href, shortCircuit: true };
  if (specifier === 'gpui-kit' || specifier === 'gpui-base') return { url: new URL('./gpui-stub.js', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
const { reset, state } = await import('./herdr-stub.js');
const { runCommand } = await import('../mods/herdr-workflows/commands.js');
const { LIBRARY } = await import('../mods/herdr-workflows/keys.js');

function fakeView({ floating = false, detached = false } = {}) {
  const calls = [];
  const record = name => (...args) => { calls.push([name, ...args.filter(arg => arg !== cx)]); };
  const cx = {};
  const runner = new Proxy({}, { get: (_target, name) => name === 'deletion' ? () => null : record('runner.' + name) });
  const view = {
    calls, cx, runner, menu: null, library: false, expanded: {}, expandedReports: {},
    host: { floating, detached: () => detached, closePanel: record('closePanel') },
    w: { id: 'wf', steps: [{ id: 'a', upstream: [] }, { id: 'b', upstream: ['a'] }] }, selected: 'b',
    detailsScroll: { scroll_to_item() {} }
  };
  for (const name of ['select', 'addStep', 'moveSelected', 'undoReorder', 'undoRemove', 'deleteWorkflow', 'load', 'draft', 'setGraphLinks', 'start']) view[name] = record(name);
  return view;
}

test('exact and prefixed commands reach the right view and runner methods', async () => {
  reset(); state.set(LIBRARY, [{ id: 'saved', name: 'Saved', steps: [] }]);
  const view = fakeView(), { cx } = view;
  for (const command of ['add-step', 'independent-step', 'move-down', 'graph-links-selected', 'select:a', 'retry:run1/a', 'retry-stop:run1/a',
    'rerun:run1/b', 'delete-saved:old', 'delete:other', 'pause:run1', 'open:saved', 'open:missing']) {
    assert.equal(await runCommand(view, command, cx), true, command);
  }
  assert.deepEqual(view.calls, [
    ['addStep'], ['addStep', true], ['moveSelected', 1], ['setGraphLinks', 'selected'], ['select', 'a'],
    ['runner.retry', 'run1', 'a'], ['runner.stopTimedOut', 'run1', 'a', true], ['runner.retry', 'run1', 'b', true],
    ['deleteWorkflow', 'old'], ['deleteWorkflow', 'other'], ['runner.setPaused', 'run1', true],
    ['load', { id: 'saved', name: 'Saved', steps: [] }]
  ]);
  await runCommand(view, 'agents', cx); assert.equal(view.menu, 'agent');
  await runCommand(view, 'agents', cx); assert.equal(view.menu, null);
  await runCommand(view, 'context:files', cx);
  assert.equal(view.w.steps[1].upstreamContext, 'files');
  await runCommand(view, 'handoff:run1/b', cx);
  assert.equal(view.mode, 'runs'); assert.ok(view.expanded.run1 && view.expandedReports['run1/b/handoff']);
});

test('a floating graph takes only graph commands and a detached panel leaves them to it', async () => {
  const floating = fakeView({ floating: true });
  assert.equal(await runCommand(floating, 'delete:wf', floating.cx), false);
  assert.equal(await runCommand(floating, 'add-step', floating.cx), true);
  assert.equal(await runCommand(floating, 'select:a', floating.cx), true);
  assert.deepEqual(floating.calls, [['addStep'], ['select', 'a']]);
  const docked = fakeView({ detached: true });
  assert.equal(await runCommand(docked, 'add-step', docked.cx), false);
  assert.equal(await runCommand(docked, 'cancel:run1', docked.cx), true);
  assert.deepEqual(docked.calls, [['runner.cancel', 'run1']]);
});

test('invalid commands throw for the panel to show, and unknown ones do nothing', async () => {
  reset();
  const view = fakeView();
  view.selected = 'a';
  await assert.rejects(runCommand(view, 'context:files', view.cx), /Connect an upstream step/);
  view.selected = 'b';
  await assert.rejects(runCommand(view, 'context:everything', view.cx), /Choose summary_files, files or off/);
  await assert.rejects(runCommand(view, 'run-saved:missing', view.cx), /Saved workflow not found/);
  await assert.rejects(runCommand(view, 'create:a:b:c', view.cx), /Invalid workflow creation command/);
  assert.equal(await runCommand(view, 'no-such-command', view.cx), true);
  assert.deepEqual(view.calls, []);
});
