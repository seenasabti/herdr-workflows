import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
const { STATUS, ACTIVE, UNFINISHED, statusIs } = await import('../mods/herdr-workflows/status.js');

const folder = new URL('../mods/herdr-workflows/', import.meta.url);
// Creation receipts have their own statuses; every other module deals in step statuses.
const sources = readdirSync(folder).filter(name => name.endsWith('.js') && name !== 'creation.js').map(name => [name, readFileSync(new URL(name, folder), 'utf8')]);

test('every step status the runner writes or compares has a row in the status table', () => {
  const written = new Set();
  for (const [, text] of sources) {
    for (const match of text.matchAll(/\bstatus: "([a-z_]+)"/g)) written.add(match[1]);
    for (const match of text.matchAll(/\b(?:s|step|queued|latest|current|parent|child)\??\.status [!=]== "([a-z_]+)"/g)) written.add(match[1]);
  }
  assert.ok(written.size > 8, 'the scan found the runner’s statuses');
  for (const status of written) assert.ok(STATUS[status], `${status} needs a row in status.js`);
});

test('the status table keeps scheduling rules consistent', () => {
  for (const [status, row] of Object.entries(STATUS)) {
    assert.ok(row.title && row.icon && row.tone, `${status} has a title, icon and tone`);
    if (row.slot || row.halts || row.working) assert.ok(row.active || ['failed', 'timeout'].includes(status), `${status} keeps its run unfinished`);
  }
  assert.ok(!statusIs('complete', 'active') && !statusIs('cancelled', 'active'));
  assert.deepEqual(UNFINISHED.filter(status => !ACTIVE.includes(status)), ['failed', 'timeout']);
  assert.ok(statusIs('result_missing', 'halts') && !statusIs('result_missing', 'slot'), 'a missing result holds new launches without using a slot');
});
