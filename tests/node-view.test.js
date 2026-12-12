import test from 'node:test';
import assert from 'node:assert/strict';

const { div, PathBuilder, pathTo } = await import('./gpui-stub.js');
const { default: Workflows } = await import('../mods/herdr-workflows/main.js');
const { nodeView } = await import('../mods/herdr-workflows/node-view.js');
const { reset, state } = await import('./herdr-stub.js');
const { setTheme, theme } = await import('./ui-herdr-stub.js');
const { workflowTheme } = await import('../mods/herdr-workflows/ui.js');
PathBuilder.stroke = PathBuilder.fill = div;
globalThis.window = { paint_path: div };

test('graph edges, nodes and list numbers follow the active accent pair on redraw', t => {
  t.after(() => setTheme());
  const steps = ['a', 'b'].map((id, i) => ({ id, name: id, prompt: 'Check', agent: 'codex', upstream: i ? ['a'] : [] }));
  const view = Object.assign(Object.create(Workflows.prototype), { w: { steps }, selected: 'a', agents: [], width: 500 });
  const paths = [];
  t.mock.method(window, 'paint_path', (_path, color) => { paths.push(color); return div(); });
  for (const [accent, ink] of [['#20c997', '#101010'], ['#214c76', '#ffffff']]) {
    setTheme({ accent, accent_foreground: ink });
    const node = pathTo(nodeView(view, null, 400), el => el.id === 'wf-node-a').at(-1);
    const row = pathTo(view.linearView(null), el => el.id === 'wf-step-a').at(-1);
    assert.deepEqual(paths.slice(-2), [accent, accent]);
    assert.equal(node.values.border_color, accent);
    assert.equal(row.values.border_color, accent);
    assert.equal(row.nodes[0].values.bg, accent);
    assert.equal(row.nodes[0].values.text_color, ink);
    assert.equal(workflowTheme().accent, theme().solid);
  }
  setTheme({ accent: '#555555' });
  assert.equal(workflowTheme().nodeAccent, theme().solid);
  assert.equal(workflowTheme().nodeAccentForeground, theme().solid_foreground);
});

test('graph and list hovers show the current authored TL;DR or a step-specific legacy sentence', () => {
  const brief = 'Work in the selected project. Deliver the release.';
  const instructions = 'Read the full plan and record each check.';
  const steps = [
    { id: 'plan', prompt: 'TL;DR: Write the release plan.\r\n\r\n' + instructions },
    { id: 'build', prompt: brief + '\n\nImplement the export. ' + instructions },
    { id: 'check', prompt: brief + '\n\nVerify the export on Windows. ' + instructions },
    { id: 'new', prompt: '  ' }
  ].map(s => ({ ...s, name: s.id, agent: 'codex', upstream: [] }));
  const view = Object.assign(Object.create(Workflows.prototype), { w: { steps }, agents: [], width: 500 });
  const expected = ['TL;DR · Write the release plan.', 'TL;DR · Implement the export.',
    'TL;DR · Verify the export on Windows.', 'No prompt available'];
  for (const [tree, prefix] of [[nodeView(view, null, 400), 'wf-node-'], [view.linearView(null), 'wf-step-']]) {
    for (const [index, step] of steps.entries()) {
      const hover = pathTo(tree, el => el.id === prefix + step.id).at(-1).values.tooltip;
      assert.ok(hover.split('\n').includes(expected[index]));
      assert.ok(!hover.includes(instructions));
    }
  }
  steps[0].prompt = 'TL;DR: Check the revised plan.\n\n' + instructions;
  const hover = pathTo(nodeView(view, null, 400), el => el.id === 'wf-node-plan').at(-1).values.tooltip;
  assert.ok(hover.includes('TL;DR · Check the revised plan.'));
  assert.ok(hover.includes('Run order: 1 of 4'));
});

