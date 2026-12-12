import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const { reset, state, files, setFileWriter } = await import('./herdr-stub.js');
const { creationPaths, normalizeCreationRequest, planCreation, consumeCreationRequest } = await import('../mods/herdr-workflows/creation.js');
const LIBRARY = 'herdr-workflows.library.v1', DRAFT = 'herdr-workflows.draft.v1', RUNS = 'herdr-workflows.runs.v1';
const input = (id = 'request-1') => ({ schemaVersion: 1, requestId: id, workflow: { name: 'Export notes', steps: [
  { id: 'build', name: 'Implement export', prompt: 'Implement and test Markdown export.', agent: 'codex', upstream: [] },
  { id: 'review', name: 'Review export', prompt: 'Review behavior, empty data and checks.', agent: 'codex', upstream: ['build'] }
] } });
function setup(value = input()) {
  reset(); setFileWriter(null);
  const paths = creationPaths('/app/herdr', value.requestId);
  files.set(paths.request, JSON.stringify(value)); return paths;
}

test('creation saves a normalized workflow and an exact receipt without changing the draft or starting a run', async () => {
  const paths = setup(), draft = { id: 'unsaved', name: 'Private draft', steps: [] };
  state.set(DRAFT, draft); state.set(RUNS, []);
  const result = await consumeCreationRequest('request-1', 'delivery-1');
  assert.equal(result.status, 'created'); assert.equal(result.workflowId, 'wf-request-1'); assert.equal(result.stepCount, 2);
  assert.equal(Object.hasOwn(result, '_request'), false);
  assert.deepEqual(state.get(DRAFT), draft); assert.deepEqual(state.get(RUNS), []);
  const saved = state.get(LIBRARY)[0];
  assert.equal(saved.steps[1].upstreamContext, 'summary_files'); assert.equal(saved.steps[0].timeout, 30);
  assert.deepEqual(JSON.parse(files.get(paths.result))._request, input());
  assert.equal(JSON.parse(files.get(creationPaths('/app/herdr', 'request-1', 'delivery-1').reply)).deliveryId, 'delivery-1');
});

test('concurrent copies and retries create one workflow and acknowledge each delivery', async () => {
  setup();
  const results = await Promise.all([consumeCreationRequest('request-1', 'one'), consumeCreationRequest('request-1', 'two')]);
  assert.ok(results.every(result => result.status === 'created'));
  assert.equal(state.get(LIBRARY).length, 1);
  assert.ok(files.has(creationPaths('/app/herdr', 'request-1', 'one').reply));
  assert.ok(files.has(creationPaths('/app/herdr', 'request-1', 'two').reply));
  await consumeCreationRequest('request-1', 'three'); assert.equal(state.get(LIBRARY).length, 1);
});

test('request retries preserve later user edits and never resurrect a deleted workflow', async () => {
  setup(); await consumeCreationRequest('request-1', 'first');
  const library = state.get(LIBRARY); library[0].name = 'Edited by user'; state.set(LIBRARY, library);
  const retried = await consumeCreationRequest('request-1', 'second');
  assert.equal(retried.status, 'created'); assert.equal(state.get(LIBRARY)[0].name, 'Edited by user');
  state.set(LIBRARY, []); state.set('herdr-workflows.deletions.v1', { 'wf-request-1': { state: 'complete' } });
  const removed = await consumeCreationRequest('request-1', 'third');
  assert.equal(removed.status, 'created'); assert.equal(removed.available, false); assert.deepEqual(state.get(LIBRARY), []);
});

test('reusing an accepted ID for different input returns a fresh error and preserves the acceptance ledger', async () => {
  const paths = setup(); await consumeCreationRequest('request-1', 'first');
  const original = files.get(paths.result), changed = input(); changed.workflow.name = 'Replace existing';
  files.set(paths.request, JSON.stringify(changed));
  const result = await consumeCreationRequest('request-1', 'second');
  assert.equal(result.status, 'error'); assert.equal(result.error.code, 'REQUEST_CONFLICT');
  assert.equal(files.get(paths.result), original); assert.equal(state.get(LIBRARY)[0].name, 'Export notes');
});

test('a saved definition is recovered after a failed ledger write, without a duplicate or draft mutation', async () => {
  const paths = setup();
  setFileWriter(async (path, text, expected) => {
    if (path === paths.result) throw new Error('Disk full');
    assert.equal(files.get(path) ?? null, expected); files.set(path, text);
  });
  const failed = await consumeCreationRequest('request-1', 'first');
  assert.equal(failed.status, 'error'); assert.equal(state.get(LIBRARY).length, 1);
  setFileWriter(null);
  const retry = await consumeCreationRequest('request-1', 'second');
  assert.equal(retry.status, 'created'); assert.equal(state.get(LIBRARY).length, 1);
});

