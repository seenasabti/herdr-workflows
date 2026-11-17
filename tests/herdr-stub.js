export const state = new Map();
export const files = new Map();
export const uiActions = [];
export let handler = async () => { throw new Error('Unexpected exec'); };
const defaultLayout = () => ({ id: 'panel', hidden: false, children: [{ id: 'panel-body', active: 'herdr-workflows' }] });
let terminalSnapshot = [], machineSnapshot = [{ name: null, layout: 'ready' }], layoutSnapshot = defaultLayout();
export function reset(h) { state.clear(); files.clear(); uiActions.length = 0; handler = h; terminalSnapshot = []; machineSnapshot = [{ name: null, layout: 'ready' }]; layoutSnapshot = defaultLayout(); }
export function setTerminals(value) { terminalSnapshot = value; }
export function setMachines(value) { machineSnapshot = value; }
export const exec = (...args) => handler(...args);
export const shared = key => structuredClone(state.get(key));
export const setShared = (key, value) => state.set(key, structuredClone(value));
export const checking = () => false;
export const spaces = () => [{ id: 'space', name: 'Test', folder: '/worktree', machine: null, active: true, tabs: [] }];
export const focused = () => ({ space: 'space', cwd: '/worktree' });
export const panes = () => [];
export const terminals = () => structuredClone(terminalSnapshot);
export const machines = () => structuredClone(machineSnapshot);
export const knownAgents = async () => [];
export const readTextFile = async path => files.get(path) ?? null;
let fileWriter = null;
export const setFileWriter = writer => { fileWriter = writer; };
export const writeTextFile = async (path, text, expected) => {
  if (fileWriter) return fileWriter(path, text, expected);
  if ((files.get(path) ?? null) !== expected) throw new Error('File changed');
  files.set(path, text); return null;
};
export const home = () => '/test';
export const appHome = () => '/app/herdr';
export const layout = () => structuredClone(layoutSnapshot);
export const setLayout = value => { layoutSnapshot = structuredClone(value); };
export const openOverlay = spec => { const id = 'overlay-' + (uiActions.length + 1); uiActions.push({ kind: 'open', id, spec: structuredClone(spec) }); return id; };
export const closeOverlay = id => uiActions.push({ kind: 'close', id });
export const run = (name, args) => uiActions.push({ kind: 'command', name, args: structuredClone(args) });
