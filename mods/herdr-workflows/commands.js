import { shared, setShared, readTextFile, appHome } from "herdr";
import { uid } from "./graph.js";
import { LIBRARY } from "./keys.js";
import { CONTEXT_OPTIONS } from "./context.js";
import { GraphHost, MAXIMIZED } from "./hosting.js";
import { normalizeWorkflowImport } from "./import.js";
import { consumeCreationRequest } from "./creation.js";
import { zoomGraph, fitGraph } from "./node-view.js";
import { LINK_MODES } from "./graph-panel.js";

// Commands arrive from the layout's buttons, the tabs mod and the skill helper.
const toggleMenu = name => view => { view.menu = view.menu === name ? null : name; view.library = false; };
const showMode = mode => view => { view.mode = mode; view.menu = null; view.library = false; };
const savedWorkflow = id => (shared(LIBRARY) ?? []).find(w => w.id === id);
async function importWorkflow(view, toLibrary) {
  const text = await readTextFile(`${appHome()}/herdr-workflows-import.json`);
  if (!text) throw new Error("Place a workflow JSON at ~/.config/herdr-app/herdr-workflows-import.json first.");
  const w = normalizeWorkflowImport(JSON.parse(text), uid());
  if (view.runner.deletion(w.id)) w.id = uid();
  if (toLibrary) setShared(LIBRARY, [w, ...(shared(LIBRARY) ?? []).filter(x => x.id !== w.id)]);
  else { view.load(w); view.save(); }
}

const COMMANDS = {
  focus: view => view.handle.focus(),
  "pop-out": view => view.popGraph(),
  "dock-back": view => view.dockGraph(),
  "close-graph": view => view.dockGraph(),
  "close-panel": view => view.host.closePanel(),
  "maximize-graph": view => view.maximizeGraph(),
  "restore-graph": view => {
    if (!shared(MAXIMIZED)) return;
    if (view.host.floating) view.graphState.publishCamera(view);
    new GraphHost(null).restore(view.width);
  },
  refresh: (view, cx) => view.refresh(cx),
  runs: showMode("runs"),
  editor: showMode("edit"),
  "graph-view": view => view.setPresentation("graph"),
  "list-view": view => view.setPresentation("list"),
  "graph-fit": view => fitGraph(view),
  "graph-zoom-in": view => zoomGraph(view, 1.25),
  "graph-zoom-out": view => zoomGraph(view, 0.8),
  "graph-links-overview": view => view.setGraphLinks("order"),
  ...Object.fromEntries(LINK_MODES.map(m => ["graph-links-" + m.id, view => view.setGraphLinks(m.id)])),
  library: view => { view.library = !view.library; view.menu = null; },
  agents: toggleMenu("agent"),
  models: toggleMenu("model"),
  speeds: toggleMenu("speed"),
  reasoning: toggleMenu("reasoning"),
  contexts: view => { toggleMenu("context")(view); view.detailsScroll.scroll_to_item(view.detailsEnd ?? 2); },
  connections: view => { view.connections = !view.connections; },
  advanced: view => { view.advanced = !view.advanced; },
  starter: view => view.starter(),
  "add-step": view => view.addStep(),
  "independent-step": view => view.addStep(true),
  "remove-step": view => view.removeStep(),
  "move-up": view => view.moveSelected(-1),
  "move-down": view => view.moveSelected(1),
  undo: view => view.undo(),
  run: (view, cx) => view.start(cx),
  save: view => view.save(),
  "delete-current": (view, cx) => view.deleteWorkflow(view.w.id, cx),
  new: view => view.newWorkflow(),
  import: view => importWorkflow(view, false),
  "import-saved": view => importWorkflow(view, true)
};

// Each takes the text after its prefix. A run step is addressed as "<run>/<step>".
const PREFIXED = {
  "context:": (view, mode) => {
    const s = view.w.steps.find(s => s.id === view.selected);
    if (!s?.upstream.length) throw new Error("Connect an upstream step before configuring context.");
    if (!CONTEXT_OPTIONS.some(o => o.id === mode)) throw new Error("Choose summary_files, files or off.");
    s.upstreamContext = mode; view.draft(); view.menu = null;
  },
  "select:": (view, id) => view.select(id),
  "expand-run:": (view, id) => { view.expanded[id] = !view.expanded[id]; },
  "report:": (view, key) => { view.expandedReports[key] = !view.expandedReports[key]; },
  "handoff:": (view, key) => {
    view.mode = "runs"; view.menu = null;
    view.expanded[key.split("/")[0]] = true; view.expandedReports[key + "/handoff"] = true;
  },
  "retry-stop:": (view, key, cx) => { const [id, sid] = key.split("/"); view.runner.stopTimedOut(id, sid, cx, true); },
  "recapture:": (view, key, cx) => { const [id, sid] = key.split("/"); view.runner.recapture(id, sid, cx); },
  "rerun:": (view, key, cx) => { const [id, sid] = key.split("/"); view.runner.retry(id, sid, cx, true); },
  "retry:": (view, key, cx) => { const [id, sid] = key.split("/"); view.runner.retry(id, sid, cx); },
  "run-saved:": (view, id, cx) => {
    const w = savedWorkflow(id);
    if (!w) throw new Error("Saved workflow not found.");
    if (view.findingAgents()) throw new Error("Wait for agent discovery to finish.");
    view.runner.start(w, view.agents); view.runner.tick(cx); view.error = null;
  },
  "create:": async (view, request) => {
    const [id, delivery, extra] = request.split(":");
    if (extra !== undefined) throw new Error("Invalid workflow creation command.");
    const receipt = await consumeCreationRequest(id, delivery);
    if (receipt.status === "error") throw new Error(receipt.error.message);
    view.library = true; view.menu = null; view.error = null;
  },
  "delete-saved:": (view, id, cx) => view.deleteWorkflow(id, cx),
  "delete:": (view, id, cx) => view.deleteWorkflow(id, cx),
  "delete-activity:": (view, runId, cx) => { const r = view.runner.get(runId); if (r) view.deleteWorkflow(r.workflow, cx); },
  "open:": (view, id) => { const w = savedWorkflow(id); if (w) view.load(w); },
  "pause:": (view, id, cx) => view.runner.setPaused(id, true, cx),
  "resume:": (view, id, cx) => view.runner.setPaused(id, false, cx),
  "cancel:": (view, id, cx) => view.runner.cancel(id, cx)
};

const GRAPH_COMMANDS = new Set(["graph-view", "list-view", "graph-fit", "graph-zoom-in", "graph-zoom-out", "graph-links-overview",
  ...LINK_MODES.map(m => "graph-links-" + m.id), "maximize-graph", "restore-graph", "add-step", "independent-step", "move-up", "move-down", "undo"]);
const FLOATING_COMMANDS = new Set(["pop-out", "dock-back", "close-graph", "focus"]);

// Runs one command. Returns false when this view ignores it: a floating graph
// takes only graph commands, and a panel whose graph is detached leaves them
// to that graph.
export async function runCommand(view, command, cx) {
  const graphCommand = GRAPH_COMMANDS.has(command) || command.startsWith("select:");
  if (view.host.floating && !graphCommand && !FLOATING_COMMANDS.has(command)) return false;
  if (view.host.detached() && graphCommand && !["maximize-graph", "restore-graph"].includes(command)) return false;
  if (Object.hasOwn(COMMANDS, command)) { await COMMANDS[command](view, cx); return true; }
  const prefix = Object.keys(PREFIXED).find(prefix => command.startsWith(prefix));
  if (prefix) await PREFIXED[prefix](view, command.slice(prefix.length), cx);
  return true;
}
