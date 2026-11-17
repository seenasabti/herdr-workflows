import { ordered } from "./graph.js";

// Geometry only: viewing, panning and zooming never change a workflow or run.
export function layoutGraph(steps) {
  const width = 176, height = 76, gapX = 40, gapY = 56, padding = 26;
  const unique = steps.filter((s, i) => steps.findIndex(x => x.id === s.id) === i);
  const list = ordered(unique), ids = new Set(list.map(s => s.id));
  const ranks = new Map(), unresolved = new Set();
  for (;;) {
    const next = list.find(s => !ranks.has(s.id) && s.upstream.filter(id => ids.has(id)).every(id => ranks.has(id)));
    if (!next) break;
    ranks.set(next.id, Math.max(-1, ...next.upstream.filter(id => ids.has(id)).map(id => ranks.get(id))) + 1);
  }
  // Still draw an invalid draft, including cycles, so its connections can be fixed.
  let fallback = Math.max(-1, ...ranks.values()) + 1;
  for (const s of list) if (!ranks.has(s.id)) { ranks.set(s.id, fallback++); unresolved.add(s.id); }
  const nodes = list.map((s, index) => ({ id: s.id, index, rank: ranks.get(s.id), width, height, x: 0, y: 0, invalid: unresolved.has(s.id) || s.upstream.some(id => !ids.has(id)) }));
  const byId = new Map(nodes.map(n => [n.id, n]));
  const parents = new Map(nodes.map(n => [n.id, [...new Set(list[n.index].upstream)].map(id => byId.get(id)).filter(Boolean)]));
  const children = new Map(nodes.map(n => [n.id, []]));
  for (const n of nodes) for (const p of parents.get(n.id)) children.get(p.id).push(n);

  // Separate independent paths before arranging rows. Execution priority stays
  // in n.index; it must not dictate a child's horizontal position.
  const components = [], seen = new Set();
  for (const n of nodes) {
    if (seen.has(n.id)) continue;
    const component = [], pending = [n]; seen.add(n.id);
    while (pending.length) {
      const next = pending.pop(); component.push(next);
      for (const neighbor of [...parents.get(next.id), ...children.get(next.id)]) if (!seen.has(neighbor.id)) {
        seen.add(neighbor.id); pending.push(neighbor);
      }
    }
    components.push(component);
  }
  const edges = [], missing = [];
  let right = padding;
  for (const component of components) {
    const firstRank = Math.min(...component.map(n => n.rank));
    component.forEach(n => { n.rank -= firstRank; n.y = padding + n.rank * (height + gapY); });
    const rows = Array.from({ length: Math.max(...component.map(n => n.rank)) + 1 }, (_, rank) => component.filter(n => n.rank === rank).sort((a, b) => a.index - b.index));
    const links = component.flatMap(to => parents.get(to.id).filter(from => from.rank < to.rank).map(from => ({ from, to })));
    orderRows(rows, links, parents, children);
    rows.forEach(row => row.forEach((n, i) => { n.x = (i - (row.length - 1) / 2) * (width + gapX); }));
    for (let pass = 0; pass < 4; pass++) {
      for (const row of rows.slice(1)) alignRow(row, n => parents.get(n.id).filter(p => p.rank < n.rank), width + gapX);
      for (const row of rows.slice(0, -1).reverse()) alignRow(row, n => children.get(n.id).filter(c => c.rank > n.rank), width + gapX);
    }
    const minX = Math.min(...component.map(n => n.x));
    component.forEach(n => { n.x += right - minX; });
    const componentRight = Math.max(...component.map(n => n.x + width));
    let lanes = 0;
    for (const to of component) for (const parent of new Set(list[to.index].upstream)) {
      const from = byId.get(parent);
      if (!from) { missing.push({ from: parent, to: to.id }); continue; }
      const bypass = to.rank !== from.rank + 1;
      edges.push({ from: parent, to: to.id, invalid: to.rank <= from.rank || unresolved.has(parent) && unresolved.has(to.id),
        start: { x: from.x + width / 2, y: from.y + height }, end: { x: to.x + width / 2, y: to.y },
        laneX: bypass ? componentRight + 22 + 14 * lanes++ : null });
    }
    // Include bypass lanes in this component's bounds, so they never run
    // through the next independent path.
    right = componentRight + (lanes ? 22 + 14 * (lanes - 1) : 0) + gapX + 16;
  }
  return { nodes, edges, missing, width: (nodes.length ? right - gapX - 16 : padding) + padding, height: Math.max(padding, ...nodes.map(n => n.y + height)) + padding };
}

