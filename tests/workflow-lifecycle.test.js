import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({ resolve(specifier, context, next) {
  return specifier === 'herdr' ? { url: new URL('./herdr-stub.js', import.meta.url).href, shortCircuit: true } : next(specifier, context);
} });
const { reset, state, files, setFileWriter, setFileReader, saveAgentResult } = await import('./herdr-stub.js');
const { consumeCreationRequest, creationPaths } = await import('../mods/herdr-workflows/creation.js');
const { Runner, LIBRARY, DRAFT, RUNS } = await import('../mods/herdr-workflows/runner.js');

const json = value => ({ code: 0, stdout: JSON.stringify(value), stderr: '' });
const text = value => ({ code: 0, stdout: value, stderr: '' });

test('analysis workflow creation, fresh sessions, branched handoffs and final result survive a delayed file write without terminal capture', async () => {
  const records = new Map(), prompts = new Map(), sends = [], reads = new Map(), pauses = [], resultPaths = new Map();
  const summaries = {
    scope: 'Review Accord usability using source evidence. Personas: QA administrator, reviewer and agent. This is analysis only; no implementation. Inspect the current checkout.',
    admin: 'ADMIN-1: program setup needs clearer empty-state recovery. Evidence: program editor source. Preserve the existing QA scope.',
    reviewer: 'REVIEW-1: check keyboard focus after submission. Evidence: review workspace source. Browser validation remains pending.',
    report: 'Accord usability report: ADMIN-1 and REVIEW-1. Prioritize first-cycle setup, then recurring reviewer navigation. Source analysis only; browser checks remain pending.'
  };
  reset(async (command, args) => {
    if (command === 'git') {
      if (args[0] === 'rev-parse') return text('/worktree\n');
      return text('');
    }
    if (command === 'sh') return text(''); // Generated app-data notes, not project edits.
    if (command === 'herdr-app') {
      const address = 'fresh-' + (records.size + 1);
      records.set(address, { address, state: 'live' });
      return json({ tab: 'tab-' + address, terminal: address });
    }
    assert.equal(command, 'hc');
    if (args[0] === 'label') return json({});
    if (args[0] === 'wait') return json({ ended: true, reason: 'status', status: 'idle', turn: 1 });
    if (args[0] === 'send') {
      const address = args.at(-2), prompt = args.at(-1);
      const id = /TASK_ID=([a-z]+)/.exec(prompt)?.[1];
      assert.ok(id, 'a fresh session needs an identifiable, complete task');
      assert.ok(!prompts.has(address), 'a task must be delivered once per fresh session');
      prompts.set(address, { id, prompt }); sends.push(id);
      const notes = {
        scope: { admin: 'Personas: QA administrator. Inspect setup recovery.', reviewer: 'Trace first-time reviewer navigation.', report: 'Prioritize across QA administration and review.' },
        admin: { report: summaries.admin }, reviewer: { report: summaries.reviewer }
      };
      saveAgentResult(prompt, summaries[id], undefined, notes[id]);
      resultPaths.set(JSON.parse(/^Result file: ("[^\n]+")$/m.exec(prompt)[1]), id);
      return json({ turn: 1, wait: { ended: true, reason: 'status', status: 'done', turn: 2 } });
    }
    if (args[0] === 'read') assert.fail('Result capture must not depend on the terminal viewport');
    assert.fail(`Unexpected ${command} ${args[0]}`);
  });
  setFileReader(async path => {
    const count = (reads.get(path) ?? 0) + 1; reads.set(path, count);
    if (resultPaths.get(path) === 'scope' && count < 3) return '';
    return files.get(path) ?? null;
  });
  setFileWriter(null);
  const steps = [
    ['scope', [], 'Map Accord usability personas and tasks.'],
    ['admin', ['scope'], 'Analyze Accord admin setup and recovery.'],
    ['reviewer', ['scope'], 'Analyze Accord reviewer navigation and feedback.'],
    ['report', ['scope', 'admin', 'reviewer'], 'Consolidate the Accord usability evidence into a prioritized report.']
  ].map(([id, upstream, prompt]) => ({ id, name: id, prompt: `TASK_ID=${id}\n${prompt} Analysis only; do not implement changes.`, agent: 'codex', upstream, timeout: 2 }));
  const request = { schemaVersion: 1, requestId: 'analysis-lifecycle', workflow: { name: 'Accord usability analysis', steps } };
  const draft = { id: 'existing-draft', name: 'Preserve this draft', steps: [] };
  state.set(DRAFT, draft); state.set(RUNS, []);
  files.set(creationPaths('/app/herdr', request.requestId).request, JSON.stringify(request));
  const receipt = await consumeCreationRequest(request.requestId, 'first-delivery');
  assert.equal(receipt.status, 'created'); assert.deepEqual(state.get(RUNS), []);
  assert.deepEqual(state.get(DRAFT), draft);
  const retry = await consumeCreationRequest(request.requestId, 'retry-delivery');
  assert.equal(retry.workflowId, receipt.workflowId); assert.equal(state.get(LIBRARY).length, 1);

  const runner = new Runner(), saved = state.get(LIBRARY)[0];
  const run = runner.start(saved, [{ key: 'codex', installed: true, run: ['codex'] }]);
  const pending = [], cx = {
    notify() {},
    sleep(ms) { pauses.push(ms); return Promise.resolve(); },
    spawn(fn) { pending.push(fn(cx)); }
  };
  for (let tick = 0; tick < 20 && runner.get(run.id).steps.some(step => step.status !== 'complete'); tick++) {
    runner.tick(cx);
    while (pending.length) await Promise.all(pending.splice(0));
  }
  const result = runner.get(run.id);
  assert.ok(result.steps.every(step => step.status === 'complete'), JSON.stringify(result.steps.map(step => [step.id, step.status, step.detail])));
  assert.deepEqual([sends[0], sends.at(-1)], ['scope', 'report']);
  assert.deepEqual(sends.slice(1, -1).sort(), ['admin', 'reviewer']);
  assert.equal(new Set(result.steps.map(step => step.terminal)).size, 4);
  assert.ok(pauses.length >= 1, 'wait for a delayed final reply without submitting another task');
  const byId = Object.fromEntries([...prompts.values()].map(value => [value.id, value.prompt]));
  assert.match(byId.admin, /Personas: QA administrator/);
  assert.doesNotMatch(byId.admin, /ADMIN-1|Dashboard table viewport/);
  assert.doesNotMatch(byId.reviewer, /ADMIN-1/, 'sibling agents have independent context');
  assert.match(byId.report, /ADMIN-1/); assert.match(byId.report, /REVIEW-1/);
  assert.match(byId.reviewer, /Trace first-time reviewer navigation/);
  assert.doesNotMatch(byId.reviewer, /Inspect setup recovery/);
  assert.doesNotMatch(byId.admin, /Trace first-time reviewer navigation/);
  assert.match(byId.report, /Prioritize across QA administration and review/);
  assert.doesNotMatch(byId.report, /Inspect setup recovery|Trace first-time reviewer navigation/);
  assert.match(files.get(result.steps.at(-1).handoff.resultSource.path), /Accord usability report: ADMIN-1 and REVIEW-1/);
  assert.equal(result.steps.at(-1).handoff.fileSaved, true);
  assert.deepEqual(state.get(DRAFT), draft);
  assert.deepEqual(state.get(LIBRARY)[0], saved, 'run-time state must not change the reusable definition');
});
