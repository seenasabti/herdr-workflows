import { shared, setShared, closeOverlay, run } from "herdr";

// The tab bar stays visible when the sidebar closes, so it can dock the map
// immediately even while the sidebar's own view is hidden or cached.
export function syncWorkflowPanel(panel, body, workspace) {
  if (panel && !panel.hidden && body?.active === "herdr-workflows") return;
  const host = shared("herdr-workflows.panel-host.v1"), maximized = shared("herdr-workflows.graph-maximized.v1");
  if (!host && !maximized) return;
  setShared("herdr-workflows.graph-maximized.v1", false);
  setShared("herdr-workflows.panel-host.v1", null);
  if (host?.overlay) closeOverlay(host.overlay);
  if (workspace?.active === "herdr-workflows-maximized") run("layout.select", { stack: workspace.id, child: "main" });
}
