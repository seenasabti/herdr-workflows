export const state = new Map();
export const files = new Map();
export let handler = async () => { throw new Error('Unexpected exec'); };
let terminalSnapshot = [], machineSnapshot = [{ name: null, layout: 'ready' }];
export function reset(h) { state.clear(); files.clear(); handler = h; terminalSnapshot = []; machineSnapshot = [{ name: null, layout: 'ready' }]; }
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
export const home = () => '/test';
export const appHome = () => '/app/herdr';
