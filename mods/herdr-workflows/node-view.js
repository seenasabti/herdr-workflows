import { div, PathBuilder } from "gpui-kit";
import { h_flex, v_flex, Button } from "gpui-base";
import { layoutGraph, graphCamera, zoomCamera, revealNode } from "./diagram.js";
import { workflowTheme, icon, tint, colorFor, titles, statusIcon, promptPreviews } from "./ui.js";
import { tuningSummary } from "./execution.js";

const pathElement = (path, color, width, height) => window.paint_path(path.build(), color).absolute().left(0).top(0).w(width).h(height);

export function zoomGraph(view, factor, anchor) {
  const frame = view.graphFrame;
  if (!frame) return;
  const current = graphCamera(frame.layout, frame.width, frame.height, view.camera);
  const minimum = Math.min(0.15, graphCamera(frame.layout, frame.width, frame.height).scale);
  view.camera = zoomCamera(current, factor, anchor ?? { x: frame.width / 2, y: frame.height / 2 }, minimum);
  view.panning = null;
}

export function nodeView(view, latest, height) {
  const t = workflowTheme(), layout = layoutGraph(view.w.steps), width = view.canvasWidth ?? Math.max(220, view.width - 26);
  let camera = graphCamera(layout, width, height, view.camera);
  if (view.revealNode) {
    if (view.camera) view.camera = camera = revealNode(camera, layout.nodes.find(n => n.id === view.revealNode), width, height);
    view.revealNode = null;
  }
  view.graphFrame = { layout, width, height, camera };
  const point = p => ({ x: p.x * camera.scale + camera.x, y: p.y * camera.scale + camera.y });
  const previews = promptPreviews(view.w.steps);
  const strokes = new Map(), arrows = new Map();
  for (const edge of layout.edges) {
    const parentStatus = latest?.steps.find(s => s.id === edge.from)?.status;
    const selected = edge.to === view.selected || edge.from === view.selected;
    const color = edge.invalid ? t.blocked : selected ? t.nodeAccent : parentStatus === "complete" ? colorFor("complete") : tint(t.canvas, t.muted, 0.55);
    if (!strokes.has(color)) { strokes.set(color, PathBuilder.stroke(selected ? 1.8 : 1.4)); arrows.set(color, PathBuilder.fill()); }
    const path = strokes.get(color), a = point(edge.start), b = point(edge.end), middle = (a.y + b.y) / 2;
    path.move_to(a.x, a.y);
    if (edge.laneX === null) path.cubic_bezier_to(b.x, b.y - 5, a.x, middle, b.x, middle);
    else {
      const lane = edge.laneX * camera.scale + camera.x, bend = 18 * camera.scale;
      path.cubic_bezier_to(lane, a.y + bend, a.x, a.y + bend, lane, a.y);
      path.line_to(lane, b.y - bend);
      path.cubic_bezier_to(b.x, b.y - 5, lane, b.y - bend, b.x, b.y - bend);
    }
    arrows.get(color).add_polygon([[b.x - 3.5, b.y - 6], [b.x + 3.5, b.y - 6], [b.x, b.y]], true);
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
      if (e.click_count === 2) { view.camera = null; view.panning = null; }
      else {
        const current = graphCamera(layout, width, height, view.camera);
        view.panning = { position: e.position, camera: current }; view.camera = current;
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
      else { const current = graphCamera(layout, width, height, view.camera); view.camera = { ...current, x: current.x + e.delta.x, y: current.y + e.delta.y }; }
      cx.stop_propagation(); cx.notify();
    })
    .on_pinch((e, cx) => { zoomGraph(view, 1 + e.delta, e.local_position); cx.stop_propagation(); cx.notify(); })
    .child(pathElement(grid, tint(t.canvas, t.muted, 0.18), width, height))
    .children([...strokes].map(([color, path]) => pathElement(path, color, width, height)))
    .children([...arrows].map(([color, path]) => pathElement(path, color, width, height)))
    .children(layout.nodes.map(n => {
      const s = view.w.steps.find(s => s.id === n.id), selected = n.id === view.selected;
      const live = latest?.steps.find(s => s.id === n.id), agent = view.agents.find(a => a.key === s.agent);
      const incomplete = n.invalid || !s.name.trim() || !s.prompt.trim() || !s.agent;
      const model = agent?.models?.find(m => m.id === s.model)?.name ?? (s.model || "Default model");
      const scale = camera.scale, compact = scale < 0.7, p = point(n);
      const tooltip = `${s.name || "Unnamed step"}\n${previews.get(s.id)}\nRun order: ${n.index + 1} of ${layout.nodes.length}\n${agent?.name ?? (s.agent || "Choose an agent")} · ${model}${tuningSummary(s) ? "\n" + tuningSummary(s) : ""}${live ? "\n" + titles[live.status] : incomplete ? "\nNeeds setup" : ""}\nSelect to edit settings`;
      const node = Button.new(`wf-node-${n.id}`).absolute().left(p.x).top(p.y).w(n.width * scale).h(n.height * scale).min_w(0)
        .px(Math.max(5, 10 * scale)).py(6 * scale).rounded(Math.max(5, 9 * scale)).flex().flex_col().items_start().justify_center().gap(compact ? 3 : 5)
        .border_1().border_color(selected ? t.nodeAccent : n.invalid ? t.blocked : t.border)
        .bg(selected ? tint(t.surface, t.nodeAccent, 0.1) : t.surface).text_color(t.foreground).cursor_pointer()
        .shadow_sm().hover(el => el.bg(selected ? tint(t.surface, t.nodeAccent, 0.17) : t.hover)).focus(el => el.border_color(t.nodeAccent))
        .selected(selected).accessibility_label(`Edit step ${n.index + 1}: ${s.name || "Unnamed step"}`).tooltip(tooltip)
        .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); })
        .on_click((_e, cx) => { view.select(n.id); cx.notify(); })
        .child(h_flex().w_full().min_w(0).gap(compact ? 4 : 6).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(Math.max(10, 12.5 * scale)).font_semibold().child(s.name || "Name this step"))
          .when(Boolean(live), el => el.child(statusIcon(live.status, Math.max(10, 12 * scale))))
          .when(!live && incomplete, el => el.child(icon("alert", Math.max(10, 12 * scale)).text_color(t.blocked))))
        .when(!compact, el => el.child(v_flex().w_full().min_w(0).gap(3)
          .child(div().truncate().text_color(t.muted).text_size(Math.max(9, 10 * scale)).child(agent?.name ?? (s.agent || "Choose an agent")))
          .child(div().truncate().text_color(t.muted).text_size(Math.max(9, 10 * scale)).child(tuningSummary(s) || model))))
        .when(compact && scale >= 0.43, el => el.child(div().w_full().truncate().text_size(9).text_color(live ? colorFor(live.status) : t.muted).child(live ? titles[live.status] : incomplete ? "Needs setup" : agent?.name ?? s.agent)));
      return node;
    }));
}
