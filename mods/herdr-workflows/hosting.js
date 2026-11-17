import { shared, setShared, openOverlay, closeOverlay, run, layout } from "herdr";
import { copy, uid } from "./graph.js";
import { DRAFT } from "./runner.js";

export const HOST = "herdr-workflows.panel-host.v1", EDITOR = "herdr-workflows.graph-editor.v1", CAMERA = "herdr-workflows.graph-camera.v1";
export const MAXIMIZED = "herdr-workflows.graph-maximized.v1";
const WORKSPACE = "herdr-workflows-workspace", GRAPH = "herdr-workflows-maximized";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) { const found = find(child, id); if (found) return found; }
  return null;
}

export class GraphHost {
  constructor(props) {
    props ??= {};
    this.overlay = props.overlay;
    this.maximized = Boolean(props.maximized);
    this.floating = Boolean(props.workflowGraph && (this.overlay || this.maximized));
    this.token = uid();
    if (this.floating && (!this.maximized || this.workspaceActive() && shared(MAXIMIZED))) this.claim();
  }
  claim() { setShared(HOST, { mode: this.maximized ? "workspace" : "floating", overlay: this.overlay, token: this.token, lease: Date.now() }); }
  canMaximize() { return Boolean(find(layout(), WORKSPACE)); }
  workspaceActive() { return find(layout(), WORKSPACE)?.active === GRAPH; }
  detached() { const host = shared(HOST); return !this.floating && Boolean(host?.overlay || host?.mode === "workspace"); }
  heartbeat() {
    if (this.maximized && (!this.workspaceActive() || !shared(MAXIMIZED))) return;
    const host = shared(HOST);
    if (this.floating && host?.token === this.token) setShared(HOST, { ...host, lease: Date.now() });
    else if (!this.floating && host && Date.now() - (host.lease ?? 0) > 10000) setShared(HOST, null);
  }
  popOut(width) {
    if (this.floating || this.detached()) return;
    if (this.canMaximize()) this.maximize();
    else this.restore(width);
  }
  maximize() {
    if (!this.canMaximize()) return;
    const host = shared(HOST);
    if (this.floating && host?.token !== this.token || host?.mode === "workspace") return;
    setShared(MAXIMIZED, true);
    setShared(HOST, { mode: "workspace", lease: Date.now() });
    run("layout.select", { stack: WORKSPACE, child: GRAPH });
    if (host?.overlay) closeOverlay(host.overlay);
  }
  restore(width) {
    const host = shared(HOST);
    if (this.floating && host?.token !== this.token) return;
    setShared(MAXIMIZED, false);
    if (this.canMaximize()) run("layout.select", { stack: WORKSPACE, child: "main" });
    const overlay = openOverlay({ mod: "herdr-workflows", kind: "window", key: "herdr-workflows-graph", frame: "none",
      width: Math.max(520, Math.min(800, width)), height: 0.64, props: { workflowGraph: true } });
    setShared(HOST, { mode: "floating", overlay, lease: Date.now() });
    if (host?.overlay) closeOverlay(host.overlay);
  }
  release() {
    if (this.floating && shared(HOST)?.token === this.token) setShared(HOST, null);
  }
  dockBack(showPanel = true) {
    const host = shared(HOST);
    if (this.floating && host?.token !== this.token) return;
    setShared(MAXIMIZED, false);
    if (this.canMaximize()) run("layout.select", { stack: WORKSPACE, child: "main" });
    setShared(HOST, null);
    if (host?.overlay) closeOverlay(host.overlay);
    if (showPanel) {
      run("layout.select", { stack: "panel-body", child: "herdr-workflows" });
      run("layout.show", { id: "panel" });
    }
  }
  closePanel() { this.dockBack(false); run("layout.hide", { id: "panel" }); }
  reconcilePanel() {
    if (this.maximized) {
      if (!this.workspaceActive() || !shared(MAXIMIZED)) return true;
      if (shared(HOST)?.token !== this.token) this.claim();
    }
    if (!this.floating || shared(HOST)?.token !== this.token) return false;
    const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
    if (panel && !panel.hidden && body?.active === "herdr-workflows") return false;
    this.dockBack(false);
    return true;
  }
}

// The draft stays canonical; only selection, Undo and viewport state need
// separate synchronization between the graph and the sidebar settings.
export class GraphState {
  publish(view) {
    this.editorRevision = uid();
    setShared(EDITOR, { revision: this.editorRevision, workflow: view.w.id, selected: view.selected ?? null,
      removed: copy(view.removed ?? null), reorderUndo: copy(view.reorderUndo ?? null) });
  }
  publishCamera(view) {
    const state = { workflow: view.w.id, camera: copy(view.camera ?? null) }, old = shared(CAMERA);
    if (old?.workflow === state.workflow && JSON.stringify(old.camera) === JSON.stringify(state.camera)) return;
    this.cameraRevision = uid(); setShared(CAMERA, { ...state, revision: this.cameraRevision });
  }
  sync(view) {
    let changed = false;
    const draft = shared(DRAFT), editor = shared(EDITOR), camera = shared(CAMERA);
    if (draft && JSON.stringify(draft) !== JSON.stringify(view.w)) {
      if (draft.id !== view.w.id) { view.camera = null; view.removed = null; view.reorderUndo = null; }
      view.w = copy(draft); changed = true;
    }
    if (editor?.workflow === view.w.id && editor.revision !== this.editorRevision) {
      this.editorRevision = editor.revision;
      if (view.w.steps.some(s => s.id === editor.selected) && view.selected !== editor.selected) {
        view.selected = editor.selected; view.revealNode = editor.selected; changed = true;
      }
      view.removed = copy(editor.removed); view.reorderUndo = copy(editor.reorderUndo);
    }
    if (!view.w.steps.some(s => s.id === view.selected) && view.selected !== view.w.steps[0]?.id) {
      view.selected = view.w.steps[0]?.id; changed = true;
    }
    if (camera?.workflow === view.w.id && camera.revision !== this.cameraRevision) {
      this.cameraRevision = camera.revision; view.camera = copy(camera.camera);
    }
    return changed;
  }
}
