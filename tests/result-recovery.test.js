import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, next) {
  return specifier === 'herdr' ? { url: new URL('./herdr-stub.js', import.meta.url).href, shortCircuit: true } : next(specifier, context);
} });
const { reset, state, files, setFileReader, saveAgentResult } = await import('./herdr-stub.js');
const { Runner, RUNS } = await import('../mods/herdr-workflows/runner.js');
const { readySteps } = await import('../mods/herdr-workflows/graph.js');
const { fallbackHandoff, withUpstreamContext } = await import('../mods/herdr-workflows/context.js');
const { resultFileLocation } = await import('../mods/herdr-workflows/result-file.js');
const json = value => ({ code: 0, stdout: JSON.stringify(value), stderr: '' });
function context() {
  const tasks = [], cx = { notify() {}, sleep: async () => {}, spawn(fn) { tasks.push(fn(cx)); } };
  return { cx, async flush() { while (tasks.length) await Promise.all(tasks.splice(0)); } };
}
function historical(runner) {
  const ids = ['map', 'setup', 'review', 'insights', 'access', 'synth'];
  const run = { id: 'accord', workflow: 'workflow', name: 'Accord analysis', folder: '/project', machine: null,
    owner: runner.owner, created: Date.now(), artifactStore: { folder: '/app', machine: null },
    steps: ids.map((id, i) => ({ id, name: id, agent: 'codex', argv: ['codex'], prompt: 'Analyze Accord ' + id,
      upstream: i === 5 ? ids.slice(0, 5) : i ? ['map'] : [], upstreamContext: 'summary_files', timeout: 10,
      status: 'complete', attempt: 0, launched: Date.now() - 5000,
      submittedTurn: 1, completion: { ended: true, reason: 'status', status: 'done', turn: 2 }, finished: Date.now(),
      handoff: ['setup', 'access'].includes(id) ? { result: '', summaryStatus: 'unavailable', files: [], root: '/project', warnings: [], path: '/app/attempt-1-' + id + '.md' }
        : { result: id + ' findings', summaryStatus: 'captured', resultSource: { kind: 'result_file', path: '/results/' + id + '.md' },
          recipientNotes: { synth: id + ' findings' }, files: [], root: '/project', warnings: [], path: '/app/attempt-1-' + id + '.md' } })) };
  state.set(RUNS, [run]); return run;
}

test('a task with missing required output halts the run and cannot release its join', () => {
  reset(async () => assert.fail('No new task may start'));
  const runner = new Runner(), run = historical(runner), step = run.steps[1], { cx } = context();
  step.status = 'saving_context'; run.steps.at(-1).status = 'queued'; state.set(RUNS, [run]);
  runner.finishHandoff(run.id, step.id, fallbackHandoff(run, step, 'Only an old terminal viewport was visible.'));
  const saved = runner.get(run.id);
  assert.equal(saved.steps[1].status, 'result_missing'); assert.deepEqual(readySteps(saved), []);
  runner.tick(cx); assert.equal(runner.get(run.id).steps.at(-1).status, 'queued');
  saved.steps[1].status = 'complete'; saved.steps[4].handoff.summaryStatus = 'captured';
  assert.deepEqual(readySteps(saved), [], 'a complete status with an unavailable required result is also insufficient');
});

