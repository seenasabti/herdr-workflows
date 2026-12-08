import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeWorkflowImport } from '../mods/herdr-workflows/import.js';
import { step as newStep, validate } from '../mods/herdr-workflows/graph.js';

const step = (id, upstream = []) => ({ id, name: id, prompt: `Task ${id}`, agent: 'codex', upstream });
const workflow = () => ({ id: 'workflow-1', name: 'Imported workflow', steps: [step('a'), step('b', ['a'])] });

test('imports independent copies of requests and rejects invalid values or non-parent keys', () => {
  const input = workflow(), child = input.steps[1];
  for (const value of [null, 'Return failing test names.']) {
    child.upstreamRequests = { a: value };
    const imported = normalizeWorkflowImport(input);
    assert.deepEqual(imported.steps[1].upstreamRequests, { a: value });
    imported.steps[1].upstreamRequests.a = 'Edited';
    assert.equal(child.upstreamRequests.a, value);
  }
  for (const requests of [null, [], { a: '  ' }, { a: false }, { a: 'a'.repeat(501) }, { b: null }]) {
    child.upstreamRequests = requests;
    assert.throws(() => normalizeWorkflowImport(input), /request|prerequisite/i);
    assert.ok(validate({ ...input, steps: input.steps.map(s => ({ ...s, timeout: 30 })) }).some(e => /request|prerequisite/i.test(e)));
  }
});

test('imports legacy definitions with safe defaults and does not mutate the supplied object', () => {
  const input = workflow(), before = structuredClone(input);
  const imported = normalizeWorkflowImport(input, 'new-id');
  assert.deepEqual(input, before);
  assert.equal(imported.id, input.id);
  assert.deepEqual(imported.steps[0], { ...step('a'), model: '', speed: '', reasoningEffort: '', upstreamContext: 'summary_files', timeout: 30 });
  assert.equal(newStep().timeout, imported.steps[0].timeout);
  assert.deepEqual(validate(imported), []);
  imported.steps[1].upstream.push('new');
  assert.deepEqual(input.steps[1].upstream, ['a']);
  delete input.id;
  assert.equal(normalizeWorkflowImport(input, 'generated-id').id, 'generated-id');
});

test('editable incomplete drafts remain safe to render and validate', () => {
  const input = { name: '', steps: [{ id: 'a', name: '', prompt: '', upstream: [] }] };
  const imported = normalizeWorkflowImport(input, 'new-id');
  assert.equal(imported.steps[0].agent, '');
  assert.ok(validate(imported).length > 0);
  assert.deepEqual(normalizeWorkflowImport({ name: '', steps: [] }, 'new-id'), { id: 'new-id', name: '', steps: [] });
  assert.equal(normalizeWorkflowImport({ name: '', brief: 'Shared facts', steps: [] }, 'new-id').brief, 'Shared facts');
  assert.equal(Object.hasOwn(normalizeWorkflowImport({ name: '', brief: '', steps: [] }, 'new-id'), 'brief'), false);
  assert.throws(() => normalizeWorkflowImport({ name: '', brief: 7, steps: [] }, 'new-id'), /brief must be text/);
  assert.ok(validate({ ...imported, brief: 'a'.repeat(4001) }).some(e => /brief within 4,000/.test(e)));
});

test('keeps definition settings while excluding runtime fields and unknown data', () => {
  const input = workflow();
  Object.assign(input, { cancelled: true, owner: 'untrusted', artifactStore: { folder: '/untrusted' } });
  Object.assign(input.steps[0], { model: 'custom-model', modelMode: 'custom', speed: 'priority', reasoningEffort: 'high', upstreamContext: 'files', timeout: 1.5, status: 'complete', argv: ['danger'], terminal: 't1', checkpoint: {} });
  const imported = normalizeWorkflowImport(input, 'new-id');
  assert.equal(imported.steps[0].modelMode, 'custom');
  assert.equal(imported.steps[0].model, 'custom-model');
  assert.equal(imported.steps[0].timeout, 1.5);
  assert.equal(imported.steps[0].speed, 'priority');
  assert.equal(imported.steps[0].reasoningEffort, 'high');
  assert.equal(imported.steps[0].upstreamContext, 'files');
  for (const key of ['cancelled', 'owner', 'artifactStore']) assert.equal(Object.hasOwn(imported, key), false);
  for (const key of ['status', 'argv', 'terminal', 'checkpoint']) assert.equal(Object.hasOwn(imported.steps[0], key), false);
});

