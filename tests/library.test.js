import test from 'node:test';
import assert from 'node:assert/strict';
const { reset, state, uiActions } = await import('./herdr-stub.js');
const { pathTo, pointerClick, Textarea, TextareaState, div } = await import('./gpui-stub.js');
const { default: Workflows } = await import('../mods/herdr-workflows/main.js');
const { workflow: newWorkflow } = await import('../mods/herdr-workflows/graph.js');
const { Runner, LIBRARY, DRAFT, RUNS, DELETIONS } = await import('../mods/herdr-workflows/runner.js');
const { GraphState } = await import('../mods/herdr-workflows/hosting.js');
const { button } = await import('../mods/herdr-workflows/ui.js');
function workflow(id, name = 'Accord usability') {
  return { id, name, steps: [{ id: 'inspect-' + id, name: 'Inspect ' + id, agent: 'codex', prompt: 'Analyze the current project', upstream: [], timeout: 30 }] };
}
function setup(open = false) {
  reset();
  const draft = workflow('draft', 'Unsaved work'), target = workflow('six-step'), other = workflow('five-step');
  state.set(LIBRARY, [other, target]); state.set(DRAFT, draft); state.set(RUNS, []);
  const view = Object.assign(Object.create(Workflows.prototype), { w: structuredClone(draft), selected: draft.steps[0].id,
    library: open, mode: 'runs', width: 420, agents: [{ key: 'codex' }], runner: new Runner(), graphState: new GraphState(),
    graphScroll: { scroll_to_item() {} }, detailsScroll: { scroll_to_item() {} },
    inputs: Object.fromEntries(['workflow', 'brief', 'name', 'prompt', 'model', 'timeout'].map(key => [key, { set_value() {} }])) });
  return { view, draft, target, other };
}
function menuFor(view) { const menu = view.libraryMenu({ notify() {} }); menu.isOpen = () => view.library; return menu; }
const find = (menu, id) => pathTo(menu, node => node.id === id)?.at(-1);

test('editing a dependency request persists through save, removal and undo without changing another parent', t => {
  const { view } = setup(), consumer = view.w.steps[0], cx = { notify() {} };
  const a = { ...consumer, id: 'a', name: 'Tests' }, b = { ...consumer, id: 'b', name: 'Build' };
  view.w.steps.unshift(a, b);
  consumer.upstream = ['a', 'b'];
  TextareaState.new = () => ({
    set_value(value) { this.text = value; }, value() { return this.text; },
    on(_name, change) { this.edit = value => { this.text = value; change({}, cx); }; }
  });
  Textarea.new = () => div();
  t.after(() => { delete TextareaState.new; delete Textarea.new; });
  const choose = (parent, mode) => find(view.dependencyControls(consumer, parent), 'wf-dependency-' + parent.id + '-' + mode).handlers.click[0]({}, cx);
  choose(a, 1); view.dependencyControls(consumer, a);
  const field = view.requestInput;
  field.edit('Which tests failed?'); choose(b, 2);
  assert.deepEqual(state.get(DRAFT).steps.at(-1).upstreamRequests, { a: 'Which tests failed?', b: null });
  choose(a, 0); field.edit('Stale edit');
  assert.deepEqual(consumer.upstreamRequests, { b: null });
  choose(a, 1); view.dependencyControls(consumer, a); view.requestInput.edit('Which tests failed?');
  view.save(); view.load(state.get(LIBRARY).find(w => w.id === view.w.id));
  view.select('a'); view.removeStep();
  assert.deepEqual(view.w.steps.at(-1).upstreamRequests, { b: null });
  view.undoRemove();
  assert.deepEqual(view.w.steps.at(-1).upstreamRequests, { a: 'Which tests failed?', b: null });
});

test('Library trigger opens and closes through its native mouse-down owner', () => {
  const { view, draft } = setup();
  let menu = menuFor(view);
  pointerClick(menu, menu.triggerNode);
  assert.equal(view.library, true);
  menu = menuFor(view);
  pointerClick(menu, menu.triggerNode);
  assert.equal(view.library, false);
  assert.deepEqual(state.get(DRAFT), draft);
});

test('a saved row survives mouse-down and opens the exact ID on release, preserving the prior draft', () => {
  const { view, target, other, draft } = setup(true);
  const menu = menuFor(view), row = find(menu, 'wf-load-' + target.id);
  // Users normally click the nested workflow name, rather than row padding.
  pointerClick(menu, row.nodes[1].nodes[0]);
  assert.deepEqual(view.w, target);
  assert.equal(view.library, false); assert.equal(view.mode, 'edit');
  assert.equal(view.selected, target.steps[0].id);
  assert.deepEqual(state.get(DRAFT), target);
  assert.deepEqual(state.get(LIBRARY).find(w => w.id === draft.id), draft);
  assert.deepEqual(state.get(LIBRARY).find(w => w.id === other.id), other);
  assert.deepEqual(state.get(RUNS), []); assert.deepEqual(uiActions, []);
});

