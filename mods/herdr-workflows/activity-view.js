import { div } from "gpui-kit";
import { h_flex, v_flex, Button } from "gpui-base";
import { shared, spaces, run, readTextFile } from "herdr";
import { ordered, hasUnfinishedRun, canPauseRun } from "./graph.js";
import { statusIs } from "./status.js";
import { tuningSummary } from "./execution.js";
import { RUNS } from "./keys.js";
import { workflowTheme, titles, icon, tint, colorFor, statusIcon, badge, button, hint, section, runStatus, promptPreviews } from "./ui.js";
import { CONTEXT_OPTIONS, contextParents, formatHandoff } from "./context.js";
import { dependencyMode } from "./dependencies.js";

const ACTIVITY_TEXT_HEIGHT = 230;

function stepDetail(r, s, prerequisites) {
  if (s.status === "queued") {
    if (r.paused) return "Waiting for Resume";
    return prerequisites.length ? `Waiting for ${prerequisites.map(parent => parent.name).join(" + ")}` : "Queued to start";
  }
  if (s.status === "complete") {
    if (s.handoff?.summaryStatus === "unavailable") return "Task complete; result unavailable. Open the tab to inspect its output.";
    return [s.model || "Default model", tuningSummary(s)].filter(Boolean).join(" · ");
  }
  if (s.status === "running") return "Working in its own tab";
  if (s.status === "needs_input") return "Open the tab to answer. Dependent steps will wait.";
  return s.detail;
}
function badgeText(s) {
  if (s.status !== "timing_out") return titles[s.status];
  return s.timeoutError ? "Stop failed" : s.timeoutPhase === "checkpoint" ? "Saving progress" : "Stopping agent";
}

