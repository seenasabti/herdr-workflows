import { ordered } from "./graph.js";

// Geometry only: viewing, panning and zooming never change a workflow or run.
export function layoutGraph(steps, mode = "all", selected = null) {
  const width = 264, height = 72, gapX = 32, gapY = 32, padding = 24;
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
  const overview = new Map(nodes.map(n => [n.id, overviewParents(n, parents)]));
  const children = new Map(nodes.map(n => [n.id, []]));
  for (const n of nodes) for (const p of overview.get(n.id)) children.get(p.id).push(n);

  // Separate independent paths before arranging rows. Execution priority stays
  // in n.index; it must not dictate a child's horizontal position.
  const components = [], seen = new Set();
  for (const n of nodes) {
    if (seen.has(n.id)) continue;
    const component = [], pending = [n]; seen.add(n.id);
    while (pending.length) {
      const next = pending.pop(); component.push(next);
      for (const neighbor of [...overview.get(next.id), ...children.get(next.id)]) if (!seen.has(neighbor.id)) {
        seen.add(neighbor.id); pending.push(neighbor);
      }
    }
    components.push(component);
  }
  const edges = [], missing = nodes.flatMap(n => [...new Set(list[n.index].upstream)]
    .filter(id => !byId.has(id)).map(from => ({ from, to: n.id })));
  const totalEdges = nodes.reduce((sum, n) => sum + parents.get(n.id).length, 0);
  let right = padding, bottom = padding;
  for (const component of components) {
    const firstRank = Math.min(...component.map(n => n.rank));
    component.forEach(n => { n.rank -= firstRank; });
    const rows = Array.from({ length: Math.max(...component.map(n => n.rank)) + 1 }, (_, rank) => component.filter(n => n.rank === rank).sort((a, b) => a.index - b.index));
    orderRows(rows, overview, children);
    rows.forEach(row => row.forEach((n, i) => { n.x = (i - (row.length - 1) / 2) * (width + gapX); }));
    for (let pass = 0; pass < 4; pass++) {
      for (const row of rows.slice(1)) alignRow(row, n => overview.get(n.id).filter(p => p.rank < n.rank), width + gapX);
      for (const row of rows.slice(0, -1).reverse()) alignRow(row, n => children.get(n.id).filter(c => c.rank > n.rank), width + gapX);
    }
    const minX = Math.min(...component.map(n => n.x));
    component.forEach(n => { n.x += right - minX; });
    const componentRight = Math.max(...component.map(n => n.x + width));
    const connections = mode === "order" ? overview : parents;
    const lanes = bypassLanes(component, parents, componentRight);
    const tracks = positionRows(rows, parents, lanes, height, gapY, padding);
    bottom = Math.max(bottom, tracks.bottom);
    for (const to of component) {
      const incoming = [...connections.get(to.id)];
      const approach = from => from.rank + 1 === to.rank ? from.x : lanes.get(from.id);
      incoming.sort((a, b) => approach(a) - approach(b));
      incoming.forEach((from, i) => {
        if (mode === "selected" && from.id !== selected && to.id !== selected) return;
        const laneX = from.rank + 1 === to.rank ? null : lanes.get(from.id);
        const portOffset = (i - (incoming.length - 1) / 2) * Math.min(20, (width - 40) / incoming.length);
        edges.push({ from: from.id, to: to.id, invalid: to.rank <= from.rank || unresolved.has(from.id) && unresolved.has(to.id),
          start: { x: from.x + width * (laneX === null ? 0.5 : 0.8), y: from.y + height },
          end: { x: to.x + width / 2 + portOffset, y: to.y }, laneX,
          exitY: laneX === null ? null : tracks.exits.get(from.id),
          entryY: laneX === null ? null : tracks.entries[to.rank].get(from.id) });
      });
    }
    // Include bypass lanes in this component's bounds, so they never run
    // through the next independent path.
    right = Math.max(componentRight, ...lanes.values()) + gapX + 16;
  }
  const rightmostLane = edges.reduce((max, e) => Math.max(max, e.laneX ?? 0), padding);
  return { nodes, edges, missing, totalEdges, width: Math.max(rightmostLane, ...nodes.map(n => n.x + width)) + padding,
    height: bottom + padding };
}

// Distinct sources need distinct horizontal tracks as well as vertical rails.
// Otherwise two real dependencies appear to join before reaching their arrows.
function positionRows(rows, parents, lanes, height, gap, padding) {
  const entries = [], exits = new Map();
  const clearance = 12, spacing = 8;
  let rowTop = 0, bottom = 0;
  for (const [rank, row] of rows.entries()) {
    const incoming = new Set();
    for (const to of row) for (const from of parents.get(to.id)) {
      if (from.rank + 1 !== rank) incoming.add(from.id);
    }
    const sources = [...incoming].sort((a, b) => lanes.get(b) - lanes.get(a));
    const entryDepth = sources.length ? clearance + (sources.length - 1) * spacing : 0;
    const top = rank ? Math.max(rowTop + height + gap, bottom + spacing + entryDepth) : Math.max(padding, entryDepth + spacing);
    entries.push(new Map(sources.map((id, i) => [id, top - clearance - i * spacing])));
    for (const n of row) n.y = top;
    const outgoing = row.filter(n => lanes.has(n.id)).sort((a, b) => b.x - a.x);
    bottom = top + height;
    outgoing.forEach((n, i) => {
      exits.set(n.id, top + height + clearance + i * spacing);
      bottom = exits.get(n.id);
    });
    rowTop = top;
  }
  return { entries, exits, bottom };
}

