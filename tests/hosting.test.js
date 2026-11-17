import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'herdr') return { url: new URL('./herdr-stub.js', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
const { reset, state, uiActions } = await import('./herdr-stub.js');
const { GraphHost, GraphState, HOST } = await import('../mods/workflows/hosting.js');
const { DRAFT } = await import('../mods/workflows/runner.js');
const { reorderSteps } = await import('../mods/workflows/graph.js');
const workflow = () => ({ id: 'wf', name: 'Unsaved workflow', steps: ['a', 'b'].map(id => ({ id, name: id, agent: 'codex', model: id, prompt: 'ONLY ' + id, upstream: [] })) });
const view = () => ({ w: workflow(), selected: 'a', camera: null });

test('graph pop-out leaves the sidebar open and repeated opens create one graph-only window', () => {
  reset(); const sidebar = new GraphHost(null);
  sidebar.popOut(600); sidebar.popOut(600);
  const opens = uiActions.filter(a => a.kind === 'open');
  assert.equal(opens.length, 1);
  assert.equal(opens[0].spec.key, 'workflows-graph');
  assert.deepEqual(opens[0].spec.props, { workflowGraph: true });
  assert.equal(uiActions.some(a => a.name === 'layout.hide'), false);
  const floating = new GraphHost({ overlay: opens[0].id, workflowGraph: true });
  assert.equal(sidebar.detached(), true);
  floating.dockBack();
  assert.equal(sidebar.detached(), false);
  assert.ok(uiActions.some(a => a.kind === 'close' && a.id === opens[0].id));
  assert.ok(uiActions.some(a => a.name === 'layout.show' && a.args.id === 'panel'));
});

test('a stale window close cannot clear a replacement, and the sidebar can recover after a crash', () => {
  reset(); const sidebar = new GraphHost(null);
  sidebar.popOut(600);
  const old = new GraphHost({ overlay: state.get(HOST).overlay, workflowGraph: true });
  const replacement = new GraphHost({ overlay: state.get(HOST).overlay, workflowGraph: true });
  old.release(); assert.equal(sidebar.detached(), true);
  assert.equal(state.get(HOST).token, replacement.token);
  state.set(HOST, { ...state.get(HOST), lease: Date.now() - 11000 });
  sidebar.heartbeat(); assert.equal(sidebar.detached(), false);
});

test('unsaved sidebar settings reach the graph and graph selection opens the matching sidebar step', () => {
  reset(); const sidebar = view(), floating = view(), settings = new GraphState(), graph = new GraphState();
  sidebar.w.name = 'Edited in sidebar'; sidebar.w.steps[1].prompt = 'Unsaved task'; sidebar.w.steps[1].model = 'custom-model';
  state.set(DRAFT, structuredClone(sidebar.w)); settings.publish(sidebar);
  assert.equal(graph.sync(floating), true); assert.deepEqual(floating.w, sidebar.w);
  floating.selected = 'b'; graph.publish(floating);
  assert.equal(settings.sync(sidebar), true); assert.equal(sidebar.selected, 'b');
  assert.equal(sidebar.w.steps[1].prompt, 'Unsaved task');
  assert.equal(sidebar.w.steps[1].model, 'custom-model');
  assert.equal(settings.sync(sidebar), false);
});

test('floating reordering and sidebar Undo preserve every step setting and share one draft', () => {
  reset(); const sidebar = view(), floating = view(), settings = new GraphState(), graph = new GraphState();
  const original = structuredClone(sidebar.w);
  floating.reorderUndo = structuredClone(floating.w.steps);
  floating.w.steps = reorderSteps(floating.w.steps, 'b', 0);
  state.set(DRAFT, structuredClone(floating.w)); graph.publish(floating);
  settings.sync(sidebar);
  assert.deepEqual(sidebar.w.steps.map(s => s.id), ['b', 'a']);
  sidebar.w.steps = sidebar.reorderUndo; sidebar.reorderUndo = null;
  state.set(DRAFT, structuredClone(sidebar.w)); settings.publish(sidebar); graph.sync(floating);
  assert.deepEqual(floating.w, original); assert.equal(floating.reorderUndo, null);
});

test('switching workflows drops stale selection and viewport instead of applying another workflow’s state', () => {
  reset(); const sidebar = view(), floating = view(), settings = new GraphState(), graph = new GraphState();
  sidebar.selected = 'b'; sidebar.camera = { x: 12, y: 15, scale: .6 };
  settings.publish(sidebar); settings.publishCamera(sidebar); graph.sync(floating);
  assert.equal(floating.selected, 'b'); assert.deepEqual(floating.camera, sidebar.camera);
  sidebar.w = { id: 'new', name: 'New workflow', steps: [{ ...workflow().steps[0], id: 'c' }] };
  sidebar.selected = 'c'; sidebar.removed = null; sidebar.reorderUndo = null;
  state.set(DRAFT, structuredClone(sidebar.w)); settings.publish(sidebar); graph.sync(floating);
  assert.equal(floating.w.id, 'new'); assert.equal(floating.selected, 'c'); assert.equal(floating.camera, null);
});

test('floating viewport returns to the sidebar without repeatedly replacing its local camera or Undo state', () => {
  reset(); const sidebar = view(), floating = view(), settings = new GraphState(), graph = new GraphState();
  floating.camera = { x: 42, y: -15, scale: .9 }; floating.reorderUndo = structuredClone(floating.w.steps);
  graph.publish(floating); graph.publishCamera(floating); settings.sync(sidebar);
  assert.deepEqual(sidebar.camera, floating.camera);
  const undo = sidebar.reorderUndo;
  sidebar.camera.x = 77; settings.sync(sidebar);
  assert.equal(sidebar.camera.x, 77); assert.equal(sidebar.reorderUndo, undo);
});