// Workflows methods for Activity: each run, its steps and their results.
export const activityView = {
  tabExists(s, r) { return Boolean(spaces().find(space => space.id === r.space)?.tabs.some(tab => tab.id === s.tab)); },
  open(s, r) {
    if (this.tabExists(s, r)) { run("space.select", { id: r.space }); run("tab.select", { id: s.tab }); }
    else this.error = "This step’s tab has been closed. Its last status is preserved in Activity.";
  },
  // A saved progress report or result: where it is kept, a copy button and its text.
  savedText({ kind, key, report, text, copyHint, location }) {
    const t = workflowTheme();
    return v_flex().min_w(0).flex_none().gap(6).p(9).rounded(8).border_1().border_color(t.border).bg(t.canvas)
      .child(h_flex().gap(6).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(10).text_color(t.muted).tooltip(report.path).child(location))
        .child(button(`copy-${kind}-${key}`, "", cx => cx.write_to_clipboard(text), { small: true, kind: "ghost", glyph: "copy", hint: copyHint })))
      .child(this.reportBody(`wf-${kind}-content-${key}`, text))
      .when(Boolean(report.errors?.length), el => el.child(hint(report.errors.join("\n"))));
  },
  reportBody(id, text) {
    // The viewport stays bounded while its separate text child measures at
    // full height. Native scrolling then sees all of the captured output.
    return v_flex().id(`${id}-wheel-boundary`).min_w(0).flex_none()
      // Let the native child scroll before containing the wheel event. A
      // handler on the scroller itself could intercept its own scrolling.
      .on_scroll_wheel((_event, cx) => cx.stop_propagation())
      .child(v_flex().id(id).h(ACTIVITY_TEXT_HEIGHT).min_h(0).min_w(0).flex_none().pr(18).overflow_y_scrollbar().mode("always")
        .child(div().w_full().min_w(0).flex_none().text_size(11).line_height(1.45).child(text)));
  },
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
  },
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
    return v_flex().min_w(0).flex_none().rounded(10).border_1().border_color(statusIs(status, "attention") ? tint(t.border, t.blocked, 0.4) : t.border).bg(t.surface)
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
          const attention = statusIs(s.status, "attention");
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
          const resultOpen = Boolean(this.expandedReports[reportKey + "/handoff"]);
          const toggle = key => () => { this.expandedReports[key] = !this.expandedReports[key]; };
          const resultMissing = s.status === "result_missing" || s.status === "complete" && s.handoff?.summaryStatus === "unavailable";
          const retryable = ["failed", "timeout"].includes(s.status) || s.status === "needs_input" && s.submittedTurn == null;
          const actions = [
            exists && button(`open-${r.id}-${s.id}`, s.status === "needs_input" ? "Answer in tab" : "Open tab", () => this.open(s, r),
              { small: true, glyph: "arrow-up-right", kind: s.status === "needs_input" ? "primary" : "secondary" }),
            !exists && s.tab && div().py(4).text_size(10.5).text_color(t.dim).child("Tab closed"),
            progress && button(`report-${r.id}-${s.id}`, this.expandedReports[reportKey] ? "Hide report" : "Report", toggle(reportKey),
              { small: true, glyph: "prompt", hint: "View the saved progress report and handoff notes" }),
            s.handoff && button(`handoff-${r.id}-${s.id}`, resultOpen ? "Hide result" : "Result", toggle(reportKey + "/handoff"),
              { small: true, glyph: "prompt", hint: "View this step’s captured output, handoff and observed file changes" }),
            !r.cancelled && resultMissing && button(`recapture-${r.id}-${s.id}`, "Recapture result", cx => this.runner.recapture(r.id, s.id, cx),
              { small: true, glyph: "refresh", kind: "primary", hint: "Recover the completed reply without rerunning the task" }),
            canRerun && !r.steps.some(step => step.upstream.includes(s.id)) && button(`rerun-${r.id}-${s.id}`, "Rerun step", cx => this.runner.retry(r.id, s.id, cx, true),
              { small: true, glyph: "refresh", disabled: this.runner.isBusy(r.id, s.id), hint: "Run this final step again with current parent results; preserve the previous result file" }),
            !r.cancelled && s.status === "timing_out" && s.timeoutError && button(`retry-stop-${r.id}-${s.id}`, "Retry stop", cx => this.runner.stopTimedOut(r.id, s.id, cx, true),
              { small: true, glyph: "stop", kind: "danger" }),
            !r.cancelled && retryable && button(`retry-${r.id}-${s.id}`, "Retry step", cx => this.runner.retry(r.id, s.id, cx), {
              small: true, glyph: "refresh", disabled: this.runner.isBusy(r.id, s.id),
              hint: s.checkpoint ? "Continue this task in a new session with its saved progress report" : "Retry this step in a fresh session"
            })
          ].filter(Boolean);
          const detail = stepDetail(r, s, prerequisites);
          return v_flex().flex_none().gap(7).pt(10).border_t_1().border_color(t.border)
            .child(h_flex().gap(7).items_center()
              .child(div().size(21).flex_none().flex().items_center().justify_center().rounded(6).bg(t.raised).text_color(t.muted).text_size(10)
                .child(String(i + 1)))
              .child(div().min_w(0).flex_1().text_size(12).font_medium().truncate().child(s.name))
              .child(badge(s.status, badgeText(s))))
            .child(div().min_w(0).whitespace_normal().text_size(11).line_height(1.4).text_color(t.muted).child(previews.get(s.id)))
            .when(Boolean(detail), el => el.child(div().text_size(11).line_height(1.4).text_color(attention ? colorFor(s.status) : t.muted).child(detail)))
            .when(s.status !== "complete" && Boolean(tuningSummary(s)), el => el.child(hint(tuningSummary(s))))
            .children(contextLines)
            .child(h_flex().gap(6).flex_wrap().children(actions))
            .when(Boolean(progress) && Boolean(this.expandedReports[reportKey]), el => el.child(this.savedText({
              kind: "report", key: `${r.id}-${s.id}`, report: progress, text: progress.text, copyHint: "Copy progress report",
              location: progress.fileSaved ? "Herdr data · " + progress.relative.replace(/^data\//, "") : "Saved in Activity · report file unavailable"
            })))
            .when(Boolean(s.handoff) && resultOpen, el => el.child(this.savedText({
              kind: "handoff", key: `${r.id}-${s.id}`, report: s.handoff, text: resultText, copyHint: "Copy step result",
              location: s.handoff.fileSaved ? "Herdr data · " + s.handoff.relative.replace(/^data\//, "") : "Result saved in Activity"
            })));
        }))));
  },
  runs(cx) {
    const t = workflowTheme(), active = spaces().find(s => s.active);
    const all = shared(RUNS) ?? [];
    const rank = r => ["needs_input", "result_missing"].includes(runStatus(r)) ? 0 : ["failed", "timeout"].includes(runStatus(r)) ? 1 : !["complete", "cancelled"].includes(runStatus(r)) ? 2 : 3;
    const runs = (this.thisSpace ? all.filter(r => r.space === active?.id) : [...all]).sort((a, b) => rank(a) - rank(b) || b.created - a.created);
    const inProgress = runs.filter(r => !["complete", "cancelled"].includes(runStatus(r))).length;
    return v_flex().min_w(0).flex_none().gap(12)
      .child(h_flex().items_center().gap(7)
        .child(div().flex_1().text_size(11).text_color(t.muted).child(inProgress ? `${inProgress} in progress` : "Recent runs"))
        .child(button("space-filter", this.thisSpace ? "This space" : "All spaces", () => { this.thisSpace = !this.thisSpace; },
          { small: true, kind: "ghost", glyph: "folder", hint: "Toggle between this space and all spaces" })))
      .when(!runs.length, el => el.child(v_flex().py(35).gap(12).items_center()
        .child(icon("activity", 30).text_color(t.muted))
        .child(section(this.thisSpace && all.length ? "No runs in this space" : "Your runs will appear here", "Run a workflow to follow each step’s progress."))
        .child(this.thisSpace && all.length
          ? button("empty-build", "Show all spaces", () => { this.thisSpace = false; }, { glyph: "chevron-right" })
          : button("empty-build", "Go to builder", () => { this.mode = "edit"; }, { glyph: "chevron-right" }))))
      .children(runs.map(r => this.runCard(r, all, cx)));
  },
};
