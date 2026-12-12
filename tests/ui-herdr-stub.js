export * from './herdr-stub.js';
let overrides = {};
export function setTheme(colors = {}) { overrides = colors; }
export const theme = () => ({ solid: '#cccccc', solid_foreground: '#111111', foreground: '#ffffff', muted: '#999999', border: '#444444', chrome: '#111111', surface: '#222222', popover: '#333333', selected: '#444444', hover: '#555555', ...overrides });
export const props = () => ({});
export const nextCommand = () => new Promise(() => {});
