// Descriptor-only UI stub for testing the mod's bindings, not native hit-testing.
export class View {}
function element(kind, id) {
  const value = { kind, id, nodes: [], handlers: {}, values: {} };
  let proxy;
  proxy = new Proxy(value, { get(target, key) {
    if (key === 'id' && target.id === undefined) return id => { target.id = id; return proxy; };
    if (key in target) return target[key];
    if (key === 'child') return child => { target.nodes.push(child); return proxy; };
    if (key === 'children') return children => { target.nodes.push(...children); return proxy; };
    if (key === 'when') return (condition, branch) => condition ? branch(proxy) : proxy;
    if (key === 'hover' || key === 'focus') return () => proxy;
    if (key === 'trigger' || key === 'content') return node => { target[key + 'Node'] = node; target.nodes.push(node); return proxy; };
    if (key === 'on_mouse_down') return (button, handler) => { (target.handlers['down:' + button] ??= []).push(handler); return proxy; };
    if (key === 'on_click') return handler => { (target.handlers.click ??= []).push(handler); return proxy; };
    if (key === 'on_scroll_wheel') return handler => { (target.handlers.wheel ??= []).push(handler); return proxy; };
    return (...args) => { target.values[key] = args[0]; return proxy; };
  } });
  return proxy;
}
export const div = () => element('div');
export const svg = path => element('svg', path);
export const h_flex = () => element('h_flex');
export const v_flex = () => element('v_flex');
export const Button = { new: id => element('Button', id) };
export const Popover = { new: id => element('Popover', id) };
export const v_resizable = id => element('v_resizable', id);
export const resizable_panel = () => element('resizable_panel');
export const Input = {}, InputState = {}, Textarea = {}, TextareaState = {}, ScrollHandle = {}, PathBuilder = {};
export function pathTo(root, predicate) {
  if (root == null || typeof root !== 'object') return null;
  if (predicate(root)) return [root];
  for (const child of root.nodes) {
    const found = pathTo(child, predicate);
    if (found) return [root, ...found];
  }
  return null;
}
// Model Base Popover's documented mouse-down ownership and bubbling. Its
// deferred content remains below the trigger in the dispatch tree. If that
// ancestor closes on down, a row cannot receive its later click on release.
// See Herdr's vendor/gpui-kit/crates/base/src/popover.rs, RenderOnce.
export function pointerClick(menu, target) {
  const path = pathTo(menu, node => node === target);
  if (!path) throw new Error('Missing click target');
  const inContent = path.includes(menu.contentNode);
  let stopped = false;
  const cx = { notify() {}, stop_propagation() { stopped = true; } };
  for (const node of [...path].reverse()) {
    if (node.kind === 'Button' && node.values.disabled) { stopped = true; break; }
    for (const handler of node.handlers['down:left'] ?? []) handler({}, cx);
    if (stopped) break;
    if (node === menu) { menu.values.on_open_change(!menu.values.open, cx); break; }
  }
  // The caller redraws the controlled popover before release. A closed
  // content subtree has gone; its click callbacks must not be invoked.
  if (inContent && !menu.isOpen()) return;
  stopped = false;
  for (const node of [...path].reverse()) {
    if (node.kind === 'Button' && node.values.disabled) break;
    for (const handler of node.handlers.click ?? []) handler({}, cx);
    if (stopped) break;
  }
}

// Model wheel bubbling through retained native scroll containers. The inner
// area must process the delta before a script boundary stops ancestor scrolls.
// This checks mod wiring; it is not native hit-testing or gesture injection.
export function scrollWheel(root, target, delta, areas) {
  const path = pathTo(root, node => node === target);
  if (!path) throw new Error('Missing wheel target');
  let stopped = false;
  const cx = { stop_propagation() { stopped = true; }, notify() {} };
  for (const node of [...path].reverse()) {
    const area = areas.get(node.id);
    if (area && Object.hasOwn(node.values, 'overflow_y_scrollbar')) {
      area.offset = Math.max(area.minimum, Math.min(0, area.offset + delta.y));
    }
    for (const handler of node.handlers.wheel ?? []) handler({ delta, modifiers: {} }, cx);
    if (stopped) break;
  }
}
