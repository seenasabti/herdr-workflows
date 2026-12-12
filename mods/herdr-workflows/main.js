import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, v_resizable, resizable_panel, ScrollHandle, InputState, TextareaState } from "gpui-base";
import { shared, setShared, spaces, checking, nextCommand, focused, props } from "herdr";
import { copy, uid, step, workflow, isBlankDraft, starterWorkflow, validate, ordered, reorderSteps, restoreRemovedStep } from "./graph.js";
import { statusIs, UNFINISHED } from "./status.js";
import { Runner } from "./runner.js";
import { nameOpenStepTabs } from "./tab-names.js";
import { RUNS, CAPS, LIBRARY, DRAFT } from "./keys.js";
import { discover, AGENTS_MAX_AGE } from "./discovery.js";
import { workflowTheme, icon, tint, button, label, hint, runStatus } from "./ui.js";
import { setUpstream } from "./dependencies.js";
import { AutoDismissNotices } from "./notices.js";
import { GraphHost, GraphState } from "./hosting.js";
import { runCommand } from "./commands.js";
import { graphPanel, PRESENTATION } from "./graph-panel.js";
import { settingsView } from "./settings-view.js";
import { activityView } from "./activity-view.js";
import { libraryView } from "./library-view.js";

const SECTION_HEIGHT = "herdr-workflows.section-height.v1";

