import { div } from "gpui-kit";
import { h_flex, v_flex, Button, Popover } from "gpui-base";
import { shared } from "herdr";
import { LIBRARY } from "./keys.js";
import { workflowTheme, icon, button, hint } from "./ui.js";

const LIBRARY_ROW_HEIGHT = 48, LIBRARY_ROW_GAP = 3, LIBRARY_LIST_HEIGHT = 240;

// Workflows methods for the Library menu of saved workflows.
export const libraryView = {
  libraryMenu(cx) {
    const t = workflowTheme(), saved = shared(LIBRARY) ?? [], job = this.runner.deletion(this.lastDeleted) ?? this.runner.deletion(this.w.id);
    const deleting = w => this.runner.deletion(w.id);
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
              .disabled(Boolean(deleting(w))).accessibility_label(`Open ${w.name}`)
                .on_click((_e, cx) => { this.keepDraft(); this.load(w); this.library = false; this.mode = "edit"; cx.notify(); })
              .child(icon("step", 16).text_color(t.muted)).child(v_flex().flex_1().min_w(0).gap(2)
                .child(div().truncate().text_size(12).font_medium().child(w.name || "Untitled workflow"))
                .child(div().text_size(10.5).text_color(deleting(w)?.state === "failed" ? t.blocked : t.muted)
                  .child(deleting(w) ? deleting(w).state === "failed" ? "Cleanup needs attention" : "Removing agents…"
                    : `${w.steps.length} ${w.steps.length === 1 ? "step" : "steps"}`)))
              .when(w.id === this.w.id, el => el.child(icon("check", 13).text_color(t.accent))))
            .child(button(`delete-${w.id}`, "", cx => this.deleteWorkflow(w.id, cx), {
              glyph: "trash", kind: "danger", small: true, disabled: Boolean(deleting(w) && deleting(w).state !== "failed"),
              hint: `Delete ${w.name}, its runs and all its agents`
            })))))
        .when(this.library && this.deletionVisible(job, cx), el => el.child(this.deletionNotice(job)))
        .child(h_flex().pt(7).gap(6).border_t_1().border_color(t.border)
          .child(button("library-new", "New workflow", () => this.newWorkflow(), { glyph: "plus" }).flex_1())
          .child(button("duplicate", "Duplicate", () => this.duplicate(), { glyph: "copy", disabled: !this.w.steps.length }).flex_1())));
  },
};
