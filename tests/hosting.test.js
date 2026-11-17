import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'herdr') return { url: new URL('./herdr-stub.js', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
const { reset, state, uiActions, setLayout } = await import('./herdr-stub.js');
const { GraphHost, GraphState, HOST, MAXIMIZED } = await import('../mods/herdr-workflows/hosting.js');
const { syncWorkflowPanel } = await import('../mods/herdr-workflows-tabs/workflow-panel.js');
const { DRAFT } = await import('../mods/herdr-workflows/runner.js');
const { reorderSteps } = await import('../mods/herdr-workflows/graph.js');
const workflow = () => ({ id: 'wf', name: 'Unsaved workflow', steps: ['a', 'b'].map(id => ({ id, name: id, agent: 'codex', model: id, prompt: 'ONLY ' + id, upstream: [] })) });
const view = () => ({ w: workflow(), selected: 'a', camera: null });
const workspaceLayout = (active = 'main', visible = true) => ({ id: 'root', children: [
  { id: 'panel', hidden: !visible, children: [{ id: 'panel-body', active: 'herdr-workflows' }] },
  { id: 'herdr-workflows-workspace', type: 'stack', active, children: [{ id: 'main' }, { id: 'herdr-workflows-maximized' }] }
] });

test('graph pop-out leaves the sidebar open and repeated opens create one graph-only window', () => {
  reset(); const sidebar = new GraphHost(null);
  sidebar.popOut(600); sidebar.popOut(600);
  const opens = uiActions.filter(a => a.kind === 'open');
  assert.equal(opens.length, 1);
  assert.equal(opens[0].spec.key, 'herdr-workflows-graph');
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

test('closing the sidebar docks its floating graph without reopening the panel or changing the draft', () => {
  reset(); const sidebar = new GraphHost(null), draft = workflow();
  state.set(DRAFT, structuredClone(draft)); sidebar.popOut(600);
  const overlay = state.get(HOST).overlay;
  const floating = new GraphHost({ overlay, workflowGraph: true });
  uiActions.length = 0;
  sidebar.closePanel(); floating.release();
  assert.equal(state.get(HOST), null);
  assert.deepEqual(state.get(DRAFT), draft);
  assert.deepEqual(uiActions, [{ kind: 'close', id: overlay }, { kind: 'command', name: 'layout.hide', args: { id: 'panel' } }]);
});

test('native sidebar toggles and switching to Files dock the graph without overriding the chosen panel', () => {
  for (const panel of [
    { id: 'panel', hidden: true, children: [{ id: 'panel-body', active: 'herdr-workflows' }] },
    { id: 'panel', hidden: false, children: [{ id: 'panel-body', active: 'files' }] }
  ]) {
    reset(); const sidebar = new GraphHost(null); sidebar.popOut(600);
    const overlay = state.get(HOST).overlay;
    const floating = new GraphHost({ overlay, workflowGraph: true });
    assert.equal(floating.reconcilePanel(), false);
    setLayout(panel); uiActions.length = 0;
    assert.equal(floating.reconcilePanel(), true);
    assert.equal(sidebar.detached(), false);
    assert.deepEqual(uiActions, [{ kind: 'close', id: overlay }]);
  }
});

test('detaching uses the full native center workspace when available, preserving the draft and agent view', () => {
  reset(); setLayout(workspaceLayout()); state.set(DRAFT, workflow());
  const sidebar = new GraphHost(null); sidebar.popOut(600); sidebar.popOut(600);
  assert.equal(state.get(MAXIMIZED), true); assert.equal(sidebar.detached(), true);
  assert.deepEqual(uiActions, [{ kind: 'command', name: 'layout.select', args: { stack: 'herdr-workflows-workspace', child: 'herdr-workflows-maximized' } }]);
  setLayout(workspaceLayout('herdr-workflows-maximized'));
  const graph = new GraphHost({ workflowGraph: true, maximized: true });
  assert.equal(graph.reconcilePanel(), false);
  graph.dockBack();
  assert.equal(state.get(HOST), null); assert.equal(state.get(MAXIMIZED), false);
  assert.ok(uiActions.some(a => a.name === 'layout.select' && a.args.child === 'main'));
  assert.deepEqual(state.get(DRAFT), workflow());
});

test('Restore floats the map and Maximize returns it to the center without opening duplicate windows', () => {
  reset(); setLayout(workspaceLayout());
  const sidebar = new GraphHost(null); sidebar.popOut(600);
  setLayout(workspaceLayout('herdr-workflows-maximized'));
  const maximized = new GraphHost({ workflowGraph: true, maximized: true });
  maximized.restore(600);
  const overlay = state.get(HOST).overlay;
  assert.equal(state.get(MAXIMIZED), false);
  setLayout(workspaceLayout());
  const floating = new GraphHost({ workflowGraph: true, overlay });
  const before = structuredClone(state.get(HOST));
  maximized.heartbeat(); assert.equal(maximized.reconcilePanel(), true);
  assert.deepEqual(state.get(HOST), before);
  floating.maximize(); floating.maximize();
  assert.equal(state.get(MAXIMIZED), true);
  assert.equal(uiActions.filter(a => a.kind === 'open').length, 1);
  assert.equal(uiActions.filter(a => a.kind === 'close' && a.id === overlay).length, 1);
  setLayout(workspaceLayout('herdr-workflows-maximized'));
  assert.equal(maximized.reconcilePanel(), false);
  assert.equal(state.get(HOST).token, maximized.token);
});

test('closing the sidebar while maximized restores the agent area and leaves the sidebar closed', () => {
  reset(); setLayout(workspaceLayout());
  const sidebar = new GraphHost(null); sidebar.popOut(600);
  setLayout(workspaceLayout('herdr-workflows-maximized'));
  const graph = new GraphHost({ workflowGraph: true, maximized: true });
  setLayout(workspaceLayout('herdr-workflows-maximized', false)); uiActions.length = 0;
  assert.equal(graph.reconcilePanel(), true);
  assert.equal(state.get(HOST), null); assert.equal(state.get(MAXIMIZED), false);
  assert.deepEqual(uiActions, [{ kind: 'command', name: 'layout.select', args: { stack: 'herdr-workflows-workspace', child: 'main' } }]);
});

test('the visible tab bar docks a maximized map when the cached sidebar closes', () => {
  reset(); state.set(HOST, { mode: 'workspace' }); state.set(MAXIMIZED, true); state.set(DRAFT, workflow());
  syncWorkflowPanel({ hidden: true }, { active: 'herdr-workflows' }, { id: 'herdr-workflows-workspace', active: 'herdr-workflows-maximized' });
  assert.equal(state.get(HOST), null); assert.equal(state.get(MAXIMIZED), false);
  assert.deepEqual(uiActions, [{ kind: 'command', name: 'layout.select', args: { stack: 'herdr-workflows-workspace', child: 'main' } }]);
  assert.deepEqual(state.get(DRAFT), workflow());
});

test('tab-bar synchronization leaves an open workflow alone and closes only its owned float on switching panels', () => {
  reset(); state.set(HOST, { mode: 'floating', overlay: 'owned-graph' }); state.set(MAXIMIZED, false);
  syncWorkflowPanel({ hidden: false }, { active: 'herdr-workflows' }, { id: 'herdr-workflows-workspace', active: 'main' });
  assert.equal(uiActions.length, 0); assert.equal(state.get(HOST).overlay, 'owned-graph');
  syncWorkflowPanel({ hidden: false }, { active: 'files' }, { id: 'herdr-workflows-workspace', active: 'main' });
  assert.equal(state.get(HOST), null);
  assert.deepEqual(uiActions, [{ kind: 'close', id: 'owned-graph' }]);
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
