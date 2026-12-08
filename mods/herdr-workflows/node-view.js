import { div, PathBuilder } from "gpui-kit";
import { h_flex, Button } from "gpui-base";
import { layoutGraph, graphCamera, zoomCamera, revealNode } from "./diagram.js";
import { workflowTheme, icon, tint, colorFor, titles, statusIcon, promptPreviews } from "./ui.js";
import { tuningSummary } from "./execution.js";

const pathElement = (path, color, width, height) => window.paint_path(path.build(), color).absolute().left(0).top(0).w(width).h(height);

export function zoomGraph(view, factor, anchor) {
  const frame = view.graphFrame;
  if (!frame) return;
  const current = view.camera && !view.camera.fit ? view.camera : frame.camera;
  const minimum = Math.min(0.15, graphCamera(frame.layout, frame.width, frame.height).scale);
  view.camera = zoomCamera(current, factor, anchor ?? { x: frame.width / 2, y: frame.height / 2 }, minimum);
  view.panning = null;
}

export function fitGraph(view) {
  view.camera = { fit: true };
  view.panning = null;
  view.revealNode = null;
}

export function nodeView(view, latest, height, mode = "all") {
  const t = workflowTheme(), width = view.canvasWidth ?? Math.max(220, view.width - 26);
  const previous = view.graphFrame;
  const key = JSON.stringify([mode, mode === "selected" ? view.selected : null, view.w.steps.map(s => [s.id, s.upstream])]);
  const layout = previous?.key === key ? previous.layout : layoutGraph(view.w.steps, mode, view.selected);
  const selectedNode = layout.nodes.find(n => n.id === view.selected) ?? layout.nodes[0];
  let camera = graphCamera(layout, width, height, view.camera, selectedNode);
  if (view.revealNode) {
    if (view.camera && !view.camera.fit) view.camera = camera = revealNode(camera, selectedNode, width, height);
    else if (!view.camera && previous?.workflow === view.w.id && previous.width === width && previous.height === height) {
      const revealed = revealNode(previous.camera, selectedNode, width, height);
      if (revealed.x !== camera.x || revealed.y !== camera.y) view.camera = camera = revealed;
    }
    view.revealNode = null;
  }
  view.graphFrame = { workflow: view.w.id, key, layout, width, height, camera };
  const point = p => ({ x: p.x * camera.scale + camera.x, y: p.y * camera.scale + camera.y });
  const steps = new Map(view.w.steps.map(s => [s.id, s])), liveSteps = new Map(latest?.steps.map(s => [s.id, s]));
  const previews = promptPreviews(view.w.steps);
  const layers = new Map(), connected = new Set();
  for (const edge of layout.edges) {
    const parentStatus = liveSteps.get(edge.from)?.status;
    const selected = edge.to === view.selected || edge.from === view.selected;
    if (selected) { connected.add(edge.from); connected.add(edge.to); }
    const color = edge.invalid ? t.blocked : selected ? t.nodeAccent : parentStatus === "complete" ? colorFor("complete") : tint(t.canvas, t.muted, 0.55);
    const priority = edge.invalid ? 2 : selected ? 1 : 0, key = priority + color;
    if (!layers.has(key)) layers.set(key, { color, priority, path: PathBuilder.stroke(selected ? 1.8 : 1.4), arrows: PathBuilder.fill() });
    const { path, arrows } = layers.get(key), a = point(edge.start), b = point(edge.end), middle = (a.y + b.y) / 2;
    const tip = 6 * Math.min(1.4, camera.scale);
    path.move_to(a.x, a.y);
    if (edge.laneX === null) path.cubic_bezier_to(b.x, b.y - tip / 2, a.x, middle, b.x, middle);
    else {
      const lane = edge.laneX * camera.scale + camera.x, bend = 4 * camera.scale;
      const exit = edge.exitY * camera.scale + camera.y, entry = edge.entryY * camera.scale + camera.y;
      const turn = entry > exit ? bend : -bend;
      path.line_to(a.x, exit - bend).curve_to(a.x + bend, exit, a.x, exit);
      path.line_to(lane - bend, exit).curve_to(lane, exit + turn, lane, exit);
      path.line_to(lane, entry - turn).curve_to(lane - bend, entry, lane, entry);
      path.line_to(b.x + bend, entry).curve_to(b.x, entry + bend, b.x, entry);
      path.line_to(b.x, b.y - tip / 2);
    }
    arrows.add_polygon([[b.x - tip * 0.6, b.y - tip], [b.x + tip * 0.6, b.y - tip], [b.x, b.y]], true);
  }
  // A quiet grid gives the canvas depth without competing with the connections.
  const grid = PathBuilder.stroke(1), spacing = 24 * Math.max(0.75, camera.scale);
  for (let x = (camera.x % spacing + spacing) % spacing; x < width; x += spacing) {
    for (let y = (camera.y % spacing + spacing) % spacing; y < height; y += spacing) grid.move_to(x, y).line_to(x + 1, y);
  }
  return div().id("wf-node-canvas").relative().size_full().min_h(0).min_w(0).overflow_hidden().rounded(9)
    .border_1().border_color(t.border).bg(tint(t.canvas, t.surface, 0.3))
    .tooltip("Drag the background or scroll to pan · Pinch or Ctrl/Cmd-scroll to zoom · Double-click to fit")
    .when(view.panning, el => el.cursor_grabbing()).when(!view.panning, el => el.cursor_grab())
    .on_size_change((size, cx) => {
      if (Math.abs((view.canvasWidth ?? 0) - size.width) >= 1 || Math.abs((view.canvasHeight ?? 0) - size.height) >= 1) {
        view.canvasWidth = size.width; view.canvasHeight = size.height; cx.notify();
      }
    })
    .on_mouse_down("left", (e, cx) => {
      if (e.click_count === 2) fitGraph(view);
      else {
        view.panning = { position: e.position, camera }; view.camera = camera;
      }
      view.handle.focus(); cx.stop_propagation(); cx.notify();
    })
    .on_mouse_move((e, cx) => {
      if (!view.panning) return;
      const start = view.panning;
      view.camera = { ...start.camera, x: start.camera.x + e.position.x - start.position.x, y: start.camera.y + e.position.y - start.position.y }; cx.notify();
    })
    .on_mouse_up("left", (_e, cx) => { if (view.panning) { view.panning = null; cx.notify(); } })
    .on_hover((hovered, cx) => { if (!hovered && view.panning) { view.panning = null; cx.notify(); } })
    .on_scroll_wheel((e, cx) => {
      if (e.modifiers.control || e.modifiers.platform) zoomGraph(view, Math.exp(e.delta.y * 0.006), e.local_position);
      else {
        const current = view.camera && !view.camera.fit ? view.camera : camera;
        view.camera = { ...current, x: current.x + e.delta.x, y: current.y + e.delta.y };
      }
      cx.stop_propagation(); cx.notify();
    })
    .on_pinch((e, cx) => { zoomGraph(view, 1 + e.delta, e.local_position); cx.stop_propagation(); cx.notify(); })
    .child(pathElement(grid, tint(t.canvas, t.muted, 0.18), width, height))
    .children([...layers.values()].sort((a, b) => a.priority - b.priority).flatMap(({ color, path, arrows }) =>
      [pathElement(path, color, width, height), pathElement(arrows, color, width, height)]))
    .children(layout.nodes.map(n => {
      const s = steps.get(n.id), selected = n.id === view.selected;
      const live = liveSteps.get(n.id), agent = view.agents.find(a => a.key === s.agent);
      const incomplete = n.invalid || !s.name.trim() || !s.prompt.trim() || !s.agent;
      const model = agent?.models?.find(m => m.id === s.model)?.name ?? (s.model || "Default model");
      const scale = camera.scale, p = point(n);
      const agentName = agent?.name ?? (s.agent || "Choose an agent");
      const waitsFor = s.upstream.map(id => steps.get(id)?.name || "Missing step").join("\n  ");
      const tooltip = [
        s.name || "Unnamed step", previews.get(s.id), `Run order: ${n.index + 1} of ${layout.nodes.length}`,
        waitsFor ? "Waits for\n  " + waitsFor : "No prerequisites", `${agentName} · ${model}`, tuningSummary(s),
        live ? titles[live.status] : incomplete ? "Needs setup" : "", "Select to edit settings"
      ].filter(Boolean).join("\n");
      const node = Button.new(`wf-node-${n.id}`).absolute().left(p.x).top(p.y).w(n.width * scale).h(n.height * scale).min_w(0)
        .px(11 * scale).py(5 * scale).rounded(8 * scale).flex().flex_col().items_start().justify_center().gap(3 * scale).overflow_hidden()
        .border_1().border_color(selected ? t.nodeAccent : n.invalid ? t.blocked : t.border)
        .bg(selected ? tint(t.surface, t.nodeAccent, 0.1) : t.surface).text_color(t.foreground).cursor_pointer()
        .shadow_sm().hover(el => el.bg(selected ? tint(t.surface, t.nodeAccent, 0.17) : t.hover)).focus(el => el.border_color(t.nodeAccent))
        .selected(selected).accessibility_label(`Edit step ${n.index + 1}: ${s.name || "Unnamed step"}`).tooltip(tooltip)
        .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); })
        .on_click((_e, cx) => { view.select(n.id); cx.notify(); })
        .when(mode === "selected" && !selected && !connected.has(n.id), el => el.opacity(0.55))
        .when(scale >= 0.42, el => el.child(h_flex().w_full().min_w(0).gap(6 * scale).items_center()
          .child(div().flex_1().min_w(0).whitespace_normal().overflow_hidden().max_h(36 * scale)
            .text_size(14 * scale).line_height(1.25).font_semibold().child(s.name || "Name this step"))
          .when(Boolean(live), el => el.child(statusIcon(live.status, 13 * scale)))
          .when(!live && incomplete, el => el.child(icon("alert", 13 * scale).text_color(t.blocked)))))
        .when(scale >= 0.65, el => el.child(div().w_full().truncate().text_size(11 * scale).text_color(live ? colorFor(live.status) : t.muted)
          .child([agentName, live ? titles[live.status] : incomplete ? "Needs setup" : tuningSummary(s) || (s.model ? model : "")].filter(Boolean).join(" · "))))
        .when(scale < 0.42 && scale >= 0.16, el => el.child(div().text_size(Math.min(10, 26 * scale)).child(String(n.index + 1))));
      return node;
    }));
}
