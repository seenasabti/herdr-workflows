import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Button } from "gpui-base";
import { theme as herdrTheme } from "herdr";

// Orange nodes and neutral actions are scoped to the Workflows panel.
export function workflowTheme() {
  const t = herdrTheme();
  return { ...t, accent: t.solid, accent_foreground: t.solid_foreground,
    nodeAccent: "#fab387", nodeAccentForeground: "#11111b" };
}

export const titles = { queued: "Queued", launching: "Starting", submitting: "Starting", running: "Running", needs_input: "Needs input", result_missing: "Result missing", saving_context: "Saving handoff", timing_out: "Saving & stopping", complete: "Complete", failed: "Failed", timeout: "Timed out", cancelled: "Cancelled", cancelling: "Stopping" };

function formatPromptPreview(summary) {
  if (!summary) return "No prompt available";
  const text = summary.replace(/\s+/g, " ").trim();
  const chars = Array.from(text);
  if (chars.length <= 180) return `TL;DR · ${text}`;
  const prefix = chars.slice(0, 179).join("");
  const lastSpace = prefix.lastIndexOf(" ");
  const excerpt = chars[179] === " " || lastSpace < 0 ? prefix : prefix.slice(0, lastSpace);
  return `TL;DR · ${excerpt.trimEnd()}…`;
}

export function promptPreviews(steps) {
  const previews = new Map(), legacy = new Map(), counts = new Map();
  for (const step of steps) {
    const text = (step.prompt ?? "").trim();
    const heading = /^tl;?dr:[ \t]*(.*)/i.exec(text);
    if (heading?.[1].trim()) {
      previews.set(step.id, formatPromptPreview(heading[1]));
      continue;
    }
    const body = text.slice(heading?.[0].length ?? 0).trim();
    const sentences = body.split(/(?<=[.!?])\s+|\n\s*\n/);
    legacy.set(step.id, sentences);
    for (const sentence of new Set(sentences)) counts.set(sentence, (counts.get(sentence) ?? 0) + 1);
  }
  // Older skill prompts often start with the same project brief in every step.
  for (const [id, sentences] of legacy) {
    const summary = sentences.find(sentence => counts.get(sentence) === 1) ?? sentences[0];
    previews.set(id, formatPromptPreview(summary));
  }
  return previews;
}

export function tint(base, color, amount = 0.12) {
  if (!/^#[a-f\d]{6,8}$/i.test(base ?? "") || !/^#[a-f\d]{6,8}$/i.test(color ?? "")) return base;
  return "#" + [1, 3, 5].map(i => Math.round(parseInt(base.slice(i, i + 2), 16) * (1 - amount) + parseInt(color.slice(i, i + 2), 16) * amount).toString(16).padStart(2, "0")).join("");
}
export const icon = (name, size = 15) => svg(`mods/herdr-workflows/icons/${name}.svg`).size(size).flex_none();
export function colorFor(status) {
  const t = workflowTheme();
  return ["failed", "timeout", "timing_out", "needs_input", "result_missing"].includes(status) ? t.blocked
    : status === "complete" ? t.done : ["running", "launching", "submitting", "saving_context"].includes(status) ? t.working : t.muted;
}
export function statusIcon(status, size = 13) {
  const name = status === "complete" ? "check" : ["failed", "needs_input", "result_missing", "timeout"].includes(status) ? "alert"
    : ["running", "launching", "submitting", "saving_context", "timing_out", "cancelling"].includes(status) ? "spinner" : status === "cancelled" ? "stop" : "clock";
  return icon(name, size).text_color(colorFor(status)).when(name === "spinner", el => el.spin(1000));
}
export function badge(status, label = titles[status]) {
  const t = workflowTheme(), c = colorFor(status);
  return h_flex().h(22).px(7).gap(5).items_center().flex_none().rounded(6).bg(tint(t.surface, c, 0.11)).text_color(c).text_size(10.5)
    .child(statusIcon(status, 11)).child(label);
}
export function button(id, text, action, options = {}) {
  const t = workflowTheme(), { kind = "secondary", small = false, glyph, disabled = false, hint, stopMouseDown = true } = options;
  const primary = kind === "primary", ghost = kind === "ghost", danger = kind === "danger";
  const bg = primary ? t.solid : ghost || danger ? t.chrome : t.surface;
  const fg = primary ? t.solid_foreground : danger ? t.blocked : t.foreground;
  return Button.new(`wf-${id}`).min_w(0).h(small ? 28 : 34).px(text ? (small ? 8 : 11) : 7).gap(6).flex_none().flex().items_center().justify_center()
    .rounded(7).border_1().border_color(primary || ghost || danger ? bg : t.border)
    .bg(bg).text_color(fg).text_size(small ? 11.5 : 12).font_medium().cursor_pointer()
    .disabled(disabled).when(disabled, el => el.opacity(0.42))
    .hover(el => el.bg(primary ? tint(t.solid, t.solid_foreground, 0.13) : danger ? tint(t.chrome, t.blocked, 0.12) : t.hover))
    .focus(el => el.border_color(t.accent)).accessibility_label(hint || text || id)
    .when(Boolean(hint), el => el.tooltip(hint))
    .when(stopMouseDown, el => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation()))
    .on_click((_e, cx) => { if (!disabled) { action(cx); cx.notify(); } })
    .when(Boolean(glyph), el => el.child(icon(glyph, small ? 13 : 14)))
    .when(Boolean(text), el => el.child(div().min_w(0).truncate().child(text)));
}
export const label = text => div().text_size(11).font_medium().text_color(workflowTheme().muted).child(text);
export const hint = text => div().text_size(11).line_height(1.4).text_color(workflowTheme().muted).child(text);
export function section(title, description) {
  return v_flex().gap(3).child(div().font_semibold().text_size(12).child(title)).when(Boolean(description), el => el.child(hint(description)));
}
export function runStatus(r) {
  if (r.cancelError) return "failed";
  if (r.cancelled) return r.steps.some(s => s.status === "cancelling") ? "cancelling" : "cancelled";
  for (const status of ["timing_out", "needs_input", "result_missing", "failed", "timeout", "saving_context", "running", "submitting", "launching", "queued"]) if (r.steps.some(s => s.status === status)) return status;
  return r.steps.every(s => s.status === "complete") ? "complete" : "cancelled";
}