test('new requests cannot overwrite unrelated definitions or resurrect a tombstoned workflow', () => {
  const request = input(), definition = normalizeCreationRequest('request-1', request);
  assert.throws(() => planCreation('request-1', request, [{ ...definition, name: 'Keep this' }], {}), /different or edited/);
  assert.throws(() => planCreation('request-1', request, [], { [definition.id]: { state: 'complete' } }), /deleted/);
});

test('an acknowledged workflow being deleted is no longer advertised as available', () => {
  const request = input(), accepted = planCreation('request-1', request, [], {});
  const retry = planCreation('request-1', request, accepted.library, { 'wf-request-1': { state: 'running' } }, accepted.receipt);
  assert.equal(retry.receipt.available, false); assert.equal(retry.changed, false);
});

test('bad JSON, mismatched envelopes, unsupported versions and unsafe IDs are rejected without persistence', async () => {
  for (const id of ['../escape', 'with/slash', 'x:y', 'constructor', '', 'a'.repeat(49)]) assert.throws(() => creationPaths('/app', id), /Request ID/);
  for (const mutate of [request => { request.schemaVersion = 2; }, request => { request.requestId = 'other'; }, request => { request.run = true; }, request => { request.workflow.id = 'overwrite'; }]) {
    const request = input(); mutate(request); setup(request);
    const result = await consumeCreationRequest('request-1', 'delivery');
    assert.equal(result.status, 'error'); assert.equal(state.has(LIBRARY), false);
  }
  const paths = setup(); files.set(paths.request, '{bad');
  assert.equal((await consumeCreationRequest('request-1')).error.code, 'INVALID_REQUEST');
  files.set(paths.request, 'x'.repeat(200001));
  assert.equal((await consumeCreationRequest('request-1', 'large')).error.code, 'INVALID_REQUEST');
});

test('a workflow brief is saved with the definition', () => {
  const request = input(); request.workflow.brief = 'Branch release/2. Test with npm test.';
  assert.equal(normalizeCreationRequest('request-1', request).brief, 'Branch release/2. Test with npm test.');
  assert.equal(Object.hasOwn(normalizeCreationRequest('request-1', input()), 'brief'), false);
});

test('invalid graphs, incomplete steps and oversized definitions are rejected before saving', () => {
  const mutations = [
    r => { r.workflow.steps = []; }, r => { r.workflow.steps = Array.from({ length: 51 }, () => r.workflow.steps[0]); },
    r => { r.workflow.steps[0].upstream = ['review']; }, r => { r.workflow.steps[0].prompt = ''; },
    r => { r.workflow.steps[0].prompt = 'a'.repeat(16001); }, r => { r.workflow.steps[0].argv = ['shell']; },
    r => { r.workflow.steps[0].timeout = 0; }, r => { r.workflow.steps[0].agent = ' '; },
    r => { r.workflow.steps[0].upstream = ['missing']; }, r => { r.workflow.steps[1].id = 'build'; },
    r => { r.workflow.brief = 'a'.repeat(4001); }, r => { r.workflow.brief = ['facts']; }, r => { r.workflow.id = 'chosen'; }
  ];
  for (const mutate of mutations) { const request = input(); mutate(request); assert.throws(() => normalizeCreationRequest('request-1', request)); }
});

test('the standalone dry run and the mod agree on dependencies and handoff requests', () => {
  const helper = fileURLToPath(new URL('../skills/herdr-workflows/scripts/create_workflow.py', import.meta.url));
  const [build, review] = input().workflow.steps;
  for (const [steps, error] of [
    [[{ ...review, upstreamRequests: { build: 'Which tests passed?' } }, build], null],
    [[build, { ...review, upstreamRequests: { build: null } }], null],
    [[{ ...build, upstream: ['review'] }, review], /cycle/i],
    [[review], /missing.*build/i],
    [[build, build], /duplicate.*build/i],
    [[build, { ...review, upstream: [], upstreamRequests: { build: 'Evidence?' } }], /direct prerequisite/i],
  ]) {
    const request = input();
    request.workflow.steps = steps;
    const result = spawnSync('python3', [helper, '--dry-run', '--request-id', request.requestId],
      { input: JSON.stringify(request.workflow), encoding: 'utf8', timeout: 10000 });
    if (error) {
      assert.throws(() => normalizeCreationRequest(request.requestId, request));
      assert.equal(result.status, 1, result.stdout);
      assert.match(JSON.parse(result.stderr).message, error);
    } else {
      assert.equal(result.status, 0, result.stderr);
      const envelope = JSON.parse(result.stdout);
      assert.deepEqual(envelope, request);
      normalizeCreationRequest(request.requestId, envelope);
    }
  }
});

test('malformed acceptance receipts fail closed and still produce an error reply', async () => {
  const paths = setup(); files.set(paths.result, '{broken');
  const result = await consumeCreationRequest('request-1', 'reply');
  assert.equal(result.status, 'error'); assert.equal(result.error.code, 'INVALID_RECEIPT'); assert.equal(state.has(LIBRARY), false);
  assert.equal(files.get(paths.result), '{broken');
});
