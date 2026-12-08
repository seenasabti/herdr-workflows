// The three companion mods are installed as separate folders, so each keeps
// its own copy of colors.js. Edit the agents mod's copy, then run
// `npm run sync:colors`. With --check, report copies that differ instead.
import { readFileSync, writeFileSync } from 'node:fs';

const source = new URL('../mods/herdr-workflows-agents/colors.js', import.meta.url);
const copies = ['herdr-workflows-tabs', 'herdr-workflows-pane'].map(mod => new URL(`../mods/${mod}/colors.js`, import.meta.url));
const check = process.argv.includes('--check');
const text = readFileSync(source, 'utf8');
const stale = copies.filter(copy => readFileSync(copy, 'utf8') !== text);
if (check) {
  for (const copy of stale) console.error(`${copy.pathname} differs from ${source.pathname}. Run npm run sync:colors.`);
  process.exit(stale.length ? 1 : 0);
}
for (const copy of stale) { writeFileSync(copy, text); console.log(`Updated ${copy.pathname}`); }
