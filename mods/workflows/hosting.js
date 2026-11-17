import { shared, setShared, openOverlay, closeOverlay, run } from "herdr";
import { copy, uid } from "./graph.js";
import { DRAFT } from "./runner.js";

export const HOST = "workflows.panel-host.v1", EDITOR = "workflows.graph-editor.v1", CAMERA = "workflows.graph-camera.v1";

export class GraphHost {
  constructor(props) {
    props ??= {};
    this.overlay = props.overlay;
    this.floating = Boolean(props.workflowGraph && this.overlay);
    if (this.floating) {
      this.token = uid();
      setShared(HOST, { overlay: this.overlay, token: this.token, lease: Date.now() });
    }
  }
  detached() { return !this.floating && Boolean(shared(HOST)?.overlay); }
  heartbeat() {
    const host = shared(HOST);
    if (this.floating && host?.token === this.token) setShared(HOST, { ...host, lease: Date.now() });
    else if (!this.floating && host && Date.now() - (host.lease ?? 0) > 10000) setShared(HOST, null);
  }
  popOut(width) {
    if (this.floating || shared(HOST)?.overlay) return;
    const overlay = openOverlay({ mod: "workflows", kind: "window", key: "workflows-graph", frame: "none",
      width: Math.max(520, Math.min(800, width)), height: 0.64, props: { workflowGraph: true } });
    setShared(HOST, { overlay, lease: Date.now() });
  }
  release() {
    if (this.floating && shared(HOST)?.token === this.token) setShared(HOST, null);
  }
  dockBack() {
    const host = shared(HOST);
    if (this.floating && host?.token !== this.token) return;
    setShared(HOST, null);
    if (host?.overlay) closeOverlay(host.overlay);
    run("layout.select", { stack: "panel-body", child: "workflows" });
    run("layout.show", { id: "panel" });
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
