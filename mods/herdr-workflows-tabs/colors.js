// Mirrored in each mod because Herdr confines imports to the mod folder.
import { shared, setShared } from "herdr";

const SLOT_KEY = "herdr-workflows.agent-color-slots.v1";
const LEGACY_KEY = "herdr-workflows.agent-colors.catppuccin.v1";
// Start with six distinct ANSI hues, then blend each toward its neighbor.
const HUES = [[4, 5], [3, 2], [5, 1], [2, 6], [1, 3], [6, 4]];
const SHADES = 64, SLOT_COUNT = HUES.length * SHADES;
const validColor = color => typeof color === "string" && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color);
const validSlot = slot => Number.isInteger(slot) && slot >= 0 && slot < SLOT_COUNT;

// Keep addresses that shared a color together. Leave the old map intact
// for older copies of the mods, and never use its RGB values for rendering.
function legacySlots() {
  const slots = {}, colors = new Map();
  for (const [address, color] of Object.entries(shared(LEGACY_KEY) ?? {})) {
    if (!validColor(color)) continue;
    const key = color.toLowerCase();
    if (!colors.has(key)) colors.set(key, colors.size % SLOT_COUNT);
    slots[address] = colors.get(key);
  }
  return slots;
}

function slotFor(address) {
  const saved = shared(SLOT_KEY);
  const slots = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : legacySlots();
  if (validSlot(slots[address])) {
    if (slots !== saved) setShared(SLOT_KEY, slots);
    return slots[address];
  }
  const used = new Set(Object.values(slots));
  let slot = 0;
  while (slot < SLOT_COUNT && used.has(slot)) slot++;
  if (slot === SLOT_COUNT) {
    let hash = 2166136261;
    for (const char of address) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    slot = (hash >>> 0) % SLOT_COUNT;
  }
  setShared(SLOT_KEY, { ...slots, [address]: slot });
  return slot;
}

const rgb = color => validColor(color) ? [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16)) : null;
const hex = color => "#" + color.map(v => v.toString(16).padStart(2, "0")).join("");
const mix = (a, b, amount) => a.map((v, i) => Math.round(v + (b[i] - v) * amount));

function agentColor(slot, t) {
  const [from, to] = HUES[slot % HUES.length];
  const tone = i => rgb(t["ansi" + i]) ?? rgb(t["ansi" + (i + 8)]);
  const base = tone(from) ?? rgb(t.accent) ?? rgb(t.foreground);
  // A stride coprime to 64 visits every shade before repeating.
  const shade = (Math.floor(slot / HUES.length) * 37) % SHADES;
  return mix(base, tone(to) ?? base, shade / SHADES);
}

function luminance(color) {
  const [r, g, b] = color.map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

// Move low-contrast labels and focus borders toward the theme's text color.
function readable(color, foreground, surfaces, minimum) {
  for (const amount of [0, 0.25, 0.5, 0.75]) {
    const candidate = mix(color, foreground, amount), ink = luminance(candidate);
    if (surfaces.every(bg => contrast(ink, bg) >= minimum)) return candidate;
  }
  return foreground;
}

export function agentPastel(program, address, t, active = false) {
  if (!program?.agent || !address) return null;
  const chrome = rgb(t.chrome), foreground = rgb(t.foreground);
  if (!chrome || !foreground) return null;
  const color = agentColor(slotFor(address), t), ink = luminance(foreground);
  // Use the strongest tint that keeps text readable in both states.
  for (const strength of [0.30, 0.20, 0.10, 0]) {
    const background = mix(chrome, color, strength * (active ? 0.75 : 0.45));
    const hover = mix(chrome, color, strength);
    const surfaces = [background, hover].map(luminance);
    if (strength && surfaces.some(bg => contrast(ink, bg) < 4.5)) continue;
    const muted = readable(rgb(t.muted) ?? foreground, foreground, surfaces, 4.5);
    const border = active ? readable(color, foreground, surfaces, 3) : background;
    return { background: hex(background), hover: hex(hover), border: hex(border), foreground: t.foreground, muted: hex(muted) };
  }
}