test('rejects malformed workflow roots and unsafe IDs before returning a definition', () => {
  for (const input of [null, true, 1, 'workflow', [], {}, { name: 5, steps: [] }, { name: 'Workflow', steps: null }]) {
    assert.throws(() => normalizeWorkflowImport(input, 'new-id'), /Invalid workflow JSON/);
  }
  for (const id of [null, '', 5, [], {}, 'a/b', '../id', 'a:b', 'a\nb', '__proto__', 'constructor', 'prototype']) {
    const input = { ...workflow(), id };
    assert.throws(() => normalizeWorkflowImport(input, 'new-id'), /workflow ID/);
    input.id = 'safe-id'; input.steps[0].id = id;
    assert.throws(() => normalizeWorkflowImport(input, 'new-id'), /invalid ID/);
  }
});

test('rejects invalid step text and optional settings without changing the input', () => {
  for (const value of [null, false, [], 7, 'step']) {
    assert.throws(() => normalizeWorkflowImport({ name: 'Workflow', steps: [value] }, 'new-id'), /must be an object/);
  }
  for (const key of ['name', 'prompt', 'agent', 'model', 'speed', 'reasoningEffort']) for (const value of [null, 3, {}, []]) {
    const input = workflow(); input.steps[0][key] = value;
    const before = structuredClone(input);
    assert.throws(() => normalizeWorkflowImport(input, 'new-id'), /must be text/);
    assert.deepEqual(input, before);
  }
  for (const key of ['name', 'prompt']) {
    const input = workflow(); delete input.steps[0][key];
    assert.throws(() => normalizeWorkflowImport(input, 'new-id'), /must be text/);
  }
  for (const [key, value] of [['modelMode', 'unknown'], ['modelMode', null], ['upstreamContext', 'unknown'], ['upstreamContext', null]]) {
    const input = workflow(); input.steps[0][key] = value;
    assert.throws(() => normalizeWorkflowImport(input, 'new-id'), /invalid/);
  }
});

test('does not replace invalid supplied timeouts with a default', () => {
  for (const timeout of [0, -1, 360.01, 361, null, '', false, '30', NaN, Infinity]) {
    const input = workflow(); input.steps[0].timeout = timeout;
    assert.throws(() => normalizeWorkflowImport(input, 'new-id'), /timeout must be 1–360/);
  }
  for (const timeout of [1, 180, 181, 360]) {
    const input = workflow(); input.steps[0].timeout = timeout;
    const imported = normalizeWorkflowImport(input, 'new-id');
    assert.equal(imported.steps[0].timeout, timeout);
    assert.deepEqual(validate(imported), []);
  }
});

test('rejects malformed connections, duplicate IDs, dangling edges and cycles', () => {
  for (const upstream of [null, 'a', [null], [1], [{}], ['a/a'], ['a', 'a']]) {
    const input = workflow(); input.steps[1].upstream = upstream;
    assert.throws(() => normalizeWorkflowImport(input, 'new-id'), /connections|connection/);
  }
  const duplicate = workflow(); duplicate.steps[1].id = 'a';
  assert.throws(() => normalizeWorkflowImport(duplicate, 'new-id'), /IDs must be unique/);
  const missing = workflow(); missing.steps[1].upstream = ['missing'];
  assert.throws(() => normalizeWorkflowImport(missing, 'new-id'), /missing step/);
  const self = workflow(); self.steps[0].upstream = ['a'];
  assert.throws(() => normalizeWorkflowImport(self, 'new-id'), /cycle/);
  const cycle = workflow(); cycle.steps[0].upstream = ['b'];
  assert.throws(() => normalizeWorkflowImport(cycle, 'new-id'), /cycle/);
});

test('imports branches and joins independently of input ordering', () => {
  const input = { name: 'Diamond', steps: [step('join', ['left', 'right']), step('right', ['root']), step('root'), step('left', ['root'])] };
  const imported = normalizeWorkflowImport(input, 'new-id');
  assert.deepEqual(imported.steps.map(s => [s.id, s.upstream]), input.steps.map(s => [s.id, s.upstream]));
  assert.deepEqual(validate(imported), []);
});