test('recover both lost audits without another send, then rerun only synthesis with all five inputs and preserve its previous result', async () => {
  const runner = new Runner(), { cx, flush } = context(), sends = [], launches = [];
  const findings = {
    setup: 'SETUP-1: custom JQL is overwritten. SETUP-2: retry uses frozen configuration.',
    access: 'ACCESS-1: setup controls are clipped. ACCESS-3: keyboard focus is obscured.'
  };
  reset(async (command, args) => {
    if (command === 'sh') return json({});
    if (command === 'herdr-app') { launches.push(args); return json({ tab: 'new-synthesis', terminal: 'new-synthesis' }); }
    assert.equal(command, 'hc');
    if (args[0] === 'label') return json({});
    if (args[0] === 'wait') return json({ ended: true, reason: 'status', status: 'idle', turn: 1 });
    if (args[0] === 'send') {
      sends.push(args.at(-1));
      saveAgentResult(args.at(-1), 'Complete synthesis: SETUP-1, SETUP-2, ACCESS-1, ACCESS-3 and the review/insights evidence.');
      return json({ turn: 1, wait: { ended: true, reason: 'status', status: 'done', turn: 2 } });
    }
    assert.fail('No terminal read, agent resend, or Git rescan is necessary: ' + args.join(' '));
  });
  const run = historical(runner);
  // The agents finished writing their result files after capture gave up.
  for (const [id, body] of Object.entries(findings)) {
    const location = resultFileLocation(run, run.steps.find(step => step.id === id));
    files.set(location.path, `HERDR_HANDOFF_BEGIN_${location.tag}\n${body}\nHERDR_HANDOFF_END_${location.tag}\nHERDR_RECIPIENT_NOTES_${location.tag} ${JSON.stringify({ synth: body })}`);
  }
  for (const id of ['setup', 'access']) {
    runner.recapture('accord', id, cx); runner.recapture('accord', id, cx); await flush();
    const step = runner.get('accord').steps.find(step => step.id === id);
    assert.equal(step.handoff.summaryStatus, 'captured'); assert.equal(step.attempt, 0); assert.deepEqual(step.handoff.files, []);
    runner.recapture('accord', id, { spawn() { assert.fail('A successful result must survive a repeated recovery command'); } });
    assert.deepEqual(runner.get('accord').steps.find(step => step.id === id).handoff, step.handoff);
  }
  assert.equal(sends.length, 0); assert.equal(launches.length, 0);
  assert.throws(() => runner.retry('accord', 'map', cx, true), /Only a completed final step/);
  const oldReport = { attempt: 0, text: 'Work remaining from an interrupted attempt.' };
  runner.update('accord', 'synth', { checkpoint: oldReport, retryContext: oldReport, checkpointHistory: [oldReport] });
  runner.retry('accord', 'synth', cx, true); await flush();
  const queued = runner.get('accord').steps.at(-1);
  assert.equal(queued.attempt, 1); assert.equal(queued.handoff, null);
  assert.equal(queued.resultHistory[0].path, '/app/attempt-1-synth.md');
  assert.equal(queued.checkpoint, null);
  assert.equal(queued.retryContext, null);
  assert.deepEqual(queued.checkpointHistory, [{ attempt: 0 }], 'history keeps where each report was saved, not its text');
  const prompt = withUpstreamContext(runner.get('accord'), queued, queued.prompt);
  for (const id of ['SETUP-1', 'SETUP-2', 'ACCESS-1', 'ACCESS-3']) assert.ok(prompt.includes(id));
  runner.tick(cx); await flush();
  const final = runner.get('accord').steps.at(-1);
  assert.equal(sends.length, 1); assert.equal(launches.length, 1); assert.equal(final.status, 'complete');
  assert.match(final.handoff.path, /attempt-2-completed/);
  for (const id of ['SETUP-1', 'SETUP-2', 'ACCESS-1', 'ACCESS-3']) assert.ok(sends[0].includes(id));
  assert.doesNotMatch(sends[0], /Parent result unavailable/);
  assert.doesNotMatch(sends[0], /explicit retry|Work remaining from an interrupted attempt/);
});

test('historical reruns respect an active run in the same space, including one started during shutdown', async () => {
  reset(); const runner = new Runner(), { cx, flush } = context(), run = historical(runner);
  const competing = { ...run, id: 'current', steps: [{ ...run.steps[0], status: 'running' }] };
  state.set(RUNS, [competing, run]);
  assert.throws(() => runner.retry(run.id, 'synth', cx, true), /other run/);
  state.set(RUNS, [run]);
  let release;
  runner.stopStepAgents = () => new Promise(resolve => { release = resolve; });
  runner.retry(run.id, 'synth', cx, true);
  state.set(RUNS, [competing, run]);
  release(); await flush();
  const step = runner.get(run.id).steps.at(-1);
  assert.equal(step.status, 'complete');
  assert.equal(step.attempt, 0);
  assert.ok(step.handoff);
});

test('cancelling a recapture discards a late completion and never writes or releases downstream work', async () => {
  let release, entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  reset(async command => assert.fail(`No ${command} call is expected`));
  setFileReader(() => { entered(); return new Promise(resolve => { release = resolve; }); });
  const runner = new Runner(), run = historical(runner), { cx, flush } = context();
  runner.recapture(run.id, 'setup', cx); await waiting;
  runner.update(run.id, null, { cancelled: true });
  const location = resultFileLocation(run, run.steps[1]);
  release(`HERDR_HANDOFF_BEGIN_${location.tag}\nLate reply\nHERDR_HANDOFF_END_${location.tag}`); await flush();
  assert.equal(runner.get(run.id).steps[1].handoff.summaryStatus, 'unavailable');
});
