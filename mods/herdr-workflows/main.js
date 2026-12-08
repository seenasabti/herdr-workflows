import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, v_resizable, resizable_panel, Button, Popover, ScrollHandle, Input, InputState, Textarea, TextareaState } from "gpui-base";
import { shared, setShared, spaces, run, checking, nextCommand, readTextFile, appHome, focused, props } from "herdr";
import { MAX_STEP_TIMEOUT_MINUTES, copy, uid, step, workflow, validate, ordered, isChain, reorderSteps, restoreRemovedStep, activeStates, hasUnfinishedRun, canPauseRun } from "./graph.js";
import { executionOptions, normalizeSpeed, tuningSummary } from "./execution.js";
import { Runner, RUNS, CAPS, LIBRARY, DRAFT, discover } from "./runner.js";
import { workflowTheme, titles, icon, tint, colorFor, statusIcon, badge, button, label, hint, section, runStatus, promptPreviews } from "./ui.js";
import { nodeView, zoomGraph, fitGraph } from "./node-view.js";
import { CONTEXT_OPTIONS, contextMode, contextParents, formatHandoff } from "./context.js";
import { REQUEST_LIMIT, dependencyMode, dependencyRequest, setDependencyRequest, setUpstream } from "./dependencies.js";
import { AutoDismissNotices } from "./notices.js";
import { GraphHost, GraphState, MAXIMIZED } from "./hosting.js";
import { normalizeWorkflowImport } from "./import.js";
import { consumeCreationRequest } from "./creation.js";

