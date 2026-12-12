export const state = new Map();
export const files = new Map();
export const uiActions = [];
let tabSnapshot = [], paneSnapshot = [];
export function setTabs(tabs, panes = []) { tabSnapshot = tabs; paneSnapshot = panes; }
export let handler = async () => { throw new Error('Unexpected exec'); };
const defaultLayout = () => ({ id: 'panel', hidden: false, children: [{ id: 'panel-body', active: 'herdr-workflows' }] });
let terminalSnapshot = [], machineSnapshot = [{ name: null, layout: 'ready' }], layoutSnapshot = defaultLayout(), fileReader = null, agentList = [], appHomeFolder = '/app/herdr';
// The latest prompt Core was asked to deliver to each terminal.
export const sent = new Map();
export const sentPrompt = terminal => sent.get(terminal);
export function reset(h, { coreChildWait = false } = {}) {
  state.clear(); files.clear(); uiActions.length = 0; sent.clear();
  setTabs([]);
  const latest = new Map();
  const checkingParent = new Set();
  const response = data => ({ code: 0, stdout: JSON.stringify(data), stderr: '' });
  handler = async (cmd, args, options) => {
    if (cmd === 'hc' && args[0] === 'send') sent.set(args.at(-2), args.at(-1));
    if (coreChildWait || cmd !== 'hc') return h(cmd, args, options);
    if (args[0] === 'wait' && args.includes('--children')) {
      checkingParent.add(args[1]);
      return response({ terminal: args[1], ended: true, reason: 'children', children: [] });
    }
    if (args[0] === 'wait' && checkingParent.delete(args[1]) && args.at(-1) === '1' && latest.has(args[1])) return response(latest.get(args[1]));
    const result = await h(cmd, args, options);
    if (result?.code === 0 && ['send', 'wait'].includes(args[0])) {
      const reply = JSON.parse(result.stdout);
      if (args[0] === 'wait') latest.set(args[1], reply);
      else if (reply?.wait) latest.set(args.at(-2), reply.wait);
    }
    return result;
  };
  terminalSnapshot = []; machineSnapshot = [{ name: null, layout: 'ready' }]; layoutSnapshot = defaultLayout(); fileReader = null; agentList = []; appHomeFolder = '/app/herdr'; }
export function setTerminals(value) { terminalSnapshot = value; }
export function setMachines(value) { machineSnapshot = value; }
export const exec = (...args) => handler(...args);
export const shared = key => structuredClone(state.get(key));
export const setShared = (key, value) => state.set(key, structuredClone(value));
export const checking = () => false;
export const spaces = () => [{ id: 'space', name: 'Test', folder: '/worktree', machine: null, active: true, tabs: structuredClone(tabSnapshot) }];
export const focused = () => ({ space: 'space', cwd: '/worktree' });
export const panes = () => structuredClone(paneSnapshot);
export const terminals = () => structuredClone(terminalSnapshot);
export const machines = () => structuredClone(machineSnapshot);
export const knownAgents = async () => structuredClone(agentList);
export const setKnownAgents = value => { agentList = value; };
export const readTextFile = async (path, options) => fileReader ? fileReader(path, options) : files.get(path) ?? null;
export const setFileReader = reader => { fileReader = reader; };
// Simulate a CLI honoring the runtime's output contract. Test bodies supply
// the actual findings; the fake terminal can independently omit all of them.
export function saveAgentResult(prompt, body, changedPaths, recipientNotes) {
  const tag = JSON.parse(/^Handoff tag: ("[^\n]+")$/m.exec(prompt)[1]);
  const framed = `HERDR_HANDOFF_BEGIN_${tag}\n${body}\nHERDR_HANDOFF_END_${tag}`;
  const result = /^Result file: ("[^\n]+")$/m.exec(prompt);
  if (result) {
    const lines = [framed];
    if (changedPaths !== undefined) lines.push(`HERDR_CHANGED_FILES_${tag} ${JSON.stringify(changedPaths)}`);
    if (recipientNotes !== undefined) lines.push(`HERDR_RECIPIENT_NOTES_${tag} ${JSON.stringify(recipientNotes)}`);
    files.set(JSON.parse(result[1]), lines.join("\n"));
  }
  return framed;
}
let fileWriter = null;
export const setFileWriter = writer => { fileWriter = writer; };
export const writeTextFile = async (path, text, expected) => {
  if (fileWriter) return fileWriter(path, text, expected);
  if ((files.get(path) ?? null) !== expected) throw new Error('File changed');
  files.set(path, text); return null;
};
export const home = () => '/test';
export const appHome = () => appHomeFolder;
export const setAppHome = value => { appHomeFolder = value; };
export const layout = () => structuredClone(layoutSnapshot);
export const setLayout = value => { layoutSnapshot = structuredClone(value); };
export const openOverlay = spec => { const id = 'overlay-' + (uiActions.length + 1); uiActions.push({ kind: 'open', id, spec: structuredClone(spec) }); return id; };
export const closeOverlay = id => uiActions.push({ kind: 'close', id });
export const run = (name, args) => uiActions.push({ kind: 'command', name, args: structuredClone(args) });
