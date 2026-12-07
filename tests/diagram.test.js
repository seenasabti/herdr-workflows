import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutGraph, graphCamera, zoomCamera, revealNode } from '../mods/herdr-workflows/diagram.js';

const step = (id, upstream = []) => ({ id, upstream, name: id, prompt: `Task ${id}`, agent: 'codex' });
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} ≈ ${b}`);

test('diamond graph separates branches, centers the join, and preserves workflow settings', () => {
  const steps = [step('root'), step('left', ['root']), step('right', ['root']), step('join', ['left', 'right'])];
  const before = structuredClone(steps), graph = layoutGraph(steps), [root, left, right, join] = graph.nodes;
  assert.deepEqual(steps, before);
  assert.deepEqual(graph.nodes.map(n => n.rank), [0, 1, 1, 2]);
  assert.ok(left.x + left.width < right.x);
  close(root.x, join.x);
  close(root.x, (left.x + right.x) / 2);
  assert.equal(graph.edges.length, 4);
  for (const edge of graph.edges) {
    const a = graph.nodes.find(n => n.id === edge.from), b = graph.nodes.find(n => n.id === edge.to);
    close(edge.start.x, a.x + a.width / 2); close(edge.start.y, a.y + a.height);
    assert.ok(edge.end.x > b.x && edge.end.x < b.x + b.width); close(edge.end.y, b.y);
    assert.equal(edge.laneX, null); assert.equal(edge.invalid, false);
  }
  assert.ok(graph.edges.find(e => e.from === 'left').end.x < graph.edges.find(e => e.from === 'right').end.x);
});

test('long connections bypass intermediate nodes and independent roots remain visible', () => {
  const graph = layoutGraph([step('a'), step('b', ['a']), step('c', ['b', 'a']), step('independent')], 'all');
  const edge = graph.edges.find(e => e.from === 'a' && e.to === 'c');
  assert.ok(edge.laneX > Math.max(...graph.nodes.filter(n => n.id !== 'independent').map(n => n.x + n.width)));
  assert.ok(edge.laneX < graph.nodes.find(n => n.id === 'independent').x);
  assert.ok(edge.laneX < graph.width);
  assert.equal(graph.nodes.find(n => n.id === 'independent').rank, 0);
  for (const n of graph.nodes) {
    assert.ok(n.x >= 0 && n.y >= 0 && n.x + n.width <= graph.width && n.y + n.height <= graph.height);
    for (const other of graph.nodes.filter(o => o.id !== n.id && o.rank === n.rank)) {
      assert.ok(n.x + n.width <= other.x || other.x + other.width <= n.x);
    }
  }
});

test('interleaved priorities keep independent paths in straight separate columns', () => {
  // The reported screenshot: Step 2 → Step 5 and Step 3 → Step 1 → Step 4.
  const steps = [step('Step 2'), step('Step 1', ['Step 3']), step('Step 3'), step('Step 4', ['Step 1']), step('Step 5', ['Step 2'])];
  const before = structuredClone(steps), graph = layoutGraph(steps), node = id => graph.nodes.find(n => n.id === id);
  close(node('Step 2').x, node('Step 5').x);
  close(node('Step 3').x, node('Step 1').x); close(node('Step 1').x, node('Step 4').x);
  assert.ok(node('Step 2').x + node('Step 2').width < node('Step 3').x);
  assert.ok(graph.edges.every(e => e.start.x === e.end.x));
  assert.deepEqual(graph.nodes.map(n => n.id), ['Step 2', 'Step 3', 'Step 1', 'Step 4', 'Step 5']);
  assert.deepEqual(steps, before);
});

test('connected branches stay aligned when scheduler priorities would cross their children', () => {
  const graph = layoutGraph([step('root'), step('a', ['root']), step('b', ['root']), step('c', ['b']), step('d', ['a']), step('join', ['c', 'd'])]);
  const node = id => graph.nodes.find(n => n.id === id);
  close(node('a').x, node('d').x); close(node('b').x, node('c').x);
  assert.ok((node('a').x - node('b').x) * (node('d').x - node('c').x) > 0);
  close(node('root').x, node('join').x);
  // Display placement may differ from the runner's order; its priority is intact.
  assert.ok(node('c').index < node('d').index);
});

test('bypass edges reserve space before the next independent component', () => {
  const graph = layoutGraph([step('a'), step('b', ['a']), step('c', ['b', 'a']), step('x'), step('y', ['x']), step('z', ['x', 'y'])], 'all');
  const node = id => graph.nodes.find(n => n.id === id);
  const firstLane = graph.edges.find(e => e.from === 'a' && e.to === 'c').laneX;
  const secondLane = graph.edges.find(e => e.from === 'x' && e.to === 'z').laneX;
  assert.ok(firstLane < node('x').x && firstLane < node('y').x && firstLane < node('z').x);
  assert.ok(secondLane > node('x').x + node('x').width && secondLane < graph.width);
});

test('cyclic and dangling drafts render finite nodes and expose invalid connections', () => {
  const graph = layoutGraph([step('a', ['b']), step('b', ['a']), step('dangling', ['missing']), step('self', ['self']), step('a')]);
  assert.equal(graph.nodes.length, 4);
  assert.ok(graph.nodes.every(n => Number.isFinite(n.x) && Number.isFinite(n.y) && n.invalid));
  assert.deepEqual(graph.missing, [{ from: 'missing', to: 'dangling' }]);
  assert.equal(graph.edges.length, 3);
  assert.ok(graph.edges.every(e => e.invalid));
  assert.ok(graph.edges.find(e => e.from === 'self').laneX);
});

test('empty graphs and very long chains can be fit inside a narrow viewport', () => {
  assert.deepEqual(layoutGraph([]).nodes, []);
  const graph = layoutGraph(Array.from({ length: 50 }, (_, i) => step(String(i), i ? [String(i - 1)] : [])));
  const camera = graphCamera(graph, 252, 220);
  assert.ok(camera.scale > 0 && camera.scale < 1);
  for (const node of graph.nodes) {
    assert.ok(node.x * camera.scale + camera.x >= 0);
    assert.ok(node.y * camera.scale + camera.y >= 0);
    assert.ok((node.x + node.width) * camera.scale + camera.x <= 252);
    assert.ok((node.y + node.height) * camera.scale + camera.y <= 220);
  }
});

test('zoom holds the graph point under the pointer and clamps excessive zoom', () => {
  const camera = { scale: 0.5, x: 12, y: -80 }, anchor = { x: 134, y: 110 };
  const zoomed = zoomCamera(camera, 1.5, anchor);
  close((anchor.x - camera.x) / camera.scale, (anchor.x - zoomed.x) / zoomed.scale);
  close((anchor.y - camera.y) / camera.scale, (anchor.y - zoomed.y) / zoomed.scale);
  assert.equal(zoomCamera(camera, 100, anchor).scale, 2);
  assert.equal(zoomCamera(camera, 0.001, anchor).scale, 0.1);
  assert.deepEqual(camera, { scale: 0.5, x: 12, y: -80 });
});

test('selecting an offscreen node reveals it without moving a visible node', () => {
  const camera = { scale: 1, x: 0, y: 0 }, node = { x: 30, y: 30, width: 176, height: 76 };
  assert.deepEqual(revealNode(camera, node, 300, 200), camera);
  const revealed = revealNode(camera, { ...node, x: 500, y: 900 }, 300, 200);
  close(500 + 88 + revealed.x, 150); close(900 + 38 + revealed.y, 100);
  assert.deepEqual(revealNode(camera, undefined, 300, 200), camera);
});

test('the release workflow overview shows the fork and join while every explicit handoff stays inspectable', () => {
  const inputs = [[], [1], [1, 2], [1, 2, 3], [3, 4], [5, 4], [4, 6], [4, 7, 5],
    [1, 3, 4, 8], [4, 5, 6, 7, 8, 9], [1, 3, 4, 5, 6, 9], [4, 5, 6, 7, 8, 9, 10, 11]];
  const steps = inputs.map((upstream, i) => step(String(i + 1), upstream.map(String)));
  const snapshot = structuredClone(steps), overview = layoutGraph(steps, 'order'), all = layoutGraph(steps);
  const pairs = edges => edges.map(e => e.from + '-' + e.to).sort();
  const saved = steps.flatMap(to => to.upstream.map(from => ({ from, to: to.id })));
  assert.deepEqual(pairs(overview.edges), ['1-2', '2-3', '3-4', '4-5', '5-6', '6-7', '7-8', '8-9', '9-10', '9-11', '10-12', '11-12'].sort());
  assert.ok(overview.edges.every(e => e.laneX === null));
  assert.equal(overview.totalEdges, 39);
  assert.deepEqual(pairs(all.edges), pairs(saved));
  assert.deepEqual(all.nodes, overview.nodes);
  const rootRails = all.edges.filter(e => e.from === '1' && e.laneX !== null);
  assert.ok(rootRails.length > 1 && rootRails.every(e => e.laneX === rootRails[0].laneX));
  for (const { id } of steps) {
    const focused = layoutGraph(steps, 'selected', id);
    assert.deepEqual(focused.nodes, all.nodes);
    assert.deepEqual(pairs(focused.edges), pairs(saved.filter(e => e.from === id || e.to === id)));
  }
  // In the reported graph, 4 and 5 both feed 8 via long arrows. Two
  // different sources must never share a horizontal approach to a row.
  const entries = new Map();
  for (const edge of all.edges.filter(e => e.laneX !== null)) {
    assert.ok(edge.start.y < edge.exitY && edge.exitY < edge.entryY && edge.entryY < edge.end.y);
    assert.equal(entries.get(edge.entryY) ?? edge.from, edge.from);
    entries.set(edge.entryY, edge.from);
  }
  assert.deepEqual(steps, snapshot);
});

test('overview keeps a long dependency when the other parent has no path from its source', () => {
  const graph = layoutGraph([step('a'), step('b'), step('c', ['b']), step('d', ['c']), step('e', ['d', 'a'])], 'order');
  assert.equal(graph.edges.length, 4);
  assert.ok(graph.edges.find(e => e.from === 'a' && e.to === 'e').laneX > 0);
});

test('large graphs open at reading size around the selected step and Fit still shows the whole workflow', () => {
  const layout = layoutGraph(Array.from({ length: 80 }, (_, i) => step(String(i), i ? [String(i - 1)] : [])));
  const width = 300, height = 210, node = layout.nodes[66];
  const initial = graphCamera(layout, width, height, null, node);
  assert.ok(initial.scale >= 0.9);
  assert.deepEqual(revealNode(initial, node, width, height), initial);
  const fit = graphCamera(layout, width, height, { fit: true }, node);
  assert.ok(fit.scale * layout.height <= height);
  assert.ok(fit.scale < initial.scale);
  assert.deepEqual(graphCamera(layout, width, height, initial, layout.nodes[0]), initial);
});
