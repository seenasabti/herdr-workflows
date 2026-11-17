// Matching palette for individual agents, tabs, and pane headers.
// Mirrored in each mod because Herdr confines imports to the mod folder.
import { shared, setShared } from "herdr";

const COLOR_KEY = "herdr-workflows.agent-colors.catppuccin.v1";
// Exact accents from ~/.oh-my-zsh/custom/themes/catppuccin.zsh-theme:
// lavender (time), peach (directory), green (AWS), blue (Docker),
// yellow (Git), and pink (username).
const PALETTE = [
  "#b4befe", "#fab387", "#a6e3a1", "#89b4fa", "#f9e2af", "#f38ba8",
];

// Additional agents get new hues before reusing a color.
function extraPastel(index) {
  const hue = ((index * 137.507764 + 17) % 360) / 60;
  const chroma = 0.24, x = chroma * (1 - Math.abs(hue % 2 - 1));
  const channels = hue < 1 ? [chroma, x, 0] : hue < 2 ? [x, chroma, 0]
    : hue < 3 ? [0, chroma, x] : hue < 4 ? [0, x, chroma]
    : hue < 5 ? [x, 0, chroma] : [chroma, 0, x];
  return "#" + channels.map(v => Math.round((v + 0.67) * 255).toString(16).padStart(2, "0")).join("");
}

// Rounded RGB values make the hue sequence finite. Bound the search up front:
// an accumulated history must never leave rendering searching forever.
const COLORS = [...new Set([...PALETTE, ...Array.from({ length: 1024 }, (_, i) => extraPastel(i))])];
function reusedColor(address) {
  let hash = 2166136261;
  for (const char of address) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return COLORS[(hash >>> 0) % COLORS.length];
}

// Persist by full terminal address: sorting, focusing, renaming, and reloads
// keep an agent's color. All mods consult the same map, including sub-agents.
function colorFor(address) {
  const current = shared(COLOR_KEY), stored = current ?? shared("pastel.agent-colors.catppuccin.v1");
  if (current == null && stored && typeof stored === "object" && !Array.isArray(stored)) setShared(COLOR_KEY, stored);
  const colors = stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  if (rgb(colors[address])) return colors[address];
  const used = new Set(Object.values(colors).filter(color => typeof color === "string").map(color => color.toLowerCase()));
  const color = COLORS.find(candidate => !used.has(candidate)) ?? reusedColor(address);
  setShared(COLOR_KEY, { ...colors, [address]: color });
  return color;
}

const rgb = color => /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color ?? "")
  ? [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16)) : null;
const mix = (a, b, amount) => {
  const start = rgb(a) ?? [24, 26, 29], end = rgb(b) ?? [185, 200, 255];
  return "#" + start.map((v, i) => Math.round(v + (end[i] - v) * amount).toString(16).padStart(2, "0")).join("");
};

export function agentPastel(program, address, t, active = false) {
  if (!program?.agent || !address) return null;
  const pastel = colorFor(address);
  const background = rgb(t.chrome) ?? [24, 26, 29];
  const light = background.reduce((sum, v) => sum + v, 0) > 3 * 128;
  const amount = light ? (active ? 0.72 : 0.46) : (active ? 0.30 : 0.18);
  return {
    background: mix(t.chrome, pastel, amount),
    hover: mix(t.chrome, pastel, light ? 0.82 : 0.38),
    border: mix(t.chrome, pastel, active ? (light ? 0.94 : 0.80) : amount),
    foreground: t.foreground,
    muted: mix(t.muted, light ? t.foreground : pastel, 0.20),
  };
}