// A parent's explicit handoff still matters even when another parent already
// waits for it. Omit just its arrow in the execution-order overview.
function overviewParents(node, parents) {
  const incoming = parents.get(node.id);
  if (incoming.length < 2 || node.invalid) return incoming;
  const earliest = Math.min(...incoming.map(p => p.rank));
  const pending = incoming.filter(p => !p.invalid && p.rank > earliest);
  const indirect = new Set();
  while (pending.length) {
    for (const p of parents.get(pending.pop().id)) {
      if (p.invalid || p.rank < earliest || indirect.has(p)) continue;
      indirect.add(p);
      if (p.rank > earliest) pending.push(p);
    }
  }
  return incoming.filter(p => !indirect.has(p));
}

// Long arrows from one source share a rail. A later source can reuse that
// rail once the previous one's last destination is past.
function bypassLanes(component, connections, right) {
  const spans = new Map();
  for (const to of component) for (const from of connections.get(to.id)) {
    if (from.rank + 1 === to.rank) continue;
    const span = spans.get(from.id) ?? { id: from.id, first: from.rank, last: from.rank };
    span.first = Math.min(span.first, to.rank);
    span.last = Math.max(span.last, to.rank);
    spans.set(from.id, span);
  }
  const ends = [], lanes = new Map();
  for (const span of [...spans.values()].sort((a, b) => a.first - b.first)) {
    let lane = ends.findIndex(last => last < span.first);
    if (lane < 0) lane = ends.length;
    ends[lane] = span.last;
    lanes.set(span.id, right + 20 + 14 * lane);
  }
  return lanes;
}

// Barycentric sweeps reduce avoidable crossings without changing execution
// order. Keep the best ordering so a later sweep cannot undo an improvement.
function orderRows(rows, parents, children) {
  if (rows.every(row => row.length <= 1)) return;
  const positions = () => new Map(rows.flatMap(row => row.map((n, i) => [n.id, (i + 0.5) / row.length])));
  const score = () => {
    const pos = positions();
    let cost = 0;
    for (const [rank, row] of rows.entries()) {
      const next = rows[rank + 1] ?? [], slots = new Map(next.map((n, i) => [n.id, i]));
      const hits = Array(next.length).fill(0), rightOf = Array(next.length);
      for (const from of row) {
        // Count earlier sources ending to the right of this destination.
        // Comparing every pair of edges stalls dense fan-ins on first paint.
        let count = 0;
        for (let i = next.length - 1; i >= 0; i--) { rightOf[i] = count; count += hits[i]; }
        for (const to of children.get(from.id)) {
          if (to.rank <= rank) continue;
          cost += Math.abs(pos.get(from.id) - pos.get(to.id));
          if (to.rank !== rank + 1) continue;
          const slot = slots.get(to.id);
          cost += 2000 * rightOf[slot];
          hits[slot]++;
        }
      }
    }
    return cost;
  };
  let best = rows.map(row => [...row]), bestScore = score();
  for (let pass = 0; pass < 8; pass++) {
    const down = pass % 2 === 0, pos = positions();
    for (const row of down ? rows : [...rows].reverse()) {
      if (row.length < 2) continue;
      const centers = new Map(row.map(n => {
        const neighbors = (down ? parents : children).get(n.id).filter(p => down ? p.rank < n.rank : p.rank > n.rank);
        return [n.id, neighbors.length ? neighbors.reduce((sum, p) => sum + pos.get(p.id), 0) / neighbors.length : pos.get(n.id)];
      }));
      row.sort((a, b) => centers.get(a.id) - centers.get(b.id) || pos.get(a.id) - pos.get(b.id));
      row.forEach((n, i) => pos.set(n.id, (i + 0.5) / row.length));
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

export function graphCamera(layout, width, height, camera = null, readingNode = null) {
  if (camera && !camera.fit) return { ...camera };
  const fit = Math.max(0.001, Math.min(1, (width - 24) / layout.width, (height - 24) / layout.height));
  const scale = camera?.fit || !readingNode ? fit : Math.max(fit, Math.min(0.95, (width - 24) / readingNode.width, (height - 24) / readingNode.height));
  function offset(viewport, extent, center) {
    const extra = viewport - extent * scale;
    if (extra >= 0) return extra / 2;
    return Math.max(extra, Math.min(0, viewport / 2 - center * scale));
  }
  return { scale, x: offset(width, layout.width, readingNode ? readingNode.x + readingNode.width / 2 : 0),
    y: offset(height, layout.height, readingNode ? readingNode.y + readingNode.height / 2 : 0) };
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
