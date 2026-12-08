import { div } from "gpui-kit";
import { h_flex, v_flex, Button, Popover, Input, Textarea, TextareaState } from "gpui-base";
import { MAX_STEP_TIMEOUT_MINUTES, BRIEF_LIMIT, ordered, dependents } from "./graph.js";
import { executionOptions, normalizeSpeed } from "./execution.js";
import { PICKER_MAX_AGE } from "./discovery.js";
import { workflowTheme, icon, tint, button, label, hint } from "./ui.js";
import { CONTEXT_OPTIONS, contextMode } from "./context.js";
import { REQUEST_LIMIT, dependencyRequest, setDependencyRequest, setUpstream } from "./dependencies.js";

// Workflows methods for the selected step's settings.
// Picker sizes in pixels: the tallest list, and a row without and with a description.
const PICKER_HEIGHT = 380, PICKER_ROW = 34, PICKER_ROW_WITH_NOTE = 52;

export const settingsView = {
  field(key, multiline = false) {
    const t = workflowTheme();
    return (multiline ? Textarea.new(this.inputs[key]).h(this.height < 650 ? 106 : 132) : Input.new(this.inputs[key]).h(key === "workflow" ? 36 : 34))
      .w_full().min_w(0).px(10).rounded(8).border_1().border_color(this.focusedField === key ? t.accent : t.input)
      .bg(t.background).text_color(t.foreground).text_size(key === "workflow" ? 14 : 12.5)
      .accessibility_label({ workflow: "Workflow name", brief: "Workflow brief", name: "Step name", prompt: "Step prompt", model: "Custom model ID", timeout: "Timeout in minutes" }[key]);
  },
  // The brief is shared by every step, so it stays folded until needed.
  briefEditor() {
    const t = workflowTheme(), length = (this.w.brief ?? "").length;
    const summary = length ? `${length.toLocaleString("en-US")} of ${BRIEF_LIMIT.toLocaleString("en-US")} characters` : "None";
    return v_flex().gap(6)
      .child(button("brief", "Brief for every step", () => { this.briefOpen = !this.briefOpen; }, { glyph: "prompt", kind: "ghost", small: true,
        hint: "Facts every step receives before its own task" })
        .w_full().justify_start().px(0)
        .child(div().flex_1()).child(div().text_size(10).text_color(length > BRIEF_LIMIT ? t.blocked : t.dim).child(summary))
        .child(icon(this.briefOpen ? "chevron-down" : "chevron-right", 13).text_color(t.muted)))
      .when(Boolean(this.briefOpen), el => el.child(this.field("brief", true))
        .child(hint("Herdr adds this to every step's task. Keep each step's own prompt to its scope, decisions, starting files and checks.")));
  },
  normalizeExecution(s) {
    const agent = this.agents.find(a => a.key === s.agent);
    const options = executionOptions(agent, s.modelMode === "custom" && !s.model ? "__custom_pending__" : s.model);
    let reset = false;
    if (s.speed && !options.speeds.some(o => o.id === normalizeSpeed(s.speed))) { s.speed = ""; reset = true; }
    if (s.reasoningEffort && !options.efforts.some(o => o.id === s.reasoningEffort)) { s.reasoningEffort = ""; reset = true; }
    this.tuningNote = reset ? "Unsupported performance settings returned to Default for this model." : null;
  },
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
  },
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
  },
  picker(id, current, options, choose, glyph, disabled = false) {
    const t = workflowTheme(), selected = options.findIndex(o => o.selected);
    const commit = (index) => { const option = options[index]; if (!option) return; choose(option.id); this.menu = null; this.draft(); this.populate(); };
    // Only one picker is open at a time, so they share a scroll handle. Option i
    // is the list's child i: nothing else goes in the list while it has options.
    // As in the Library, a long list needs a definite height and rows that
    // don't shrink: max-height alone squeezes the rows and leaves nothing to scroll.
    const rows = options.reduce((sum, o) => sum + (o.description ? PICKER_ROW_WITH_NOTE : PICKER_ROW) + 2, 8);
    const list = v_flex().id(`wf-options-${id}`).w(Math.max(220, Math.min(350, this.width - 28))).flex_none().p(5).gap(2)
      .when(rows > PICKER_HEIGHT, el => el.h(PICKER_HEIGHT))
      .overflow_y_scrollbar().track_scroll(this.pickerScroll).rounded(10).bg(t.popover).border_1().border_color(t.border)
      .track_focus(this.pickerHandles[id]).on_key_down((e, cx) => {
        const move = { down: 1, up: -1, pagedown: 8, pageup: -8 }[e.key];
        if (move && options.length) {
          const from = this.highlight ?? 0;
          this.highlight = Math.abs(move) === 1 ? (from + move + options.length) % options.length : Math.max(0, Math.min(options.length - 1, from + move));
          this.pickerScroll.scroll_to_item(this.highlight); cx.stop_propagation(); cx.notify();
        }
        if (e.key === "home" || e.key === "end") { this.highlight = e.key === "home" ? 0 : Math.max(0, options.length - 1); this.pickerScroll.scroll_to_item(this.highlight); cx.stop_propagation(); cx.notify(); }
        if (e.key === "enter") { commit(this.highlight ?? 0); cx.stop_propagation(); cx.notify(); }
        if (e.key === "escape") { this.menu = null; cx.stop_propagation(); cx.notify(); }
      })
      .when(!options.length, el => el.child(div().p(10).child(hint(this.refreshing ? "Finding installed agents…" : "No agents found. Use Refresh to check again."))))
      .children(options.map((o, i) => Button.new(`wf-option-${id}-${i}`).w_full().flex_none().min_h(PICKER_ROW).px(9).py(7).gap(8).flex().items_center().rounded(6)
        .bg((this.highlight ?? selected) === i ? t.selected : t.popover).text_color(t.foreground).text_size(12).hover(el => el.bg(t.hover)).focus(el => el.bg(t.selected))
        .accessibility_label(o.name).selected(Boolean(o.selected)).on_click((_e, cx) => { commit(i); cx.notify(); })
        .child(div().w(14).flex_none().when(o.selected, el => el.child(icon("check", 13).text_color(t.accent))))
        .child(v_flex().flex_1().min_w(0).gap(3).child(div().child(o.name))
          .when(Boolean(o.description), el => el.child(div().text_size(10.5).line_height(1.35).text_color(t.muted).child(o.description))))));
    return Popover.new(`wf-select-${id}`).disabled(disabled).open(!disabled && this.menu === id).anchor("bottom_left").track_focus(this.pickerHandles[id])
      .on_open_change((open, cx) => {
        this.menu = open ? id : null; if (open) this.library = false; this.highlight = Math.max(0, selected);
        if (open) this.pickerScroll.scroll_to_item(this.highlight);
        if (open && ["agent", "model"].includes(id)) this.refreshIfStale(cx, PICKER_MAX_AGE);
        cx.notify();
      })
      .trigger(Button.new(`wf-pick-${id}`).w_full().h(35).px(10).gap(8).flex().items_center().rounded(8)
        .border_1().border_color(this.menu === id ? t.accent : t.input).bg(t.background).text_color(t.foreground).text_size(12)
        .disabled(disabled).when(disabled, el => el.opacity(0.55))
        .hover(el => el.border_color(t.accent)).focus(el => el.border_color(t.accent))
          .accessibility_label(`${({ agent: "Agent", model: "Model", speed: "Model speed", reasoning: "Reasoning effort", context: "Upstream context" })[id]}: ${current}`)
        .child(icon(glyph, 14).text_color(t.muted)).child(div().min_w(0).flex_1().truncate().child(current))
        .child(icon("chevron-down", 13).text_color(t.muted)))
      .content(list);
  },
  settings() {
    const t = workflowTheme(), s = this.w.steps.find(s => s.id === this.selected);
    if (!s) return hint("Select a step to edit its settings.");
    const agent = this.agents.find(a => a.key === s.agent), index = ordered(this.w.steps).findIndex(x => x.id === s.id);
    const execution = executionOptions(agent, s.modelMode === "custom" && !s.model ? "__custom_pending__" : s.model);
    const model = agent?.models?.find(m => m.id === s.model)?.name ?? (s.model || (s.modelMode === "custom" ? "Custom model ID" : "Default model"));
    const agentsField = v_flex().flex_1().min_w(0).gap(6)
      .child(h_flex().items_center().h(20).child(div().flex_1().child(label("Agent")))
        .child(button("refresh", "", cx => this.refresh(cx), {
          glyph: "refresh", small: true, kind: "ghost", disabled: this.refreshing,
          hint: this.refreshing ? "Checking installed agents…" : "Refresh agents and models"
        })))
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
    // Waiting for a step that already waits for this one would close a cycle.
    const waitingOnThis = dependents(this.w.steps, s.id);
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
      .when(agent?.executionKind === "claude" && execution.speeds.length === 1,
        el => el.child(hint("Speed choices appear for a listed model that offers fast mode. Default uses Claude Code’s own setting.")))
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
          .child(this.picker("context", CONTEXT_OPTIONS.find(o => o.id === contextMode(s))?.name ?? "Choose context",
            CONTEXT_OPTIONS.map(o => ({ ...o, selected: o.id === contextMode(s) })), mode => { s.upstreamContext = mode; }, "prompt"))
          .child(hint("Expand Wait for other steps to request specific evidence or set a connection to wait only."))))
        .when(!parents.length, el => el.child(hint("Independent step · no upstream notes are added.")))
        .when(Boolean(this.connections), el => el.child(v_flex().gap(5)
          .when(this.w.steps.length === 1, el => el.child(hint("Add another step to connect it here.")))
          .children(ordered(this.w.steps).filter(x => x.id !== s.id).map(x => {
            const checked = s.upstream.includes(x.id);
            const cycle = !checked && waitingOnThis.has(x.id);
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
  },
};