const PRESENTATION = "herdr-workflows.presentation.v1";
const GRAPH_LINKS = "herdr-workflows.graph-links.v1";
const LINK_MODES = [
  { id: "all", label: "All", hint: "Show every dependency in the step list. An arrow points from a prerequisite to the step that waits for it." },
  { id: "selected", label: "Selected step", hint: "Show every saved link into or out of the selected step." },
  { id: "order", label: "Order only", hint: "Show execution order. Omit an arrow when another path already connects those steps." }
];
const SECTION_HEIGHT = "herdr-workflows.section-height.v1";
const LIBRARY_ROW_HEIGHT = 48, LIBRARY_ROW_GAP = 3, LIBRARY_LIST_HEIGHT = 240;
const ACTIVITY_TEXT_HEIGHT = 230;
const GRAPH_COMMANDS = ["graph-view", "list-view", "graph-fit", "graph-zoom-in", "graph-zoom-out", "graph-links-overview", ...LINK_MODES.map(m => "graph-links-" + m.id), "maximize-graph", "restore-graph", "add-step", "independent-step", "move-up", "move-down", "undo"];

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
    this.w = copy(shared(DRAFT) ?? shared(LIBRARY)?.[0] ?? workflow());
    this.selected = this.w.steps[0]?.id;
    this.handle = cx.focus_handle();
    this.inputs = {};
    for (const key of ["workflow", "name", "model", "timeout", "prompt"]) {
      const input = key === "prompt" ? TextareaState.new({ rows: 6, placeholder: "Start with a TL;DR: line, then describe the task." }) : InputState.new();
      input.on("change", (_e, cx) => {
        if (this.loading) return;
        const s = this.w.steps.find(s => s.id === this.selected);
        if (key === "workflow") this.w.name = input.value();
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
    if (!this.host.floating) this.refresh(cx);
    cx.timer.every(2000, cx => { this.host.heartbeat(); if (!this.host.floating) this.runner.tick(cx); });
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        try {
          const graphCommand = GRAPH_COMMANDS.includes(command) || command.startsWith("select:");
          if (this.host.floating && !graphCommand && !["pop-out", "dock-back", "close-graph", "focus"].includes(command)) continue;
          if (this.host.detached() && graphCommand && !["maximize-graph", "restore-graph"].includes(command)) continue;
          if (command === "focus") this.handle.focus();
          else if (command === "pop-out") this.popGraph();
          else if (command === "dock-back" || command === "close-graph") this.dockGraph();
          else if (command === "close-panel") this.host.closePanel();
          else if (command === "maximize-graph") this.maximizeGraph();
          else if (command === "restore-graph" && shared(MAXIMIZED)) { if (this.host.floating) this.graphState.publishCamera(this); new GraphHost(null).restore(this.width); }
          else if (command === "refresh") this.refresh(cx);
          else if (command === "runs") { this.mode = "runs"; this.menu = null; this.library = false; }
          else if (command === "editor") { this.mode = "edit"; this.menu = null; this.library = false; }
          else if (command === "graph-view") this.setPresentation("graph");
          else if (command === "list-view") this.setPresentation("list");
          else if (command === "graph-fit") fitGraph(this);
          else if (command === "graph-links-overview") this.setGraphLinks("order");
          else if (LINK_MODES.some(m => command === "graph-links-" + m.id)) this.setGraphLinks(command.slice("graph-links-".length));
          else if (command === "graph-zoom-in") zoomGraph(this, 1.25);
          else if (command === "graph-zoom-out") zoomGraph(this, 0.8);
          else if (command === "library") { this.library = !this.library; this.menu = null; }
          else if (command === "agents") { this.menu = this.menu === "agent" ? null : "agent"; this.library = false; }
          else if (command === "models") { this.menu = this.menu === "model" ? null : "model"; this.library = false; }
          else if (command === "speeds") { this.menu = this.menu === "speed" ? null : "speed"; this.library = false; }
          else if (command === "reasoning") { this.menu = this.menu === "reasoning" ? null : "reasoning"; this.library = false; }
          else if (command === "contexts") { this.menu = this.menu === "context" ? null : "context"; this.library = false; this.detailsScroll.scroll_to_item(this.detailsEnd ?? 2); }
          else if (command.startsWith("context:")) {
            const s = this.w.steps.find(s => s.id === this.selected), mode = command.slice(8);
            if (!s?.upstream.length) throw new Error("Connect an upstream step before configuring context.");
            if (!CONTEXT_OPTIONS.some(o => o.id === mode)) throw new Error("Choose summary_files, files or off.");
            s.upstreamContext = mode; this.draft(); this.menu = null;
          }
          else if (command.startsWith("select:")) this.select(command.slice(7));
          else if (command.startsWith("expand-run:")) this.expanded[command.slice(11)] = !this.expanded[command.slice(11)];
          else if (command.startsWith("report:")) this.expandedReports[command.slice(7)] = !this.expandedReports[command.slice(7)];
          else if (command.startsWith("handoff:")) {
            const key = command.slice(8); this.mode = "runs"; this.menu = null; this.expanded[key.split("/")[0]] = true; this.expandedReports[key + "/handoff"] = true;
          }
          else if (command.startsWith("retry-stop:")) { const [id, sid] = command.slice(11).split("/"); this.runner.stopTimedOut(id, sid, cx, true); }
          else if (command.startsWith("recapture:")) { const [id, sid] = command.slice(10).split("/"); this.runner.recapture(id, sid, cx); }
          else if (command.startsWith("rerun:")) { const [id, sid] = command.slice(6).split("/"); this.runner.retry(id, sid, cx, true); }
          else if (command === "connections") this.connections = !this.connections;
          else if (command === "advanced") this.advanced = !this.advanced;
          else if (command === "starter") this.starter();
          else if (command === "add-step") this.addStep();
          else if (command === "independent-step") this.addStep(true);
          else if (command === "remove-step") this.removeStep();
          else if (command === "move-up") this.moveSelected(-1);
          else if (command === "move-down") this.moveSelected(1);
          else if (command === "undo") { if (this.reorderUndo) this.undoReorder(); else this.undoRemove(); }
          else if (command === "run") this.start(cx);
          else if (command.startsWith("run-saved:")) {
            const w = (shared(LIBRARY) ?? []).find(w => w.id === command.slice(10));
            if (!w) throw new Error("Saved workflow not found.");
            if (this.refreshing) throw new Error("Wait for agent discovery to finish.");
            this.runner.start(w, this.agents); this.runner.tick(cx); this.error = null;
          }
          else if (command === "save") this.save();
          else if (command.startsWith("create:")) {
            const [id, delivery, extra] = command.slice(7).split(":");
            if (extra !== undefined) throw new Error("Invalid workflow creation command.");
            const receipt = await consumeCreationRequest(id, delivery);
            if (receipt.status === "error") throw new Error(receipt.error.message);
            this.library = true; this.menu = null; this.error = null;
          }
          else if (command.startsWith("delete-saved:")) this.deleteWorkflow(command.slice(13), cx);
          else if (command.startsWith("delete:")) this.deleteWorkflow(command.slice(7), cx);
          else if (command.startsWith("delete-activity:")) {
            const r = this.runner.get(command.slice(16));
            if (r) this.deleteWorkflow(r.workflow, cx);
          }
          else if (command === "delete-current") this.deleteWorkflow(this.w.id, cx);
          else if (command === "new") this.newWorkflow();
          else if (command === "import" || command === "import-saved") {
            const text = await readTextFile(`${appHome()}/herdr-workflows-import.json`);
            if (!text) throw new Error("Place a workflow JSON at ~/.config/herdr-app/herdr-workflows-import.json first.");
            const w = normalizeWorkflowImport(JSON.parse(text), uid());
            if (this.runner.deletion(w.id)) w.id = uid();
            if (command === "import-saved") setShared(LIBRARY, [w, ...(shared(LIBRARY) ?? []).filter(x => x.id !== w.id)]);
            else { this.load(w); this.save(); }
          } else if (command.startsWith("open:")) {
            const w = (shared(LIBRARY) ?? []).find(w => w.id === command.slice(5));
            if (w) this.load(w);
          } else if (command.startsWith("retry:")) {
            const [id, sid] = command.slice(6).split("/"); this.runner.retry(id, sid, cx);
          } else if (command.startsWith("pause:")) this.runner.setPaused(command.slice(6), true, cx);
          else if (command.startsWith("resume:")) this.runner.setPaused(command.slice(7), false, cx);
          else if (command.startsWith("cancel:")) this.runner.cancel(command.slice(7), cx);
        } catch (e) { this.error = String(e.message ?? e); }
        cx.notify();
      }
    });
  }
  draft(keepReorderUndo = false) { if (this.runner.deletion(this.w.id)) return; if (!keepReorderUndo) this.reorderUndo = null; setShared(DRAFT, copy(this.w)); this.graphState.publish(this); this.saved = false; this.error = null; }
  popGraph() { if (this.host.floating || this.host.detached()) return; if (this.host.canMaximize()) { this.camera = null; this.panning = null; } this.graphState.publish(this); this.graphState.publishCamera(this); setShared(DRAFT, copy(this.w)); this.host.popOut(this.width); }
  maximizeGraph() { this.camera = null; this.panning = null; this.graphState.publishCamera(this); new GraphHost(null).maximize(); }
  dockGraph() { if (this.host.floating) this.graphState.publishCamera(this); this.host.dockBack(); }
  close() { if (this.host.floating) { this.graphState.publishCamera(this); this.host.release(); } }
  populate() {
    this.loading = true;
    this.editingRequest = null;
    const s = this.w.steps.find(s => s.id === this.selected);
    this.inputs.workflow.set_value(this.w.name);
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
  refresh(cx) {
    if (this.refreshing) return;
    this.refreshing = true;
    const machine = spaces().find(s => s.active)?.machine ?? null;
    this.machine = machine;
    this.agents = shared(CAPS)?.[machine ?? ""] ?? [];
    cx.spawn(async cx => {
      try { const found = await discover(machine); if (this.machine === machine) { this.agents = found; this.agentError = null; } }
      catch (e) { this.agentError = String(e.message ?? e); }
      finally { this.refreshing = false; cx.notify(); }
    });
  }
  start(cx) {
    try {
      if (this.refreshing) throw new Error("Wait for agent discovery to finish.");
      this.runner.start(this.w, this.agents); this.error = null; this.mode = "runs"; this.runner.tick(cx);
    } catch (e) { this.error = String(e.message ?? e); }
  }
  keepDraft() { if (!this.runner.deletion(this.w.id) && (this.w.steps.length || this.w.name !== "Untitled workflow")) this.save(); }
  newWorkflow() { this.keepDraft(); this.load(workflow(this.agents[0]?.key)); this.mode = "edit"; this.library = false; }
  starter() {
    this.keepDraft();
    const w = workflow(this.agents[0]?.key);
    w.name = "Plan, build, review";
    w.steps = [
      ["Plan", "Inspect the project and create a concise implementation plan in WORKFLOW_PLAN.md. Include the changes needed and how to verify them."],
      ["Build", "Read WORKFLOW_PLAN.md, inspect the project, and implement the plan. Run the relevant checks and record your changes and results in WORKFLOW_RESULT.md."],
      ["Review", "Read WORKFLOW_PLAN.md and WORKFLOW_RESULT.md. Review the files and diff, check correctness and edge cases, and report any remaining issues."]
    ].map(([name, prompt], i) => ({ ...step(this.agents[0]?.key), name, prompt }));
    w.steps.forEach((s, i) => { s.upstream = i ? [w.steps[i - 1].id] : []; });
    this.load(w); this.mode = "edit"; this.library = false;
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
  tabExists(s, r) { return Boolean(spaces().find(space => space.id === r.space)?.tabs.some(tab => tab.id === s.tab)); }
  open(s, r) {
    if (this.tabExists(s, r)) { run("space.select", { id: r.space }); run("tab.select", { id: s.tab }); }
    else this.error = "This step’s tab has been closed. Its last status is preserved in Activity.";
  }
  field(key, multiline = false) {
    const t = workflowTheme();
    return (multiline ? Textarea.new(this.inputs[key]).h(this.height < 650 ? 106 : 132) : Input.new(this.inputs[key]).h(key === "workflow" ? 36 : 34))
      .w_full().min_w(0).px(10).rounded(8).border_1().border_color(this.focusedField === key ? t.accent : t.input)
      .bg(t.background).text_color(t.foreground).text_size(key === "workflow" ? 14 : 12.5)
      .accessibility_label({ workflow: "Workflow name", name: "Step name", prompt: "Step prompt", model: "Custom model ID", timeout: "Timeout in minutes" }[key]);
  }
  normalizeExecution(s) {
    const agent = this.agents.find(a => a.key === s.agent);
    const options = executionOptions(agent, s.modelMode === "custom" && !s.model ? "__custom_pending__" : s.model);
    let reset = false;
    if (s.speed && !options.speeds.some(o => o.id === normalizeSpeed(s.speed))) { s.speed = ""; reset = true; }
    if (s.reasoningEffort && !options.efforts.some(o => o.id === s.reasoningEffort)) { s.reasoningEffort = ""; reset = true; }
    this.tuningNote = reset ? "Unsupported performance settings returned to Default for this model." : null;
  }
  dependencyControls(step, parent) {
    const t = workflowTheme(), request = dependencyRequest(step, parent.id);
    const controls = v_flex().gap(5).pl(12);
    const options = [["Default", undefined], ["Request evidence", ""], ["Wait only", null]];
    controls.child(h_flex().gap(3).flex_wrap().children(options.map(([name, value], index) => {
      const selected = value === "" ? typeof request === "string" : request === value;
      return button(`dependency-${parent.id}-${index}`, name, () => {
        if (!selected) { setDependencyRequest(step, parent.id, value); this.draft(); }
        this.editingRequest = null;
        if (value === "") this.editRequest(step, parent.id);
      }, { kind: selected ? "secondary" : "ghost", small: true }).selected(selected).accessibility_label(`${name} from ${parent.name}`);
    })));
    if (typeof request !== "string") return controls;
    if (this.editingRequest?.step === step && this.editingRequest.parentId === parent.id) {
      controls.child(Textarea.new(this.requestInput).w_full().min_w(0).h(64).px(8).rounded(6).border_1()
        .border_color(t.input).bg(t.background).text_color(t.foreground).text_size(12).accessibility_label(`Evidence requested from ${parent.name}`));
    } else if (request) controls.child(hint(request));
    return controls.when(!request.trim() || request.length > REQUEST_LIMIT, el => el.child(hint(`Enter a request of 1–${REQUEST_LIMIT} characters.`)));
  }
  editRequest(step, parentId) {
    // Native input state needs a live event handler. Reuse one editor when
    // moving between connections, including after loading another workflow.
    if (!this.requestInput) {
      const input = TextareaState.new({ rows: 2, placeholder: "What evidence do you need from this step?" });
      input.on("change", (_event, cx) => {
        const edge = this.editingRequest;
        if (!edge || edge.step !== this.w.steps.find(s => s.id === this.selected) || typeof dependencyRequest(edge.step, edge.parentId) !== "string") return;
        setDependencyRequest(edge.step, edge.parentId, input.value());
        this.draft(); cx.notify();
      });
      this.requestInput = input;
    }
    this.requestInput.set_value(dependencyRequest(step, parentId));
    this.editingRequest = { step, parentId };
  }
  picker(id, current, options, choose, glyph, disabled = false) {
    const t = workflowTheme(), selected = options.findIndex(o => o.selected);
    const commit = (index) => { const option = options[index]; if (!option) return; choose(option.id); this.menu = null; this.draft(); this.populate(); };
    const list = v_flex().id(`wf-options-${id}`).w(Math.max(220, Math.min(350, this.width - 28))).max_h(280).p(5).gap(2)
      .overflow_y_scrollbar().rounded(10).bg(t.popover).border_1().border_color(t.border)
      .track_focus(this.pickerHandles[id]).on_key_down((e, cx) => {
        if (["down", "up"].includes(e.key)) { this.highlight = ((this.highlight ?? 0) + (e.key === "down" ? 1 : -1) + options.length) % options.length; cx.stop_propagation(); cx.notify(); }
        if (e.key === "enter") { commit(this.highlight ?? 0); cx.stop_propagation(); cx.notify(); }
        if (e.key === "escape") { this.menu = null; cx.stop_propagation(); cx.notify(); }
      })
      .when(!options.length, el => el.child(div().p(10).child(hint(this.refreshing ? "Finding installed agents…" : "No agents found. Use Refresh to check again."))))
      .children(options.map((o, i) => Button.new(`wf-option-${id}-${i}`).w_full().min_h(34).px(9).py(7).gap(8).flex().items_center().rounded(6)
        .bg((this.highlight ?? selected) === i ? t.selected : t.popover).text_color(t.foreground).text_size(12).hover(el => el.bg(t.hover)).focus(el => el.bg(t.selected))
        .accessibility_label(o.name).selected(Boolean(o.selected)).on_click((_e, cx) => { commit(i); cx.notify(); })
        .child(div().w(14).flex_none().when(o.selected, el => el.child(icon("check", 13).text_color(t.accent))))
        .child(v_flex().flex_1().min_w(0).gap(3).child(div().child(o.name))
          .when(Boolean(o.description), el => el.child(div().text_size(10.5).line_height(1.35).text_color(t.muted).child(o.description))))));
    return Popover.new(`wf-select-${id}`).disabled(disabled).open(!disabled && this.menu === id).anchor("bottom_left").track_focus(this.pickerHandles[id])
      .on_open_change((open, cx) => { this.menu = open ? id : null; if (open) this.library = false; this.highlight = Math.max(0, selected); cx.notify(); })
      .trigger(Button.new(`wf-pick-${id}`).w_full().h(35).px(10).gap(8).flex().items_center().rounded(8)
        .border_1().border_color(this.menu === id ? t.accent : t.input).bg(t.background).text_color(t.foreground).text_size(12)
        .disabled(disabled).when(disabled, el => el.opacity(0.55))
        .hover(el => el.border_color(t.accent)).focus(el => el.border_color(t.accent)).accessibility_label(`${({ agent: "Agent", model: "Model", speed: "Model speed", reasoning: "Reasoning effort", context: "Upstream context" })[id]}: ${current}`)
        .child(icon(glyph, 14).text_color(t.muted)).child(div().min_w(0).flex_1().truncate().child(current))
        .child(icon("chevron-down", 13).text_color(t.muted)))
      .content(list);
  }
  libraryMenu(cx) {
    const t = workflowTheme(), saved = shared(LIBRARY) ?? [], job = this.runner.deletion(this.lastDeleted) ?? this.runner.deletion(this.w.id);
    const listHeight = Math.min(LIBRARY_LIST_HEIGHT, Math.max(LIBRARY_ROW_HEIGHT, saved.length * (LIBRARY_ROW_HEIGHT + LIBRARY_ROW_GAP) - LIBRARY_ROW_GAP));
    return Popover.new("wf-library").open(Boolean(this.library)).anchor("top_right")
      .on_open_change((open, cx) => { this.library = open; if (open) this.menu = null; cx.notify(); })
      // Base Popover owns its trigger's press. Keep content presses inside
      // the surface so its ancestor cannot close before a row's click fires.
      .trigger(button("library", this.width < 330 ? "" : "Library", () => {}, { glyph: "library", kind: "ghost", small: true, hint: "Open a saved workflow", stopMouseDown: false }))
      .content(v_flex().w(Math.max(250, Math.min(360, this.width - 12))).p(8).gap(6).rounded(10).bg(t.popover).border_1().border_color(t.border)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(div().px(6).py(5).font_semibold().text_size(12).child("Your workflows"))
        .child(div().px(6).pb(4).child(hint("Delete removes the workflow’s agents, notes and reports.")))
        // Keep a definite viewport and non-shrinking rows: max-height alone
        // can clip flex children without leaving native scrollable overflow.
        .child(v_flex().id("wf-library-list").h(listHeight).min_h(0).flex_none().pr(18).overflow_y_scrollbar().mode("always").track_scroll(this.libraryScroll).gap(LIBRARY_ROW_GAP)
          .when(!saved.length, el => el.child(div().p(8).child(hint("Saved workflows will appear here."))))
          .children(saved.map(w => h_flex().h(LIBRARY_ROW_HEIGHT).flex_none().gap(3).items_center()
            .child(Button.new(`wf-load-${w.id}`).flex_1().min_w(0).h_full().px(9).py(9).gap(9).flex().items_center().rounded(7)
              .bg(w.id === this.w.id ? t.selected : t.popover).text_color(t.foreground).hover(el => el.bg(t.hover))
              .disabled(Boolean(this.runner.deletion(w.id))).accessibility_label(`Open ${w.name}`).on_click((_e, cx) => { this.keepDraft(); this.load(w); this.library = false; this.mode = "edit"; cx.notify(); })
              .child(icon("step", 16).text_color(t.muted)).child(v_flex().flex_1().min_w(0).gap(2)
                .child(div().truncate().text_size(12).font_medium().child(w.name || "Untitled workflow"))
                .child(div().text_size(10.5).text_color(this.runner.deletion(w.id)?.state === "failed" ? t.blocked : t.muted)
                  .child(this.runner.deletion(w.id) ? this.runner.deletion(w.id).state === "failed" ? "Cleanup needs attention" : "Removing agents…" : `${w.steps.length} ${w.steps.length === 1 ? "step" : "steps"}`)))
              .when(w.id === this.w.id, el => el.child(icon("check", 13).text_color(t.accent))))
            .child(button(`delete-${w.id}`, "", cx => this.deleteWorkflow(w.id, cx), {
              glyph: "trash", kind: "danger", small: true, disabled: Boolean(this.runner.deletion(w.id) && this.runner.deletion(w.id).state !== "failed"), hint: `Delete ${w.name}, its runs and all its agents`
            })))))
        .when(this.library && this.deletionVisible(job, cx), el => el.child(this.deletionNotice(job)))
        .child(h_flex().pt(7).gap(6).border_t_1().border_color(t.border)
          .child(button("library-new", "New workflow", () => this.newWorkflow(), { glyph: "plus" }).flex_1())
          .child(button("duplicate", "Duplicate", () => this.duplicate(), { glyph: "copy", disabled: !this.w.steps.length }).flex_1())));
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
  setPresentation(mode) {
    this.presentation = mode; this.menu = null; this.library = false; this.panning = null;
    this.revealNode = this.selected; setShared(PRESENTATION, mode);
    if (mode === "list") this.graphScroll.scroll_to_item(Math.max(0, ordered(this.w.steps).findIndex(s => s.id === this.selected)));
  }
  setGraphLinks(mode) {
    setShared(GRAPH_LINKS, mode);
    this.panning = null;
    this.revealNode = this.selected;
  }
  graph(latest) {
    const t = workflowTheme(), steps = ordered(this.w.steps);
    const selectedIndex = steps.findIndex(s => s.id === this.selected), graph = this.presentation === "graph";
    const movement = direction => {
      if (this.runner.deletion(this.w.id)) return "Wait for workflow deletion to finish.";
      try { reorderSteps(this.w.steps, this.selected, selectedIndex + direction); return null; }
      catch (e) { return String(e.message ?? e); }
    };
    const upError = movement(-1), downError = movement(1);
    const preference = shared(GRAPH_LINKS);
    const links = LINK_MODES.some(m => m.id === preference) ? preference : "all";
    const canvas = graph ? nodeView(this, latest, this.canvasHeight ?? 200, links) : this.linearView(latest);
    const toggle = (id, text, glyph) => button(`view-${id}`, text, () => this.setPresentation(id), { small: true, kind: "ghost", glyph: this.width >= 340 ? glyph : null, hint: id === "graph" ? "Graph view · connected nodes" : "List view · steps in dependency order" })
      .h(26).bg(this.presentation === id ? t.surface : t.canvas).border_color(this.presentation === id ? t.border : t.canvas)
      .text_color(this.presentation === id ? t.foreground : t.muted).selected(this.presentation === id);
    return v_flex().size_full().min_h(0).min_w(0).overflow_hidden().bg(t.canvas)
      .child(h_flex().flex_none().px(14).pt(11).pb(7).gap(7).items_center()
        .when(this.host.floating && !this.host.maximized, el => el.cursor_grab().tooltip("Drag this header to move the workflow view"))
        .child(div().flex_1().min_w(0).truncate().text_size(this.host.floating ? 12 : 10.5).font_semibold().text_color(t.muted).child(this.host.floating ? this.w.name || "Workflow" : "WORKFLOW"))
        .child(div().px(6).py(2).rounded(5).text_size(10).text_color(t.muted).bg(t.raised).child(`${steps.length} ${steps.length === 1 ? "step" : "steps"}`))
        .child(button("move-up", "", () => this.moveSelected(-1), { glyph: "arrow-up", small: true, kind: "ghost", disabled: Boolean(upError), hint: upError || `Move ${steps[selectedIndex]?.name || "selected step"} up` }).h(24))
        .child(button("move-down", "", () => this.moveSelected(1), { glyph: "arrow-down", small: true, kind: "ghost", disabled: Boolean(downError), hint: downError || `Move ${steps[selectedIndex]?.name || "selected step"} down` }).h(24))
        .when(this.host.floating && Boolean(this.reorderUndo || this.removed), el => el.child(button("graph-undo", "", () => { if (this.reorderUndo) this.undoReorder(); else this.undoRemove(); }, { glyph: "undo", small: true, kind: "ghost", hint: "Undo step edit" }).h(24)))
        .when(this.host.floating && this.host.canMaximize(), el => el.child(button("graph-size", this.host.maximized ? "Restore" : "Maximize", () => {
          this.graphState.publishCamera(this);
          if (this.host.maximized) this.host.restore(this.width); else this.maximizeGraph();
        }, { glyph: this.host.maximized ? "restore" : "maximize", small: true, kind: "ghost", hint: this.host.maximized ? "Restore a floating workflow view" : "Fill the center workspace with the workflow view" }).h(24)))
        .child(button("graph-hosting", this.host.floating ? "Dock back" : "", () => this.host.floating ? this.dockGraph() : this.popGraph(), { glyph: this.host.floating ? "dock" : "pop-out", small: true, kind: "ghost", hint: this.host.floating ? "Dock the workflow view back above step settings" : "Pop out just the workflow graph or list" }).h(24)))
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
  }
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
  }
  settings() {
    const t = workflowTheme(), s = this.w.steps.find(s => s.id === this.selected);
    if (!s) return hint("Select a step to edit its settings.");
    const agent = this.agents.find(a => a.key === s.agent), index = ordered(this.w.steps).findIndex(x => x.id === s.id);
    const execution = executionOptions(agent, s.modelMode === "custom" && !s.model ? "__custom_pending__" : s.model);
    const model = agent?.models?.find(m => m.id === s.model)?.name ?? (s.model || (s.modelMode === "custom" ? "Custom model ID" : "Default model"));
    const agentsField = v_flex().flex_1().min_w(0).gap(6)
      .child(h_flex().items_center().h(20).child(div().flex_1().child(label("Agent")))
        .child(button("refresh", "", cx => this.refresh(cx), { glyph: "refresh", small: true, kind: "ghost", disabled: this.refreshing, hint: this.refreshing ? "Checking installed agents…" : "Refresh agents and models" })))
      .child(this.picker("agent", agent?.name ?? (s.agent || "Choose an agent"), this.agents.map(a => ({ id: a.key, name: a.name, selected: a.key === s.agent })), id => {
        if (s.agent !== id) { s.agent = id; s.model = ""; s.modelMode = "default"; s.speed = ""; s.reasoningEffort = ""; this.tuningNote = null; }
      }, "agent"));
    const modelsField = v_flex().flex_1().min_w(0).gap(6)
      .child(h_flex().h(20).gap(5).items_center().child(label("Model"))
        .child(div().id("wf-model-note").tooltip(agent?.note ?? "Select an agent to see its model choices").text_color(t.dim).child(icon("info", 11))))
      .child(this.picker("model", model, [
        { id: "", name: "Default model", selected: !s.model && s.modelMode !== "custom" },
        ...(agent?.models ?? []).map(m => ({ ...m, selected: s.model === m.id && s.modelMode !== "custom" })),
        ...(agent?.modelFlag ? [{ id: "__custom__", name: "Custom model ID…", selected: s.modelMode === "custom" }] : [])
      ], id => { s.model = id === "__custom__" ? "" : id; s.modelMode = id === "__custom__" ? "custom" : id ? "catalog" : "default"; this.normalizeExecution(s); }, "model"));
    const agentRow = this.width >= 390 ? h_flex().gap(10).items_start().child(agentsField).child(modelsField) : v_flex().gap(12).child(agentsField).child(modelsField);
    const speedField = v_flex().flex_1().min_w(0).gap(6).child(label("Model speed"))
      .child(this.picker("speed", execution.speeds.find(o => o.id === normalizeSpeed(s.speed || ""))?.name ?? s.speed,
        execution.speeds.map(o => ({ ...o, selected: o.id === normalizeSpeed(s.speed || "") })), id => { s.speed = id; this.tuningNote = null; }, "speed", execution.speeds.length <= 1));
    const reasoningField = v_flex().flex_1().min_w(0).gap(6).child(label("Reasoning effort"))
      .child(this.picker("reasoning", execution.efforts.find(o => o.id === (s.reasoningEffort || ""))?.name ?? s.reasoningEffort,
        execution.efforts.map(o => ({ ...o, selected: o.id === (s.reasoningEffort || "") })), id => { s.reasoningEffort = id; this.tuningNote = null; }, "reasoning", execution.efforts.length <= 1));
    const executionRow = this.width >= 390 ? h_flex().gap(10).items_start().child(speedField).child(reasoningField) : v_flex().gap(12).child(speedField).child(reasoningField);
    const parents = s.upstream.map(id => this.w.steps.find(x => x.id === id)?.name ?? "Missing step");
    return v_flex().min_w(0).gap(16)
      .child(h_flex().gap(7).items_center()
        .child(icon("sliders", 14).text_color(t.muted))
        .child(div().flex_1().text_size(12).font_semibold().child(`Step ${index + 1} settings`))
        .child(button("remove-step", "", () => this.removeStep(), { glyph: "trash", kind: "ghost", small: true, hint: "Remove this step and its connections" })))
      .child(v_flex().gap(6).child(label("Step name")).child(this.field("name")))
      .child(agentRow)
      .when(Boolean(s.modelMode === "custom" || s.model && !agent?.models?.some(m => m.id === s.model)), el => el.child(v_flex().gap(6).child(label("Custom model ID")).child(this.field("model"))))
      .child(executionRow)
      .when(Boolean(this.tuningNote), el => el.child(hint(this.tuningNote)))
      .when(!["codex", "claude"].includes(agent?.executionKind), el => el.child(hint("This agent hasn’t advertised speed or reasoning controls. Default uses its own settings.")))
      .when(agent?.executionKind === "claude" && execution.speeds.length === 1, el => el.child(hint("Speed choices appear for a listed model that offers fast mode. Default uses Claude Code’s own setting.")))
      .when(agent?.executionKind === "codex" && execution.efforts.length === 1, el => el.child(hint("Choose a listed model to see its verified reasoning options.")))
      .when(Boolean(s.speed && !["default", "standard"].includes(s.speed)), el => el.child(hint("Faster processing can use more of your plan.")))
      .child(v_flex().gap(6)
        .child(h_flex().justify_between().child(label("What should this step do?")).child(div().text_size(10).text_color(t.dim).child("Prompt")))
        .child(this.field("prompt", true))
        .child(hint(s.upstream.length ? "Runs in its own session. Choose how much upstream context to include below." : "No upstream context. Starts with your task in its own session.")))
      .child(v_flex().gap(8).pt(12).border_t_1().border_color(t.border)
        .child(button("connections", "Wait for other steps", () => { this.connections = !this.connections; }, { glyph: "branch", kind: "ghost", hint: "Choose every step that must finish first" })
          .w_full().justify_start().px(0).child(div().flex_1()).child(icon(this.connections ? "chevron-down" : "chevron-right", 13).text_color(t.muted)))
        .child(hint(parents.length ? `Starts after ${parents.join(" + ")}` : "No dependencies. Ready when its turn comes."))
        .when(parents.length > 0, el => el.child(v_flex().gap(6).pt(3)
          .child(label("Default upstream context"))
          .child(this.picker("context", CONTEXT_OPTIONS.find(o => o.id === contextMode(s))?.name ?? "Choose context", CONTEXT_OPTIONS.map(o => ({ ...o, selected: o.id === contextMode(s) })), mode => { s.upstreamContext = mode; }, "prompt"))
          .child(hint("Expand Wait for other steps to request specific evidence or set a connection to wait only."))))
        .when(!parents.length, el => el.child(hint("Independent step · no upstream notes are added.")))
        .when(Boolean(this.connections), el => el.child(v_flex().gap(5)
          .when(this.w.steps.length === 1, el => el.child(hint("Add another step to connect it here.")))
          .children(ordered(this.w.steps).filter(x => x.id !== s.id).map(x => {
            const checked = s.upstream.includes(x.id);
            const candidate = copy(this.w); candidate.steps.find(n => n.id === s.id).upstream.push(x.id);
            const cycle = !checked && validate(candidate).some(e => e.startsWith("Cycle"));
            const link = button(`link-${x.id}`, x.name, () => {
              setUpstream(s, checked ? s.upstream.filter(id => id !== x.id) : [...s.upstream, x.id]);
              this.editingRequest = null; this.draft();
            }, { kind: "ghost", disabled: cycle, hint: cycle ? "This connection would create a cycle" : `${checked ? "Disconnect" : "Wait for"} ${x.name}` })
              .w_full().justify_start().bg(checked ? tint(t.surface, t.accent, 0.07) : t.surface).border_color(checked ? t.accent : t.border)
              .child(div().flex_1()).child(icon(checked ? "check" : "plus", 13).text_color(checked ? t.accent : t.dim));
            return checked ? v_flex().gap(4).child(link).child(this.dependencyControls(s, x)) : link;
          })))))
      .child(v_flex().gap(8).pt(9).border_t_1().border_color(t.border)
        .child(button("advanced", "Advanced", () => { this.advanced = !this.advanced; }, { glyph: "sliders", kind: "ghost" })
          .w_full().justify_start().px(0).child(div().flex_1()).child(icon(this.advanced ? "chevron-down" : "chevron-right", 13).text_color(t.muted)))
        .when(Boolean(this.advanced), el => el.child(v_flex().gap(7)
          .child(label("Step timeout"))
          .child(h_flex().gap(8).items_center().child(div().w(80).child(this.field("timeout"))).child(hint(`minutes · 1–${MAX_STEP_TIMEOUT_MINUTES}`)))
          .child(hint("At the limit, Herdr allows up to two minutes to save a progress report before stopping the agent. New steps wait until you retry."))
          .child(hint("Counts from launch, including time waiting for input. Retry uses the saved report. This is a runtime limit, not a dollar budget.")))));
  }
  reportBody(id, text) {
    // The viewport stays bounded while its separate text child measures at
    // full height. Native scrolling then sees all of the captured output.
    return v_flex().id(`${id}-wheel-boundary`).min_w(0).flex_none()
      // Let the native child scroll before containing the wheel event. A
      // handler on the scroller itself could intercept its own scrolling.
      .on_scroll_wheel((_event, cx) => cx.stop_propagation())
      .child(v_flex().id(id).h(ACTIVITY_TEXT_HEIGHT).min_h(0).min_w(0).flex_none().pr(18).overflow_y_scrollbar().mode("always")
        .child(div().w_full().min_w(0).flex_none().text_size(11).line_height(1.45).child(text)));
  }
  // Run history keeps an archived result's metadata only. Read its text from
  // Herdr's app data the first time a card shows it.
  reportText(report, step, cx) {
    if (typeof report.text === "string") return report.text;
    if (!report.fileSaved) return formatHandoff(report, step);
    const key = `${report.path}#${report.created}`;
    if (!this.reportTexts.has(key) && cx) {
      this.reportTexts.set(key, undefined);
      cx.spawn(async cx => {
        let text = null;
        try { text = await readTextFile(report.path); } catch { text = null; }
        this.reportTexts.set(key, text); cx.notify();
      });
    }
    const text = this.reportTexts.get(key);
    return text === undefined ? "Loading the saved result…" : text ?? "The saved result could not be read. Open the step’s tab, or use Recapture result.";
  }
  runCard(r, all = this.runner.all(), cx = null) {
    const t = workflowTheme(), status = runStatus(r), complete = r.steps.filter(s => s.status === "complete").length;
    const deletion = this.runner.deletion(r.workflow);
    const active = !["complete", "cancelled"].includes(status);
    const expanded = this.expanded[r.id] ?? active;
    const canRerun = expanded && status === "complete" && !deletion && !hasUnfinishedRun(all, r.workflow, r.space, r.id);
    const date = new Date(r.created).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const previews = expanded ? promptPreviews(r.steps) : null;
    const deleteButton = button(`${expanded ? "delete-workflow-run" : "delete-activity"}-${r.id}`, expanded ? "Delete workflow" : "", cx => this.deleteWorkflow(r.workflow, cx), {
      glyph: "trash", kind: "danger", small: true, disabled: Boolean(deletion && deletion.state !== "failed"),
      hint: "Delete workflow and all of its runs, agents and generated notes"
    });
    return v_flex().min_w(0).flex_none().rounded(10).border_1().border_color(["needs_input", "result_missing", "failed", "timing_out", "timeout"].includes(status) ? tint(t.border, t.blocked, 0.4) : t.border).bg(t.surface)
      .child(h_flex().items_start().min_w(0)
        .child(Button.new(`wf-run-${r.id}`).flex_1().min_w(0).p(12).gap(9).flex().items_start().rounded(9).text_color(t.foreground)
        .hover(el => el.bg(t.hover)).focus(el => el.bg(t.hover)).accessibility_label(`${r.name}: ${status}. ${expanded ? "Collapse" : "Expand"} run`)
        .on_click((_e, cx) => { this.expanded[r.id] = !expanded; cx.notify(); })
        .child(div().pt(2).child(statusIcon(status, 15)))
        .child(v_flex().flex_1().min_w(0).gap(6)
          .child(div().text_size(12.5).font_semibold().truncate().child(r.name))
          .child(div().text_size(10.5).text_color(t.muted).truncate().child(`${r.spaceName} · ${date}`))
          .child(h_flex().gap(3).h(3).w_full().children(ordered(r.steps).map(s => div().flex_1().h(3).rounded(2).bg(s.status === "queued" ? t.border : colorFor(s.status)))))
          .child(h_flex().gap(6).items_center().child(div().flex_1().text_size(10.5).text_color(t.muted).child(`${complete} of ${r.steps.length} steps complete`))
            .when(Boolean(r.paused && !r.cancelled && status !== "paused"), el => el.child(badge("paused")))
            .child(badge(status))))
        .child(div().pt(2).child(icon(expanded ? "chevron-down" : "chevron-right", 13).text_color(t.dim))))
        .when(!expanded, el => el.child(deleteButton.mr(7).mt(9))))
      .when(expanded, el => el.child(v_flex().px(12).pb(12).gap(10)
        .child(h_flex().gap(5).items_center().text_color(t.dim).tooltip(r.folder)
          .child(icon("folder", 12)).child(div().min_w(0).truncate().text_size(10.5).child(r.folder)))
        .child(h_flex().min_w(0).items_center().flex_wrap().gap(6)
          .when(!deletion && canPauseRun(r), el => el.child(r.paused
            ? button(`resume-${r.id}`, "Resume run", cx => this.runner.setPaused(r.id, false, cx), { glyph: "play", small: true, hint: "Allow ready steps to start" })
            : button(`pause-${r.id}`, "Pause run", cx => this.runner.setPaused(r.id, true, cx), { glyph: "pause", small: true, hint: "Hold queued steps. Steps already started keep running." })))
          .when((active || r.cancelError) && !deletion, el => el.child(button(`cancel-${r.id}`, "Cancel run", cx => this.runner.cancel(r.id, cx), { glyph: "stop", small: true, kind: "danger" })))
          .child(deleteButton.ml_auto()))
        .when(Boolean(r.cancelError), el => el.child(div().p(8).rounded(7).bg(tint(t.surface, t.blocked, 0.08)).text_color(t.blocked).text_size(11).child(r.cancelError)))
        .children(ordered(r.steps).map((s, i) => {
          const attention = ["needs_input", "result_missing", "failed", "timing_out", "timeout"].includes(s.status);
          const reportKey = `${r.id}/${s.id}`, progress = s.checkpoint ?? s.retryContext;
          const resultText = s.handoff && this.expandedReports[reportKey + "/handoff"] ? this.reportText(s.handoff, s, cx) : "";
          const exists = this.tabExists(s, r);
          const parents = s.upstream.map(id => r.steps.find(x => x.id === id)).filter(Boolean);
          const prerequisites = parents.filter(parent => parent.status !== "complete");
          const sources = contextParents(r, s);
          const contextLines = ["summary_files", "files"].flatMap(mode => {
            const names = sources.filter(p => dependencyMode(s, p.id) === mode).map(p => p.name);
            const label = CONTEXT_OPTIONS.find(o => o.id === mode).name;
            return names.length ? [hint(`${label} from ${names.join(" + ")}`)] : [];
          });
          const detail = s.status === "queued" ? r.paused ? "Waiting for Resume" : prerequisites.length ? `Waiting for ${prerequisites.map(parent => parent.name).join(" + ")}` : "Queued to start"
            : s.status === "complete" ? s.handoff?.summaryStatus === "unavailable" ? "Task complete; result unavailable. Open the tab to inspect its output." : [s.model || "Default model", tuningSummary(s)].filter(Boolean).join(" · ") : s.status === "running" ? "Working in its own tab" : s.status === "needs_input" ? "Open the tab to answer. Dependent steps will wait." : s.detail;
          return v_flex().flex_none().gap(7).pt(10).border_t_1().border_color(t.border)
            .child(h_flex().gap(7).items_center()
              .child(div().size(21).flex_none().flex().items_center().justify_center().rounded(6).bg(t.raised).text_color(t.muted).text_size(10).child(String(i + 1)))
              .child(div().min_w(0).flex_1().text_size(12).font_medium().truncate().child(s.name))
              .child(badge(s.status, s.status === "timing_out" ? s.timeoutError ? "Stop failed" : s.timeoutPhase === "checkpoint" ? "Saving progress" : "Stopping agent" : titles[s.status])))
            .child(div().min_w(0).whitespace_normal().text_size(11).line_height(1.4).text_color(t.muted).child(previews.get(s.id)))
            .when(Boolean(detail), el => el.child(div().text_size(11).line_height(1.4).text_color(attention ? colorFor(s.status) : t.muted).child(detail)))
            .when(s.status !== "complete" && Boolean(tuningSummary(s)), el => el.child(hint(tuningSummary(s))))
            .children(contextLines)
            .child(h_flex().gap(6).flex_wrap()
              .when(exists, el => el.child(button(`open-${r.id}-${s.id}`, s.status === "needs_input" ? "Answer in tab" : "Open tab", () => this.open(s, r), { small: true, glyph: "arrow-up-right", kind: s.status === "needs_input" ? "primary" : "secondary" })))
              .when(!exists && Boolean(s.tab), el => el.child(div().py(4).text_size(10.5).text_color(t.dim).child("Tab closed")))
              .when(Boolean(progress), el => el.child(button(`report-${r.id}-${s.id}`, this.expandedReports[reportKey] ? "Hide report" : "Report", () => { this.expandedReports[reportKey] = !this.expandedReports[reportKey]; }, { small: true, glyph: "prompt", hint: "View the saved progress report and handoff notes" })))
              .when(Boolean(s.handoff), el => el.child(button(`handoff-${r.id}-${s.id}`, this.expandedReports[reportKey + "/handoff"] ? "Hide result" : "Result", () => { this.expandedReports[reportKey + "/handoff"] = !this.expandedReports[reportKey + "/handoff"]; }, { small: true, glyph: "prompt", hint: "View this step’s captured output, handoff and observed file changes" })))
              .when(!r.cancelled && (s.status === "result_missing" || s.status === "complete" && s.handoff?.summaryStatus === "unavailable"), el => el.child(button(`recapture-${r.id}-${s.id}`, "Recapture result", cx => this.runner.recapture(r.id, s.id, cx), { small: true, glyph: "refresh", kind: "primary", hint: "Recover the completed reply without rerunning the task" })))
              .when(canRerun && !r.steps.some(step => step.upstream.includes(s.id)), el => el.child(button(`rerun-${r.id}-${s.id}`, "Rerun step", cx => this.runner.retry(r.id, s.id, cx, true), { small: true, glyph: "refresh", disabled: this.runner.isBusy(r.id, s.id), hint: "Run this final step again with current parent results; preserve the previous result file" })))
              .when(!r.cancelled && s.status === "timing_out" && Boolean(s.timeoutError), el => el.child(button(`retry-stop-${r.id}-${s.id}`, "Retry stop", cx => this.runner.stopTimedOut(r.id, s.id, cx, true), { small: true, glyph: "stop", kind: "danger" })))
              .when(!r.cancelled && (["failed", "timeout"].includes(s.status) || s.status === "needs_input" && s.submittedTurn == null), el => el.child(button(`retry-${r.id}-${s.id}`, "Retry step", cx => this.runner.retry(r.id, s.id, cx), { small: true, glyph: "refresh", disabled: this.runner.isBusy(r.id, s.id), hint: s.checkpoint ? "Continue this task in a new session with its saved progress report" : "Retry this step in a fresh session" }))))
            .when(Boolean(progress) && Boolean(this.expandedReports[reportKey]), el => el.child(v_flex().min_w(0).flex_none().gap(6).p(9).rounded(8).border_1().border_color(t.border).bg(t.canvas)
              .child(h_flex().gap(6).items_center().child(div().flex_1().min_w(0).truncate().text_size(10).text_color(t.muted).tooltip(progress.path).child(progress.fileSaved ? "Herdr data · " + progress.relative.replace(/^data\//, "") : "Saved in Activity · report file unavailable"))
                .child(button(`copy-report-${r.id}-${s.id}`, "", cx => cx.write_to_clipboard(progress.text), { small: true, kind: "ghost", glyph: "copy", hint: "Copy progress report" })))
              .child(this.reportBody(`wf-report-content-${r.id}-${s.id}`, progress.text))
              .when(Boolean(progress.errors?.length), el => el.child(hint(progress.errors.join("\n"))))))
            .when(Boolean(s.handoff) && Boolean(this.expandedReports[reportKey + "/handoff"]), el => el.child(v_flex().min_w(0).flex_none().gap(6).p(9).rounded(8).border_1().border_color(t.border).bg(t.canvas)
              .child(h_flex().gap(6).items_center().child(div().flex_1().min_w(0).truncate().text_size(10).text_color(t.muted).tooltip(s.handoff.path).child(s.handoff.fileSaved ? "Herdr data · " + s.handoff.relative.replace(/^data\//, "") : "Result saved in Activity"))
                .child(button(`copy-handoff-${r.id}-${s.id}`, "", cx => cx.write_to_clipboard(resultText), { small: true, kind: "ghost", glyph: "copy", hint: "Copy step result" })))
              .child(this.reportBody(`wf-handoff-content-${r.id}-${s.id}`, resultText))
              .when(Boolean(s.handoff.errors?.length), el => el.child(hint(s.handoff.errors.join("\n"))))));
        }))));
  }
  runs(cx) {
    const t = workflowTheme(), active = spaces().find(s => s.active);
    const all = shared(RUNS) ?? [];
    const rank = r => ["needs_input", "result_missing"].includes(runStatus(r)) ? 0 : ["failed", "timeout"].includes(runStatus(r)) ? 1 : !["complete", "cancelled"].includes(runStatus(r)) ? 2 : 3;
    const runs = (this.thisSpace ? all.filter(r => r.space === active?.id) : [...all]).sort((a, b) => rank(a) - rank(b) || b.created - a.created);
    const inProgress = runs.filter(r => !["complete", "cancelled"].includes(runStatus(r))).length;
    return v_flex().min_w(0).flex_none().gap(12)
      .child(h_flex().items_center().gap(7)
        .child(div().flex_1().text_size(11).text_color(t.muted).child(inProgress ? `${inProgress} in progress` : "Recent runs"))
        .child(button("space-filter", this.thisSpace ? "This space" : "All spaces", () => { this.thisSpace = !this.thisSpace; }, { small: true, kind: "ghost", glyph: "folder", hint: "Toggle between this space and all spaces" })))
      .when(!runs.length, el => el.child(v_flex().py(35).gap(12).items_center()
        .child(icon("activity", 30).text_color(t.muted))
        .child(section(this.thisSpace && all.length ? "No runs in this space" : "Your runs will appear here", "Run a workflow to follow each step’s progress."))
        .child(button("empty-build", this.thisSpace && all.length ? "Show all spaces" : "Go to builder", () => { if (this.thisSpace && all.length) this.thisSpace = false; else this.mode = "edit"; }, { glyph: "chevron-right" }))))
      .children(runs.map(r => this.runCard(r, all, cx)));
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
    const unfinished = latest && !latest.cancelled && latest.steps.some(s => activeStates.includes(s.status) || ["failed", "timeout"].includes(s.status));
    if (this.mode === "runs") return h_flex().h(48).px(12).py(8).gap(10).items_center().flex_none().border_t_1().border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).tooltip("Runs continue with this panel closed.").child("Runs keep going"))
      .child(button("back-build", "Back to builder", () => { this.mode = "edit"; }, { glyph: "step", small: true }).h(30));
    const firstIncomplete = this.w.steps.find(s => !s.prompt.trim() || !s.agent || !s.name.trim());
    const readiness = deletion ? deletion.state === "failed" ? "Agent cleanup needs attention" : "Stopping and removing workflow agents…" : this.refreshing ? "Checking agents…" : unfinished ? "This workflow has an unfinished run" : errors.length ? firstIncomplete ? `Finish setting up ${firstIncomplete.name || "your step"}` : "Check workflow settings" : `${this.w.steps.length} ${this.w.steps.length === 1 ? "step" : "steps"} · Ready to run`;
    const folder = focused()?.cwd || active?.folder;
    return h_flex().id("wf-footer").h(48).px(12).py(8).gap(10).items_center().flex_none().bg(t.chrome).border_t_1().border_color(t.border)
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().min_w(0).gap(5).items_center().text_color(t.muted).tooltip(folder || "Choose a Herdr space")
          .child(icon("folder", 11)).child(div().flex_1().min_w(0).truncate().text_size(11).line_height(1.2).child(active ? `Runs in ${active.name}` : "Choose a space to run")))
        .when(Boolean(this.w.steps.length), el => el.child(h_flex().min_w(0).gap(5).items_center().text_size(10).line_height(1.2).text_color(t.dim).tooltip(readiness)
          .child(div().size(5).flex_none().rounded(3).bg(!errors.length && !this.refreshing ? t.done : t.dim))
          .child(div().flex_1().min_w(0).truncate().child(readiness)))))
      .child(button("run", deletion ? "" : unfinished ? "View run" : "Run", cx => {
        if (deletion) this.deleteWorkflow(this.w.id, cx);
        else if (unfinished) { this.mode = "runs"; this.expanded[latest.id] = true; }
        else { if (firstIncomplete) this.select(firstIncomplete.id); this.start(cx); }
      }, { glyph: deletion ? "trash" : unfinished ? "activity" : "play", small: true, kind: deletion ? "danger" : "primary", disabled: deletion ? deletion.state !== "failed" : this.refreshing || !active || !this.w.steps.length, hint: deletion ? "Delete this workflow and all of its agent sessions" : unfinished ? "Open this workflow’s unfinished run" : "Run ready steps in parallel in the selected space" }).h(30).px(10));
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
    if (this.reorderUndo && this.mode === "edit" && this.notices.visible("step-moved", this.reorderUndo, cx)) children.push(this.notice(all.some(r => r.workflow === this.w.id && !r.cancelled && r.steps.some(s => activeStates.includes(s.status))) ? "Step moved. Applies to the next run." : "Step moved", () => this.undoReorder(), "Undo"));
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
      return v_flex().id("wf-floating-graph").size_full().min_w(0).min_h(0).rounded(10).border_1().border_color(workflowTheme().border).bg(workflowTheme().canvas).text_color(workflowTheme().foreground).track_focus(this.handle)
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
    const modeButton = (id, text, glyph) => button(`mode-${id}`, text, () => { this.mode = id; this.error = null; this.menu = null; this.library = false; this.detailsScroll.scroll_to_item(0); }, { glyph, kind: "ghost", small: true })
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
        .when(this.mode === "edit" && Boolean(this.removed || this.reorderUndo), el => el.child(button("undo", "", () => { if (this.reorderUndo) this.undoReorder(); else this.undoRemove(); }, { glyph: "undo", small: true, kind: "ghost", hint: this.reorderUndo ? "Undo step move" : "Undo step removal" })))
        .child(button("new", "", () => this.newWorkflow(), { glyph: "plus", small: true, kind: "ghost", hint: "New workflow" }))
        .child(button("close", "", () => this.host.closePanel(), { glyph: "close", small: true, kind: "ghost", hint: "Close panel · docks the workflow view; runs keep going" })))
      .child(h_flex().mx(12).mb(12).p(3).gap(3).rounded(8).bg(t.canvas).flex_none()
        .child(modeButton("edit", "Build", "step"))
        .child(modeButton("runs", pending.length ? `Activity  ${pending.length}` : "Activity", "activity")))
      .when(!this.library && this.deletionVisible(observed, cx), el => el.child(div().px(12).pb(10).child(this.deletionNotice(observed))))
      .when(this.mode === "edit", el => el.child(v_flex().px(14).pb(12).gap(7).flex_none()
        .child(h_flex().h(22).items_center()
          .child(div().flex_1().child(label("Workflow name")))
          .child(button("save", "", () => this.save(), { glyph: this.saved ? "check" : "save", small: true, kind: "ghost", disabled: this.saved || Boolean(deletion), hint: this.saved ? "Saved to your library" : "Save to your library · ⌘S / Ctrl+S" }))
          .child(button("delete-current", "", cx => this.deleteWorkflow(this.w.id, cx), { glyph: "trash", small: true, kind: "danger", disabled: Boolean(deletion && deletion.state !== "failed"), hint: "Delete this workflow, all its runs, agents and generated notes" })))
        .child(this.field("workflow"))))
      .when(this.mode === "edit" && this.w.steps.length > 0, el => el.child(this.builder(serious, all, latest, cx)))
      .when(this.mode === "edit" && !this.w.steps.length, el => el.child(this.empty()))
      .when(this.mode === "runs", el => el.child(this.details(serious, all, cx)))
      .child(this.footer(active, latest));
  }
}