export default class Workflows extends View {
  init(_props, cx) {
    this.host = new GraphHost(props()); this.graphState = new GraphState();
    this.runner = new Runner(); this.agents = []; this.mode = "edit";
    this.notices = new AutoDismissNotices();
    this.width = 420; this.height = 800; this.focusedField = null; this.expanded = {}; this.expandedReports = {}; this.reportTexts = new Map();
    this.presentation = shared(PRESENTATION) === "list" ? "list" : "graph";
    const sectionHeight = shared(SECTION_HEIGHT);
    this.sectionHeight = Number.isFinite(sectionHeight) && sectionHeight > 0 ? sectionHeight : 350;
    this.graphScroll = ScrollHandle.new(); this.detailsScroll = ScrollHandle.new(); this.libraryScroll = ScrollHandle.new();
    this.pickerHandles = { agent: cx.focus_handle(), model: cx.focus_handle(), speed: cx.focus_handle(), reasoning: cx.focus_handle(), context: cx.focus_handle() };
    this.pickerScroll = ScrollHandle.new();
    this.w = copy(shared(DRAFT) ?? shared(LIBRARY)?.[0] ?? workflow());
    this.selected = this.w.steps[0]?.id;
    this.handle = cx.focus_handle();
    this.inputs = {};
    for (const key of ["workflow", "brief", "name", "model", "timeout", "prompt"]) {
      const input = key === "prompt" ? TextareaState.new({ rows: 6, placeholder: "Start with a TL;DR: line, then describe the task." })
        : key === "brief" ? TextareaState.new({ rows: 5, placeholder: "Facts every step needs: the outcome, branch, commands, shared rules and where the plan lives." })
          : InputState.new();
      input.on("change", (_e, cx) => {
        if (this.loading) return;
        const s = this.w.steps.find(s => s.id === this.selected);
        if (key === "workflow") this.w.name = input.value();
        else if (key === "brief") { if (input.value()) this.w.brief = input.value(); else delete this.w.brief; }
        else if (s) s[key] = key === "timeout" ? Number(input.value()) : input.value();
        if (key === "model" && s) this.normalizeExecution(s);
        this.draft(); cx.notify();
      });
      input.on("focus", (_e, cx) => { this.focusedField = key; cx.notify(); });
      input.on("blur", (_e, cx) => { if (this.focusedField === key) this.focusedField = null; cx.notify(); });
      this.inputs[key] = input;
    }
    this.saved = JSON.stringify((shared(LIBRARY) ?? []).find(w => w.id === this.w.id)) === JSON.stringify(this.w);
    this.populate();
    if (this.graphState.sync(this)) this.populate();
    if (checking()) return;
    if (!this.host.floating) {
      nameOpenStepTabs(this.runner.all());
      this.refresh(cx);
    }
    cx.timer.every(2000, cx => {
      this.host.heartbeat();
      if (this.host.floating) return;
      this.runner.tick(cx);
      this.refreshIfStale(cx, AGENTS_MAX_AGE);
    });
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        try { if (await runCommand(this, command, cx) === false) continue; }
        catch (e) { this.error = String(e.message ?? e); }
        cx.notify();
      }
    });
  }
  draft(keepReorderUndo = false) {
    if (this.runner.deletion(this.w.id)) return;
    if (!keepReorderUndo) this.reorderUndo = null;
    setShared(DRAFT, copy(this.w)); this.graphState.publish(this); this.saved = false; this.error = null;
  }
  popGraph() {
    if (this.host.floating || this.host.detached()) return;
    if (this.host.canMaximize()) { this.camera = null; this.panning = null; }
    this.graphState.publish(this); this.graphState.publishCamera(this); setShared(DRAFT, copy(this.w)); this.host.popOut(this.width);
  }
  maximizeGraph() { this.camera = null; this.panning = null; this.graphState.publishCamera(this); new GraphHost(null).maximize(); }
  dockGraph() { if (this.host.floating) this.graphState.publishCamera(this); this.host.dockBack(); }
  close() { if (this.host.floating) { this.graphState.publishCamera(this); this.host.release(); } }
  populate() {
    this.loading = true;
    this.editingRequest = null;
    const s = this.w.steps.find(s => s.id === this.selected);
    this.inputs.workflow.set_value(this.w.name);
    this.inputs.brief.set_value(this.w.brief ?? "");
    for (const key of ["name", "prompt", "model", "timeout"]) this.inputs[key].set_value(String(s?.[key] ?? ""));
    this.loading = false;
  }
  select(id) {
    this.selected = id; this.menu = null; this.tuningNote = null; this.populate();
    this.revealNode = id;
    this.graphScroll.scroll_to_item(Math.max(0, ordered(this.w.steps).findIndex(s => s.id === id)));
    this.detailsScroll.scroll_to_item(0);
    this.graphState.publish(this);
  }
  load(w) {
    this.w = copy(w); this.selected = w.steps[0]?.id; this.menu = null; this.error = null; this.removed = null; this.reorderUndo = null; this.tuningNote = null;
    this.camera = null; this.panning = null; this.revealNode = null;
    this.saved = JSON.stringify((shared(LIBRARY) ?? []).find(x => x.id === w.id)) === JSON.stringify(w);
    this.populate(); this.graphScroll.scroll_to_item(0); this.detailsScroll.scroll_to_item(0); setShared(DRAFT, this.w);
    this.graphState.publish(this);
  }
  save() {
    if (this.runner.deletion(this.w.id)) { this.error = "This workflow is being deleted. Use Retry delete if agent cleanup needs attention."; return; }
    setShared(LIBRARY, [copy(this.w), ...(shared(LIBRARY) ?? []).filter(w => w.id !== this.w.id)]);
    setShared(DRAFT, copy(this.w)); this.saved = true; this.error = null;
  }
  // Model lists change when a provider releases a model, so discovery reruns
  // once its result is older than `age`.
  refreshIfStale(cx, age) {
    if (!this.refreshing && Date.now() - (this.discoveredAt ?? 0) > age) this.refresh(cx);
  }
  refresh(cx) {
    if (this.refreshing) return;
    this.refreshing = true;
    const machine = spaces().find(s => s.active)?.machine ?? null;
    this.machine = machine;
    this.agents = shared(CAPS)?.[machine ?? ""] ?? [];
    cx.spawn(async cx => {
      try { const found = await discover(machine); if (this.machine === machine) { this.agents = found; this.agentError = null; } }
      catch (e) { this.agentError = String(e.message ?? e); }
      // A failed attempt also waits for the next interval; Retry checks at once.
      finally { this.refreshing = false; this.discoveredAt = Date.now(); cx.notify(); }
    });
  }
  // A background refresh keeps the known agents usable; only a first discovery blocks Run.
  findingAgents() { return this.refreshing && !this.agents.length; }
  start(cx) {
    try {
      if (this.findingAgents()) throw new Error("Wait for agent discovery to finish.");
      this.runner.start(this.w, this.agents); this.error = null; this.mode = "runs"; this.runner.tick(cx);
    } catch (e) { this.error = String(e.message ?? e); }
  }
  keepDraft() { if (!this.runner.deletion(this.w.id) && !isBlankDraft(this.w)) this.save(); }
  newWorkflow() { this.keepDraft(); this.load(workflow(this.agents[0]?.key)); this.mode = "edit"; this.library = false; }
  starter() {
    this.keepDraft(); this.load(starterWorkflow(this.agents[0]?.key)); this.mode = "edit"; this.library = false;
  }
  addStep(independent = false) {
    const s = step(this.w.steps.find(x => x.id === this.selected)?.agent || this.agents[0]?.key);
    s.name = `Step ${this.w.steps.length + 1}`;
    if (!independent && this.selected) s.upstream = [this.selected];
    this.w.steps.push(s); this.select(s.id); this.draft();
  }
  moveSelected(direction) {
    if (this.runner.deletion(this.w.id)) return;
    const index = ordered(this.w.steps).findIndex(s => s.id === this.selected);
    try {
      const moved = reorderSteps(this.w.steps, this.selected, index + direction);
      this.reorderUndo = copy(this.w.steps); this.removed = null;
      this.w.steps = moved; this.menu = null; this.draft(true);
      this.graphScroll.scroll_to_item(index + direction);
    } catch (e) { this.error = String(e.message ?? e); }
  }
  undo() { if (this.reorderUndo) this.undoReorder(); else this.undoRemove(); }
  undoReorder() {
    if (!this.reorderUndo || this.runner.deletion(this.w.id)) return;
    this.w.steps = this.reorderUndo; this.reorderUndo = null; this.draft();
    this.graphScroll.scroll_to_item(Math.max(0, ordered(this.w.steps).findIndex(s => s.id === this.selected)));
  }
  removeStep() {
    const index = this.w.steps.findIndex(s => s.id === this.selected);
    if (index < 0) return;
    this.removed = { step: copy(this.w.steps[index]), index, links: this.w.steps.map(s => ({ id: s.id, upstream: [...s.upstream], upstreamRequests: { ...s.upstreamRequests } })) };
    this.w.steps.splice(index, 1);
    this.w.steps.forEach(s => setUpstream(s, s.upstream.filter(id => id !== this.selected)));
    this.select(this.w.steps[Math.min(index, this.w.steps.length - 1)]?.id); this.draft();
  }
  undoRemove() {
    if (!this.removed || this.runner.deletion(this.w.id)) return;
    try {
      const restored = this.removed.step.id;
      this.w.steps = restoreRemovedStep(this.w.steps, this.removed);
      this.removed = null; this.select(restored); this.draft();
    } catch (e) { this.error = String(e.message ?? e); }
  }
  duplicate() {
    const w = copy(this.w); w.id = uid(); w.name += " copy";
    this.keepDraft(); this.load(w); this.save(); this.library = false;
  }
  deleteWorkflow(id, cx) {
    const w = (shared(LIBRARY) ?? []).find(w => w.id === id) ?? (this.w.id === id ? this.w : null);
    this.runner.deleteWorkflow(id, cx, w?.name);
    this.lastDeleted = id;
  }
  deletionNotice(job) {
    if (job.state === "failed") return this.notice(job.error, cx => this.deleteWorkflow(job.id, cx), "Retry delete", true);
    const t = workflowTheme();
    return h_flex().p(10).gap(8).items_center().rounded(8).border_1().border_color(t.border).bg(t.surface)
      .child(icon("spinner", 14).spin(1000).text_color(t.accent))
      .child(div().flex_1().min_w(0).text_size(11).text_color(t.muted).child(job.detail || `Deleting “${job.name}” and removing its agents…`));
  }
  // A finished deletion shows nothing; only progress and failures are shown.
  deletionVisible(job) {
    return Boolean(job) && job.state !== "complete";
  }
  empty() {
    const t = workflowTheme();
    const tile = (name, glyph) => v_flex().w(this.width < 330 ? 56 : 67).h(62).gap(6).items_center().justify_center().rounded(10).border_1().border_color(t.border).bg(t.surface)
      .child(icon(glyph, 19).text_color(t.accent)).child(div().text_size(10.5).text_color(t.muted).child(name));
    return v_flex().id("wf-empty").flex_1().min_h(0).overflow_y_scrollbar().px(20).py(30).gap(18).items_center().justify_center()
      .child(h_flex().items_center().gap(7).child(tile("Plan", "prompt")).child(icon("chevron-right", 13).text_color(t.dim))
        .child(tile("Build", "agent")).child(icon("chevron-right", 13).text_color(t.dim)).child(tile("Review", "check")))
      .child(v_flex().gap(7).items_center()
        .child(div().text_size(18).font_semibold().child("Build your first workflow"))
        .child(div().max_w(285).text_center().line_height(1.5).text_size(12).text_color(t.muted).child("Give each step a task. Connect the steps, then run them together in your space.")))
      .child(v_flex().w_full().max_w(265).gap(7)
        .child(button("first-step", "Create your first step", () => this.addStep(), { glyph: "plus", kind: "primary" }).w_full())
        .child(button("starter", "Try Plan → Build → Review", () => this.starter(), { kind: "ghost", hint: "Start with an editable three-step workflow" }).w_full()))
      .child(hint("Have a saved workflow? Open the Library above."));
  }
  notice(text, action, actionLabel = "Dismiss", danger = false) {
    const t = workflowTheme();
    return h_flex().px(10).py(8).gap(7).items_center().rounded(8).bg(tint(t.surface, danger ? t.blocked : t.accent, 0.08)).border_1().border_color(t.border)
      .child(icon(danger ? "alert" : "check", 13).text_color(danger ? t.blocked : t.accent))
      .child(div().min_w(0).flex_1().text_size(11).line_height(1.4).text_color(danger ? t.blocked : t.foreground).child(text))
      .child(button(`notice-${text.slice(0, 24).replace(/[^a-z0-9]/gi, "-")}-${actionLabel}`, actionLabel, action, { small: true, kind: "ghost" }));
  }
  footer(active, latest) {
    const t = workflowTheme(), errors = validate(this.w, this.agents);
    const deletion = this.runner.deletion(this.w.id);
    const unfinished = latest && !latest.cancelled && latest.steps.some(s => UNFINISHED.includes(s.status));
    if (this.mode === "runs") return h_flex().h(48).px(12).py(8).gap(10).items_center().flex_none().border_t_1().border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).tooltip("Runs continue with this panel closed.").child("Runs keep going"))
      .child(button("back-build", "Back to builder", () => { this.mode = "edit"; }, { glyph: "step", small: true }).h(30));
    const firstIncomplete = this.w.steps.find(s => !s.prompt.trim() || !s.agent || !s.name.trim());
    const readiness = deletion ? deletion.state === "failed" ? "Agent cleanup needs attention" : "Stopping and removing workflow agents…"
      : this.findingAgents() ? "Checking agents…"
      : unfinished ? "This workflow has an unfinished run"
      : errors.length ? firstIncomplete ? `Finish setting up ${firstIncomplete.name || "your step"}` : "Check workflow settings"
      : `${this.w.steps.length} ${this.w.steps.length === 1 ? "step" : "steps"} · Ready to run`;
    const folder = focused()?.cwd || active?.folder;
    return h_flex().id("wf-footer").h(48).px(12).py(8).gap(10).items_center().flex_none().bg(t.chrome).border_t_1().border_color(t.border)
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().min_w(0).gap(5).items_center().text_color(t.muted).tooltip(folder || "Choose a Herdr space")
          .child(icon("folder", 11)).child(div().flex_1().min_w(0).truncate().text_size(11).line_height(1.2).child(active ? `Runs in ${active.name}` : "Choose a space to run")))
        .when(Boolean(this.w.steps.length), el => el.child(h_flex().min_w(0).gap(5).items_center().text_size(10).line_height(1.2).text_color(t.dim).tooltip(readiness)
          .child(div().size(5).flex_none().rounded(3).bg(!errors.length && !this.findingAgents() ? t.done : t.dim))
          .child(div().flex_1().min_w(0).truncate().child(readiness)))))
      .child(button("run", deletion ? "" : unfinished ? "View run" : "Run", cx => {
        if (deletion) this.deleteWorkflow(this.w.id, cx);
        else if (unfinished) { this.mode = "runs"; this.expanded[latest.id] = true; }
        else { if (firstIncomplete) this.select(firstIncomplete.id); this.start(cx); }
      }, {
        glyph: deletion ? "trash" : unfinished ? "activity" : "play", small: true, kind: deletion ? "danger" : "primary",
        disabled: deletion ? deletion.state !== "failed" : this.findingAgents() || !active || !this.w.steps.length,
        hint: deletion ? "Delete this workflow and all of its agent sessions"
          : unfinished ? "Open this workflow’s unfinished run" : "Run ready steps in parallel in the selected space"
      })
        .h(30).px(10));
  }
  builder(serious, all, latest, cx) {
    if (this.host.detached()) return v_flex().flex_1().min_h(0).min_w(0)
      .child(h_flex().px(14).py(10).gap(8).items_center().flex_none().border_b_1().border_color(workflowTheme().border)
        .child(icon("pop-out", 13).text_color(workflowTheme().muted))
        .child(div().flex_1().min_w(0).text_size(11).text_color(workflowTheme().muted).child("Workflow view is detached"))
        .child(button("dock-graph", "Dock back", () => this.dockGraph(), { small: true, glyph: "dock", kind: "ghost" })))
      .child(this.details(serious, all, cx));
    const available = this.sectionsHeight ?? Math.max(200, this.height - 300);
    return v_flex().id("wf-builder").flex_1().min_h(0).min_w(0)
      .on_size_change((size, cx) => {
        if (Math.abs((this.sectionsHeight ?? 0) - size.height) >= 1) { this.sectionsHeight = size.height; cx.notify(); }
      })
      .child(v_resizable("wf-builder-sections").size_full().min_h(0)
        .on_resize((sizes, cx) => {
          if (Number.isFinite(sizes[0]) && sizes[0] > 0) {
            this.sectionHeight = sizes[0]; setShared(SECTION_HEIGHT, sizes[0]); cx.notify();
          }
        })
        .child(resizable_panel().size(this.sectionHeight).size_range(Math.min(210, available * 0.5)).child(this.graph(latest)))
        .child(resizable_panel().size_range(Math.min(140, available * 0.35)).child(this.details(serious, all, cx, true))));
  }
  details(serious, all, cx, fill = false) {
    const children = [div().h(1).flex_none()];
    if (this.error) children.push(this.notice(this.error, () => { this.error = null; }, "Dismiss", true));
    if (this.agentError) children.push(this.notice("Could not load agents. Check the machine’s connection and try again.", cx => this.refresh(cx), "Retry", true));
    if (this.removed && this.mode === "edit" && this.notices.visible("step-removed", this.removed, cx)) children.push(this.notice("Step removed", () => this.undoRemove(), "Undo"));
    if (this.reorderUndo && this.mode === "edit" && this.notices.visible("step-moved", this.reorderUndo, cx)) {
      const running = all.some(r => r.workflow === this.w.id && !r.cancelled && r.steps.some(s => statusIs(s.status, "active")));
      children.push(this.notice(running ? "Step moved. Applies to the next run." : "Step moved", () => this.undoReorder(), "Undo"));
    }
    if (this.mode === "edit" && serious.length && !this.error) children.push(this.notice(serious.join("\n"), () => { this.connections = true; }, "Edit", true));
    children.push(this.mode === "edit" ? this.settings() : this.runs(cx), div().h(1).flex_none());
    this.detailsEnd = children.length - 1;
    return v_flex().id("wf-details").flex_1().min_h(0).min_w(0).when(fill, el => el.size_full()).overflow_y_scrollbar().track_scroll(this.detailsScroll).p(14).gap(12).children(children);
  }
  render(cx) {
    if (this.graphState.sync(this)) {
      this.populate(); this.detailsScroll.scroll_to_item(0);
      this.saved = JSON.stringify((shared(LIBRARY) ?? []).find(w => w.id === this.w.id)) === JSON.stringify(this.w);
    }
    this.presentation = shared(PRESENTATION) === "list" ? "list" : "graph";
    if (this.host.floating) {
      if (this.host.reconcilePanel()) return div();
      this.agents = (shared(CAPS) ?? {})[spaces().find(s => s.active)?.machine ?? ""] ?? [];
      this.graphState.publishCamera(this);
      const latest = (shared(RUNS) ?? []).find(r => r.workflow === this.w.id && r.space === spaces().find(s => s.active)?.id);
      return v_flex().id("wf-floating-graph").size_full().min_w(0).min_h(0).rounded(10).border_1().border_color(workflowTheme().border)
        .bg(workflowTheme().canvas).text_color(workflowTheme().foreground).track_focus(this.handle)
        .on_size_change((size, cx) => { if (Math.abs(this.width - size.width) >= 1 || Math.abs(this.height - size.height) >= 1) { this.width = size.width; this.height = size.height; cx.notify(); } })
        .on_mouse_down("left", (e, cx) => { if ((e.local_position?.y ?? 44) >= 44) cx.stop_propagation(); })
        .child(this.graph(latest));
    }
    if (this.runner.deletion(this.w.id)?.state === "complete") {
      this.lastDeleted = this.w.id; this.load(workflow(this.agents[0]?.key));
    }
    const t = workflowTheme(), active = spaces().find(s => s.active);
    const deletion = this.runner.deletion(this.w.id), observed = deletion ?? this.runner.deletion(this.lastDeleted);
    if (!checking() && (active?.machine ?? null) !== this.machine && !this.refreshing) this.refresh(cx);
    const all = shared(RUNS) ?? [], pending = all.filter(r => !["complete", "cancelled"].includes(runStatus(r)));
    const latest = all.find(r => r.workflow === this.w.id && r.space === active?.id);
    const errors = validate(this.w), serious = errors.filter(e => e.startsWith("Cycle") || e.includes("missing step"));
    const showMode = id => { this.mode = id; this.error = null; this.menu = null; this.library = false; this.detailsScroll.scroll_to_item(0); };
    const modeButton = (id, text, glyph) => button(`mode-${id}`, text, () => showMode(id), { glyph, kind: "ghost", small: true })
      .flex_1().h(30).bg(this.mode === id ? t.surface : t.canvas).border_color(this.mode === id ? t.border : t.canvas)
      .text_color(this.mode === id ? t.foreground : t.muted).selected(this.mode === id);
    return v_flex().id("herdr-workflows-root").size_full().min_w(0).min_h(0).rounded(10).border_1().border_color(t.border).bg(t.chrome).text_color(t.foreground).text_size(12)
      .track_focus(this.handle).on_size_change((size, cx) => {
        if (Math.abs(this.width - size.width) >= 1 || Math.abs(this.height - size.height) >= 1) { this.width = size.width; this.height = size.height; cx.notify(); }
      }).on_key_down((e, cx) => {
        if ((e.modifiers.platform || e.modifiers.control) && e.key === "s") { this.save(); cx.stop_propagation(); cx.notify(); }
        if (e.key === "escape" && (this.error || this.menu || this.library)) { this.error = null; this.menu = null; this.library = false; cx.stop_propagation(); cx.notify(); }
      })
      .child(h_flex().h(48).px(12).gap(8).items_center().flex_none()
        .child(div().size(26).flex_none().rounded(8).flex().items_center().justify_center().bg(tint(t.surface, t.accent, 0.13)).text_color(t.accent)
          .child(svg("mods/herdr-workflows/workflow.svg").size(16)))
        .child(div().flex_1().font_semibold().text_size(13).child("Workflows"))
        .child(this.libraryMenu(cx))
        .when(this.mode === "edit" && Boolean(this.removed || this.reorderUndo), el => el.child(button("undo", "", () => this.undo(),
          { glyph: "undo", small: true, kind: "ghost", hint: this.reorderUndo ? "Undo step move" : "Undo step removal" })))
        .child(button("new", "", () => this.newWorkflow(), { glyph: "plus", small: true, kind: "ghost", hint: "New workflow" }))
        .child(button("close", "", () => this.host.closePanel(), { glyph: "close", small: true, kind: "ghost", hint: "Close panel · docks the workflow view; runs keep going" })))
      .child(h_flex().mx(12).mb(12).p(3).gap(3).rounded(8).bg(t.canvas).flex_none()
        .child(modeButton("edit", "Build", "step"))
        .child(modeButton("runs", pending.length ? `Activity  ${pending.length}` : "Activity", "activity")))
      .when(!this.library && this.deletionVisible(observed, cx), el => el.child(div().px(12).pb(10).child(this.deletionNotice(observed))))
      .when(this.mode === "edit", el => el.child(v_flex().px(14).pb(12).gap(7).flex_none()
        .child(h_flex().h(22).items_center()
          .child(div().flex_1().child(label("Workflow name")))
          .child(button("save", "", () => this.save(), {
            glyph: this.saved ? "check" : "save", small: true, kind: "ghost", disabled: this.saved || Boolean(deletion),
            hint: this.saved ? "Saved to your library" : "Save to your library · ⌘S / Ctrl+S"
          }))
          .child(button("delete-current", "", cx => this.deleteWorkflow(this.w.id, cx), {
            glyph: "trash", small: true, kind: "danger", disabled: Boolean(deletion && deletion.state !== "failed"),
            hint: "Delete this workflow, all its runs, agents and generated notes"
          })))
        .child(this.field("workflow"))
        .child(this.briefEditor())))
      .when(this.mode === "edit" && this.w.steps.length > 0, el => el.child(this.builder(serious, all, latest, cx)))
      .when(this.mode === "edit" && !this.w.steps.length, el => el.child(this.empty()))
      .when(this.mode === "runs", el => el.child(this.details(serious, all, cx)))
      .child(this.footer(active, latest));
  }
}
// The panel's views live in their own modules.
Object.assign(Workflows.prototype, graphPanel, settingsView, activityView, libraryView);
