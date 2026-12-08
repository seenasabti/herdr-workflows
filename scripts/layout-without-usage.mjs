// Prints the herdr-workflows layout without the over9k-usage block, for
// setups that don't install that separate mod:
//   node scripts/layout-without-usage.mjs > "$herdr_home/layouts/herdr-workflows.json"
import { readFileSync } from 'node:fs';

export function withoutUsage(node) {
  if (Array.isArray(node)) return node.filter(child => child?.content?.mod !== 'over9k-usage').map(withoutUsage);
  if (node && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, withoutUsage(value)]));
  return node;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const layout = JSON.parse(readFileSync(new URL('../layouts/herdr-workflows.json', import.meta.url), 'utf8'));
  process.stdout.write(JSON.stringify(withoutUsage(layout), null, 2) + '\n');
}