test('opening a saved row skips the blank draft left after deleting the current workflow', () => {
  const { view, target, other } = setup(true);
  view.host = { floating: false };
  view.machine = null;
  state.set(DRAFT, null);
  view.runner.completeDeletion(view.w.id);
  view.render({ notify() {} });
  assert.equal(state.get(DRAFT).steps[0].agent, 'codex');
  const menu = menuFor(view);
  pointerClick(menu, find(menu, 'wf-load-' + target.id));
  assert.deepEqual(state.get(DRAFT), target);
  assert.deepEqual(state.get(LIBRARY), [other, target]);
});

test('New and the starter do not collect blank drafts, including one restored with an agent', () => {
  const { view, other, target } = setup();
  view.load(newWorkflow());
  view.newWorkflow();
  view.newWorkflow();
  view.w.steps[0].modelMode = 'default';
  view.draft();
  view.load(state.get(DRAFT));
  view.starter();
  assert.equal(view.w.steps.length, 3);
  assert.deepEqual(state.get(LIBRARY), [other, target]);
});

test('switching preserves partial drafts, including single edits and a brief without steps', () => {
  for (const edit of [
    w => { w.name = 'Release'; },
    w => { w.brief = 'Use the staging environment.'; },
    w => { w.steps = []; w.brief = 'Plan the migration.'; },
    w => { w.steps[0].name = 'Inspect'; },
    w => { w.steps[0].prompt = 'Check the diff.'; },
    w => { w.steps[0].model = 'custom-model'; },
    w => { w.steps[0].timeout = 12; },
    w => { w.steps.push(newWorkflow().steps[0]); }
  ]) {
    const { view } = setup(), draft = newWorkflow('codex');
    edit(draft);
    view.load(draft);
    view.newWorkflow();
    assert.deepEqual(state.get(LIBRARY)[0], draft);
  }
});

test('explicit Save still keeps a blank workflow', () => {
  const { view } = setup(), draft = newWorkflow();
  view.load(draft);
  view.save();
  assert.deepEqual(state.get(LIBRARY)[0], draft);
});

test('duplicating a blank draft saves only the requested copy', () => {
  const { view, other, target } = setup();
  view.load(newWorkflow());
  view.duplicate();
  assert.deepEqual(state.get(LIBRARY), [view.w, other, target]);
});

test('pressing blank Library content does not toggle the trigger', () => {
  const { view, draft } = setup(true), menu = menuFor(view);
  pointerClick(menu, menu.contentNode);
  assert.equal(view.library, true); assert.deepEqual(view.w, draft);
});

test('a disabled cleanup row stays inert and does not dismiss the Library', () => {
  const { view, target, draft } = setup(true);
  state.set(DELETIONS, { [target.id]: { state: 'running' } });
  const menu = menuFor(view);
  pointerClick(menu, find(menu, 'wf-load-' + target.id));
  assert.equal(view.library, true); assert.deepEqual(view.w, draft);
});

test('ordinary action buttons still stop mouse-down propagation by default', () => {
  const node = button('action', 'Action', () => {});
  let stopped = false;
  for (const handler of node.handlers['down:left'] ?? []) handler({}, { stop_propagation() { stopped = true; } });
  assert.equal(stopped, true);
});


test('a long Library has a bounded native scroll viewport and full-size rows for every saved workflow', () => {
  const { view, draft } = setup(true);
  const saved = Array.from({ length: 40 }, (_, i) => workflow('saved-' + i, 'Saved workflow ' + i));
  state.set(LIBRARY, saved);
  const handle = { scroll_to_item() {} }; view.libraryScroll = handle;
  const menu = menuFor(view);
  const path = pathTo(menu, node => node.id === 'wf-load-saved-39');
  const viewport = path?.find(node => node.values.track_scroll === handle);
  assert.ok(viewport, 'the last workflow must be inside the retained native scroll viewport');
  assert.ok(Object.hasOwn(viewport.values, 'overflow_y_scrollbar'));
  assert.equal(viewport.values.mode, 'always');
  assert.ok(viewport.values.h > 0 && viewport.values.h <= 240);
  assert.equal(viewport.values.min_h, 0);
  assert.ok(viewport.id || viewport.values.id, 'the viewport needs a stable identity');
  assert.equal(viewport.nodes.length, saved.length, 'keep every saved workflow reachable');
  assert.ok(viewport.nodes.every(row => Object.hasOwn(row.values, 'flex_none') && row.values.h >= 44));
  const totalHeight = viewport.nodes.reduce((sum, row) => sum + row.values.h, 0);
  assert.ok(totalHeight > viewport.values.h, 'rows must overflow rather than shrink into the viewport');
  assert.deepEqual(state.get(DRAFT), draft); assert.deepEqual(state.get(LIBRARY), saved);
  const nextViewport = pathTo(menuFor(view), node => node.values.track_scroll === handle)?.at(-1);
  assert.ok(nextViewport, 'rerenders must reuse the same retained handle');
});

test('short and empty Libraries use compact positive-height native viewports', () => {
  for (const count of [0, 1, 2]) {
    const { view } = setup(true);
    state.set(LIBRARY, Array.from({ length: count }, (_, i) => workflow('short-' + i)));
    const handle = { scroll_to_item() {} }; view.libraryScroll = handle;
    const viewport = pathTo(menuFor(view), node => node.values.track_scroll === handle)?.at(-1);
    assert.ok(viewport); assert.ok(viewport.values.h >= 44 && viewport.values.h < 240);
  }
});
