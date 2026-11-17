// Tabs can close or move while the pointer is down. Resolve both ends by ID
// against the latest active space instead of retaining a rendered array index.
export function tabRelease(pressed, target, space) {
  if (!pressed || !target || !space || pressed.space !== space.id || target.space !== space.id) return null;
  const tabs = space.tabs ?? [];
  if (!tabs.some(tab => tab.id === pressed.tab)) return null;
  const index = tabs.findIndex(tab => tab.id === target.tab);
  if (index < 0) return null;
  return pressed.tab === target.tab
    ? { command: "tab.select", args: { id: target.tab } }
    : { command: "tab.move", args: { id: pressed.tab, index: index + 1 } };
}
