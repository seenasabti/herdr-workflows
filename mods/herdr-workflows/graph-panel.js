import { div } from "gpui-kit";
import { h_flex, v_flex, Button } from "gpui-base";
import { shared, setShared } from "herdr";
import { ordered, isChain, reorderSteps } from "./graph.js";
import { tuningSummary } from "./execution.js";
import { workflowTheme, titles, icon, tint, statusIcon, button, promptPreviews } from "./ui.js";
import { nodeView, zoomGraph, fitGraph } from "./node-view.js";

export const PRESENTATION = "herdr-workflows.presentation.v1";
const GRAPH_LINKS = "herdr-workflows.graph-links.v1";
export const LINK_MODES = [
  { id: "all", label: "All", hint: "Show every dependency in the step list. An arrow points from a prerequisite to the step that waits for it." },
  { id: "selected", label: "Selected step", hint: "Show every saved link into or out of the selected step." },
  { id: "order", label: "Order only", hint: "Show execution order. Omit an arrow when another path already connects those steps." }
];

// Workflows methods for the workflow's graph and list views.
export const graphPanel = {
  setPresentation(mode) {
    this.presentation = mode; this.menu = null; this.library = false; this.panning = null;
    this.revealNode = this.selected; setShared(PRESENTATION, mode);
    if (mode === "list") this.graphScroll.scroll_to_item(Math.max(0, ordered(this.w.steps).findIndex(s => s.id === this.selected)));
  },
  setGraphLinks(mode) {
    setShared(GRAPH_LINKS, mode);
    this.panning = null;
    this.revealNode = this.selected;
  },
  graph(latest) {
    const t = workflowTheme(), steps = ordered(this.w.steps);
    const selectedIndex = steps.findIndex(s => s.id === this.selected), graph = this.presentation === "graph";
    const movement = direction => {
      if (this.runner.deletion(this.w.id)) return "Wait for workflow deletion to finish.";
      try { reorderSteps(this.w.steps, this.selected, selectedIndex + direction); return null; }
      catch (e) { return String(e.message ?? e); }
    };
    const upError = movement(-1), downError = movement(1), selectedName = steps[selectedIndex]?.name || "selected step";
    const preference = shared(GRAPH_LINKS);
    const links = LINK_MODES.some(m => m.id === preference) ? preference : "all";
    const canvas = graph ? nodeView(this, latest, this.canvasHeight ?? 200, links) : this.linearView(latest);
    const toggle = (id, text, glyph) => button(`view-${id}`, text, () => this.setPresentation(id), {
      small: true, kind: "ghost", glyph: this.width >= 340 ? glyph : null,
      hint: id === "graph" ? "Graph view · connected nodes" : "List view · steps in dependency order"
    })
      .h(26).bg(this.presentation === id ? t.surface : t.canvas).border_color(this.presentation === id ? t.border : t.canvas)
      .text_color(this.presentation === id ? t.foreground : t.muted).selected(this.presentation === id);
    return v_flex().size_full().min_h(0).min_w(0).overflow_hidden().bg(t.canvas)
      .child(h_flex().flex_none().px(14).pt(11).pb(7).gap(7).items_center()
        .when(this.host.floating && !this.host.maximized, el => el.cursor_grab().tooltip("Drag this header to move the workflow view"))
        .child(div().flex_1().min_w(0).truncate().text_size(this.host.floating ? 12 : 10.5).font_semibold().text_color(t.muted).child(this.host.floating ? this.w.name || "Workflow" : "WORKFLOW"))
        .child(div().px(6).py(2).rounded(5).text_size(10).text_color(t.muted).bg(t.raised).child(`${steps.length} ${steps.length === 1 ? "step" : "steps"}`))
        .child(button("move-up", "", () => this.moveSelected(-1),
          { glyph: "arrow-up", small: true, kind: "ghost", disabled: Boolean(upError), hint: upError || `Move ${selectedName} up` })
          .h(24))
        .child(button("move-down", "", () => this.moveSelected(1),
          { glyph: "arrow-down", small: true, kind: "ghost", disabled: Boolean(downError), hint: downError || `Move ${selectedName} down` })
          .h(24))
        .when(this.host.floating && Boolean(this.reorderUndo || this.removed),
          el => el.child(button("graph-undo", "", () => this.undo(), { glyph: "undo", small: true, kind: "ghost", hint: "Undo step edit" })
          .h(24)))
        .when(this.host.floating && this.host.canMaximize(), el => el.child(button("graph-size", this.host.maximized ? "Restore" : "Maximize", () => {
          this.graphState.publishCamera(this);
          if (this.host.maximized) this.host.restore(this.width); else this.maximizeGraph();
        }, {
          glyph: this.host.maximized ? "restore" : "maximize", small: true, kind: "ghost",
          hint: this.host.maximized ? "Restore a floating workflow view" : "Fill the center workspace with the workflow view"
        })
          .h(24)))
        .child(button("graph-hosting", this.host.floating ? "Dock back" : "", () => this.host.floating ? this.dockGraph() : this.popGraph(), {
          glyph: this.host.floating ? "dock" : "pop-out", small: true, kind: "ghost",
          hint: this.host.floating ? "Dock the workflow view back above step settings" : "Pop out just the workflow graph or list"
        })
          .h(24)))
      .child(h_flex().flex_none().px(12).pb(8).gap(5).items_center()
        .child(h_flex().p(2).gap(2).rounded(8).bg(t.canvas).child(toggle("graph", "Graph", "graph")).child(toggle("list", "List", "list")))
        .child(div().flex_1())
        .when(graph, el => el
          .child(button("zoom-out", "", () => zoomGraph(this, 0.8), { small: true, kind: "ghost", glyph: "minus", hint: "Zoom out" }).w(26).h(26).px(0))
          .child(div().w(29).text_center().text_size(10).text_color(t.muted).child(`${Math.round((this.graphFrame?.camera.scale ?? 1) * 100)}%`))
          .child(button("zoom-in", "", () => zoomGraph(this, 1.25), { small: true, kind: "ghost", glyph: "plus", hint: "Zoom in" }).w(26).h(26).px(0))
          .child(button("fit-graph", "Fit", () => fitGraph(this), { small: true, kind: "ghost", hint: "Fit the entire workflow in view" }).h(26).px(6))))
      .when(!graph && steps.length > 1, el => el.child(div().flex_none().px(14).pb(7).text_size(10).text_color(t.dim)
        .child(isChain(steps) ? "Arrow buttons reorder steps and update this chain." : "Arrow buttons reorder steps. Upstream steps stay first.")))
      .child(graph ? div().flex_1().min_h(0).mx(12).mb(6).child(canvas) : canvas)
      .when(graph && this.graphFrame?.layout.totalEdges > 0, el => el.child(h_flex().flex_none().px(12).pb(6).gap(3).items_center()
        .child(div().pr(3).text_size(10.5).text_color(t.muted).child("Links"))
        .children(LINK_MODES.map(m => button("graph-links-" + m.id, m.label, () => this.setGraphLinks(m.id),
          { small: true, kind: "ghost", hint: m.hint }).h(23).px(6).selected(links === m.id)
          .bg(links === m.id ? t.surface : t.canvas).border_color(links === m.id ? t.border : t.canvas)
          .text_color(links === m.id ? t.foreground : t.muted)))
        .when(this.width >= 310, el => el.child(div().flex_1().min_w(0).truncate().text_right().text_size(10).text_color(t.muted)
          .child(`${this.graphFrame.layout.edges.length} of ${this.graphFrame.layout.totalEdges}`)))))
      .child(h_flex().flex_none().px(12).pb(10).pt(2).gap(6)
        .child(button("add-step", "Add step", () => this.addStep(), { glyph: "plus", small: true, hint: "Add a step after the selected step" }).flex_1())
        .child(button("independent", "Independent", () => this.addStep(true), { glyph: "branch", small: true, kind: "ghost", hint: "Add a separate starting step with no dependencies" }).flex_1()));
  },
  linearView(latest) {
    const t = workflowTheme(), steps = ordered(this.w.steps);
    const previews = promptPreviews(steps);
    return v_flex().id("wf-graph").flex_1().min_h(0).min_w(0).overflow_y_scrollbar().track_scroll(this.graphScroll).px(12).pb(8)
        .children(steps.map((s, i) => {
          const selected = s.id === this.selected, live = latest?.steps.find(x => x.id === s.id);
          const agent = this.agents.find(a => a.key === s.agent);
          const incomplete = !s.prompt.trim() || !s.agent || !s.name.trim();
          const model = agent?.models?.find(m => m.id === s.model)?.name ?? (s.model || "Default model");
          return v_flex().min_w(0).gap(0)
            .when(Boolean(s.upstream.length), el => el.child(h_flex().h(25).pl(15).gap(7).items_center().text_color(t.dim)
              .child(icon(s.upstream.length > 1 ? "branch" : "arrow-down", 13))
              .child(div().min_w(0).truncate().text_size(10).child(s.upstream.map(id => steps.find(x => x.id === id)?.name ?? "Missing step").join(" + ")))))
            .when(i > 0 && !s.upstream.length, el => el.child(div().h(7)))
            .child(Button.new(`wf-step-${s.id}`).w_full().min_w(0).px(10).py(9).gap(9).flex().items_center().rounded(9)
              .border_1().border_color(selected ? t.nodeAccent : t.border).bg(selected ? tint(t.surface, t.nodeAccent, 0.07) : t.surface)
              .hover(el => el.bg(selected ? tint(t.surface, t.nodeAccent, 0.11) : t.hover)).focus(el => el.border_color(t.nodeAccent))
              .accessibility_label(`Edit ${s.name || "unnamed step"}`).selected(selected).tooltip(`Edit ${s.name || "step"}\n${previews.get(s.id)}`)
              .on_click((_e, cx) => { this.select(s.id); cx.notify(); })
              .child(div().size(28).flex_none().flex().items_center().justify_center().rounded(8)
                .bg(selected ? t.nodeAccent : t.raised).text_color(selected ? t.nodeAccentForeground : t.muted).text_size(11).font_semibold().child(String(i + 1).padStart(2, "0")))
              .child(v_flex().flex_1().min_w(0).gap(4)
                .child(div().text_size(12.5).font_semibold().truncate().child(s.name || "Name this step"))
                .child(div().text_size(10.5).text_color(t.muted).truncate().child(incomplete ? "Add a prompt and choose an agent" : `${agent?.name ?? s.agent} · ${model}`))
                .when(Boolean(tuningSummary(s)), el => el.child(div().text_size(10).text_color(t.muted).truncate().child(tuningSummary(s)))))
              .when(Boolean(live), el => el.child(div().tooltip(titles[live.status]).child(statusIcon(live.status))))
              .when(!live && incomplete, el => el.child(div().size(5).rounded(3).bg(t.muted).tooltip("This step needs a little setup")))
              .when(!live && !incomplete && selected, el => el.child(icon("chevron-right", 13).text_color(t.nodeAccent))));
        }));
  },
};