// Barycentric sweeps reduce avoidable crossings without changing execution
// order. Keep the best ordering so a later sweep cannot undo an improvement.
function orderRows(rows, links, parents, children) {
  const positions = () => new Map(rows.flatMap(row => row.map((n, i) => [n.id, (i + 0.5) / row.length])));
  const score = () => {
    const pos = positions();
    let cost = 0;
    for (const edge of links) {
      cost += Math.abs(pos.get(edge.from.id) - pos.get(edge.to.id));
      if (edge.to.rank !== edge.from.rank + 1) continue;
      for (const other of links) if (other.from.rank === edge.from.rank && other.to.rank === edge.to.rank
        && (pos.get(edge.from.id) - pos.get(other.from.id)) * (pos.get(edge.to.id) - pos.get(other.to.id)) < 0) cost += 1000;
    }
    return cost;
  };
  let best = rows.map(row => [...row]), bestScore = score();
  for (let pass = 0; pass < 8; pass++) {
    const down = pass % 2 === 0;
    for (const row of down ? rows : [...rows].reverse()) {
      const pos = positions(), previous = new Map(row.map((n, i) => [n.id, i]));
      const center = n => {
        const neighbors = (down ? parents : children).get(n.id).filter(p => down ? p.rank < n.rank : p.rank > n.rank);
        return neighbors.length ? neighbors.reduce((sum, p) => sum + pos.get(p.id), 0) / neighbors.length : pos.get(n.id);
      };
      row.sort((a, b) => center(a) - center(b) || previous.get(a.id) - previous.get(b.id));
    }
    const next = score();
    if (next < bestScore) { bestScore = next; best = rows.map(row => [...row]); }
  }
  rows.splice(0, rows.length, ...best);
}

function alignRow(row, neighbors, separation) {
  // Least-squares placement under a minimum spacing constraint: keep single
  // paths straight and center forks/joins without pushing nodes into others.
  const blocks = [];
  row.forEach((n, i) => {
    const near = neighbors(n), target = near.length ? near.reduce((sum, p) => sum + p.x, 0) / near.length : n.x;
    blocks.push({ start: i, end: i, sum: target - i * separation, count: 1 });
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1], a = blocks[blocks.length - 2];
      if (a.sum / a.count <= b.sum / b.count) break;
      blocks.splice(-2, 2, { start: a.start, end: b.end, sum: a.sum + b.sum, count: a.count + b.count });
    }
  });
  for (const block of blocks) for (let i = block.start; i <= block.end; i++) row[i].x = block.sum / block.count + i * separation;
}

export function graphCamera(layout, width, height, camera = null) {
  if (camera) return { ...camera };
  const scale = Math.min(1, (width - 24) / layout.width, (height - 24) / layout.height);
  return { scale: Math.max(0.01, scale), x: (width - layout.width * scale) / 2, y: (height - layout.height * scale) / 2 };
}
export function zoomCamera(camera, factor, anchor, minScale = 0.1) {
  const scale = Math.min(2, Math.max(minScale, camera.scale * factor)), ratio = scale / camera.scale;
  return { scale, x: anchor.x - (anchor.x - camera.x) * ratio, y: anchor.y - (anchor.y - camera.y) * ratio };
}
export function revealNode(camera, node, width, height) {
  if (!node) return camera;
  const left = node.x * camera.scale + camera.x, top = node.y * camera.scale + camera.y;
  const w = node.width * camera.scale, h = node.height * camera.scale;
  return { ...camera,
    x: left < 12 || left + w > width - 12 ? width / 2 - (node.x + node.width / 2) * camera.scale : camera.x,
    y: top < 12 || top + h > height - 12 ? height / 2 - (node.y + node.height / 2) * camera.scale : camera.y };
}