test('graph controls filter live dependencies, keep a readable initial viewport, and explicitly fit on resize', () => {
  reset();
  const steps = Array.from({ length: 20 }, (_, i) => ({
    id: String(i), name: 'Review the release from a clean checkout', agent: 'codex', prompt: 'Verify release', timeout: 10,
    upstream: i < 2 ? (i ? ['0'] : []) : [String(i - 1), '0']
  }));
  const view = Object.assign(Object.create(Workflows.prototype), {
    w: { id: 'test', steps }, agents: [], presentation: 'graph', selected: '5', revealNode: '5',
    width: 450, host: { floating: false }, runner: { deletion() {} }
  });
  const cx = { notify() {} };
  const click = (tree, id) => pathTo(tree, el => el.id === id).at(-1).handlers.click[0]({}, cx);
  view.graph();
  assert.ok(!view.camera, 'restoring the selection before the first size callback must keep auto framing');
  view.canvasWidth = 430; view.canvasHeight = 380;
  let tree = view.graph();
  assert.ok(view.graphFrame.camera.scale >= 0.9);
  assert.equal(view.graphFrame.layout.edges.length, 37);
  state.set('herdr-workflows.graph-links.v1', 'overview');
  tree = view.graph();
  assert.equal(view.graphFrame.layout.edges.length, 37, 'the old default must also open with every listed prerequisite');
  assert.ok(pathTo(tree, el => el.id === 'wf-graph-links-all').at(-1).values.selected);
  const layout = view.graphFrame.layout;
  click(tree, 'wf-zoom-in');
  tree = view.graph();
  assert.equal(view.graphFrame.layout, layout, 'zoom reuses geometry');
  click(tree, 'wf-graph-links-order');
  tree = view.graph();
  assert.equal(view.graphFrame.layout.edges.length, 19);
  click(tree, 'wf-graph-links-all');
  tree = view.graph();
  assert.equal(view.graphFrame.layout.edges.length, 37);
  click(tree, 'wf-graph-links-selected');
  tree = view.graph();
  assert.equal(view.graphFrame.layout.edges.length, 3);
  view.selected = '0'; view.revealNode = '0';
  tree = view.graph();
  assert.equal(view.graphFrame.layout.edges.length, 19);
  click(tree, 'wf-fit-graph');
  view.graph();
  const fitted = view.graphFrame.camera.scale;
  assert.ok(fitted * view.graphFrame.layout.height <= view.canvasHeight);
  view.canvasHeight *= 2;
  view.graph();
  assert.ok(view.graphFrame.camera.scale > fitted);
});

test('painted paths leave each listed prerequisite and put an arrowhead on its dependent card', t => {
  const paths = [], tips = [];
  t.mock.method(PathBuilder, 'stroke', width => {
    let path;
    return {
      move_to(x, y) { path = [[x, y]]; if (width !== 1) paths.push(path); return this; },
      line_to(x, y) { path.push([x, y]); return this; },
      curve_to(x, y) { return this.line_to(x, y); },
      cubic_bezier_to(x, y) { return this.line_to(x, y); },
      build() {}
    };
  });
  t.mock.method(PathBuilder, 'fill', () => ({
    add_polygon(points) { tips.push(points); }, build() {}
  }));
  const steps = [[], ['0'], ['0', '1'], ['2'], ['0', '1', '2', '3']].map((upstream, i) => ({
    id: String(i), name: 'Step ' + i, upstream, agent: 'codex', prompt: 'Verify'
  }));
  const view = { w: { id: 'joins', steps }, agents: [], selected: '4', width: 600, camera: { x: -44, y: 17, scale: 0.8 } };
  const tree = nodeView(view, null, 530);
  const cards = steps.map(({ id }) => ({ id, ...pathTo(tree, el => el.id === 'wf-node-' + id).at(-1).values }));
  const cardAt = ([x, y], source) => cards.find(card => x > card.left && x < card.left + card.w
    && Math.abs(y - card.top - (source ? card.h : 0)) < 1e-8).id;
  const actual = paths.map(points => {
    const [x, y] = points.at(-1);
    const triangle = tips.find(([[left, base], [right], [tipX, tipY]]) =>
      left < x && right > x && base < y && tipY > y && Math.abs(tipX - x) < 1e-8);
    assert.ok(triangle, 'stroke must end inside its arrowhead');
    return cardAt(points[0], true) + '→' + cardAt(triangle[2], false);
  });
  const listed = steps.flatMap(s => s.upstream.map(p => p + '→' + s.id));
  assert.equal(tips.length, listed.length);
  assert.deepEqual(actual.sort(), listed.sort());
});
