import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));

test('package.json carries the primary mod’s version', () => {
  assert.equal(json('../package.json').version, json('../mods/herdr-workflows/mod.json').version);
});

test('the layout without over9k-usage keeps every Herdr Workflows block', async () => {
  const { withoutUsage } = await import('../scripts/layout-without-usage.mjs');
  const layout = json('../layouts/herdr-workflows.json');
  const mods = node => JSON.stringify(node).match(/"mod":"[^"]+"/g);
  const trimmed = withoutUsage(layout);
  assert.ok(mods(layout).includes('"mod":"over9k-usage"'));
  assert.deepEqual(mods(trimmed), mods(layout).filter(mod => mod !== '"mod":"over9k-usage"'));
  assert.equal(trimmed.id, layout.id);
});
