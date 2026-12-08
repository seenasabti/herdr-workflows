import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'herdr') return { url: new URL('./herdr-stub.js', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
const { reset, state, files, saveAgentResult, setFileReader, sentPrompt } = await import('./herdr-stub.js');
const { Runner, LEASES } = await import('../mods/herdr-workflows/runner.js');
const { CHECKPOINT_GRACE } = await import('../mods/herdr-workflows/checkpoint.js');
const agents = [{ key: 'codex', name: 'Codex', installed: true, run: ['codex'], modelFlag: '--model' }];
const workflow = { id: 'timeout-workflow', name: 'Timeout check', steps: ['a', 'b'].map((id, i) => ({ id, name: id, agent: 'codex', model: 'test-model', prompt: `ONLY ${id}`, upstream: i ? ['a'] : [], upstreamContext: 'off', timeout: 1 })) };
const result = value => ({ code: 0, stdout: JSON.stringify(value), stderr: '' });
const text = stdout => ({ code: 0, stdout, stderr: '' });
function context() {
  const pending = [], cx = { notify() {}, spawn(fn) { pending.push(fn(cx)); } };
  return { cx, pending, async flush() { while (pending.length) await Promise.all(pending.splice(0)); } };
}
function core() {
  const records = new Map(), calls = [];
  let next = 0;
  const api = { records, calls, failKill: false, failWrite: false, failInterrupt: false, failList: false, holdHandoff: null, holdLaunch: null, handoffEntered: null };
  api.handle = async (cmd, args, options) => {
    calls.push([cmd, ...args]);
    if (cmd === 'git') return text(args[0] === 'status' ? ' M progress.txt\n' : ' progress.txt | 1 +\n');
    if (cmd === 'sh') { if (api.failWrite) throw new Error('report directory is read-only'); return result({ written: true }); }
    if (cmd === 'herdr-app') {
      const record = { address: `fresh-${++next}`, state: 'live', status: 'idle', labels: {} };
      records.set(record.address, record);
      const tab = result({ tab: `tab-${next}`, terminal: record.address });
      return api.holdLaunch ? api.holdLaunch(tab) : tab;
    }
    assert.equal(cmd, 'hc');
    if (args[0] === 'ls') { if (api.failList) throw new Error('could not list child agents'); return result({ terminals: [...records.values()] }); }
    const address = args[0] === 'send' ? args.at(-2) : args[0] === 'read' ? args.at(-1) : args[0] === 'interrupt' ? args.at(-1) : args[1];
    const terminal = records.get(address);
    if (!terminal) throw new Error('not_found: no such terminal');
    if (args[0] === 'get') return result(terminal);
    if (args[0] === 'label') return result({});
    if (args[0] === 'read') return text(terminal.output ?? 'Created progress.txt. Validation has not run yet. Next: inspect the marker and finish.');
    if (args[0] === 'interrupt') { if (api.failInterrupt) throw new Error('agent did not become ready'); terminal.status = { app: 'codex', state: 'idle' }; return result({ interrupted: true }); }
    if (args[0] === 'kill') { if (api.failKill) throw new Error('machine offline'); api.onKill?.(terminal); terminal.state = 'finished'; return result({ killed: true }); }
    if (args[0] === 'wait') return result({ ended: true, reason: 'status', status: 'idle', turn: 1 });
    if (args[0] === 'send') {
      const prompt = args.at(-1);
      if (prompt.startsWith("The workflow's step time limit")) {
        api.handoffTimeout = options.timeout;
        api.handoffEntered?.();
        if (api.holdHandoff) return api.holdHandoff;
        const tag = prompt.match(/^Handoff tag: ("[^\n]+")$/m);
        if (tag) terminal.output = saveAgentResult(prompt, 'Completed: created progress.txt.\nRemaining: inspect it and run validation.');
        else { const path = JSON.parse(prompt.match(/Write a concise Markdown handoff to (.+)\./)[1]); files.set(path, 'Completed: created progress.txt.\nRemaining: inspect it and run validation.'); }
      } else {
        const tag = prompt.match(/^Handoff tag: ("[^\n]+")$/m);
        if (tag) terminal.output = saveAgentResult(prompt, 'Completed the remaining task and verified the result.');
      }
      return result({ turn: 2, wait: { ended: true, reason: 'status', status: 'done', turn: 3 } });
    }
    assert.fail('Unexpected command ' + args.join(' '));
  };
  return api;
}
function running(api, options = {}) {
  reset(api.handle);
  const r = new Runner(), run = r.start(workflow, agents), ctx = context();
  api.records.set('original', { address: 'original', state: 'live', status: 'working', labels: { 'herdr-workflows.run': run.id } });
  r.update(run.id, 'a', { status: 'running', terminal: 'original', tab: 'original-tab', submittedTurn: 1, launched: Date.now() - 61000, ...options });
  return { r, run, ...ctx };
}

test('pause lets an in-flight step save its result and holds its dependent across a runner reload', async () => {
  const api = core();
  reset(api.handle);
  const runner = new Runner(), run = runner.start(workflow, agents), { cx, flush } = context();
  runner.tick(cx);
  assert.equal(runner.get(run.id).steps[0].status, 'launching');
  runner.setPaused(run.id, true, cx);
  await flush();
  const parent = runner.get(run.id).steps[0];
  assert.equal(parent.status, 'complete');
  assert.equal(parent.handoff.summaryStatus, 'captured');

  state.set(LEASES, { [run.id]: 0 });
  const nextOwner = new Runner();
  nextOwner.tick(cx);
  nextOwner.launch(run.id, 'b', cx);
  await flush();
  assert.equal(nextOwner.get(run.id).owner, nextOwner.owner);
  assert.equal(nextOwner.get(run.id).steps[1].status, 'queued');
  assert.equal(api.calls.filter(c => c[0] === 'herdr-app').length, 1);
  nextOwner.setPaused(run.id, false, cx);
  nextOwner.setPaused(run.id, false, cx);
  nextOwner.tick(cx);
  await flush();
  assert.deepEqual(nextOwner.get(run.id).steps.map(s => s.status), ['complete', 'complete']);
  assert.equal(api.calls.filter(c => c[0] === 'herdr-app').length, 2);
});

test('active timeouts still checkpoint during a pause and resume respects the timeout', async () => {
  const api = core(), { r, run, cx, flush } = running(api);
  r.setPaused(run.id, true, cx);
  r.tick(cx);
  await flush();
  assert.equal(r.get(run.id).steps[0].status, 'timeout');
  assert.ok(r.get(run.id).steps[0].checkpoint);
  r.setPaused(run.id, false, cx);
  await flush();
  assert.equal(r.get(run.id).steps[1].status, 'queued');
  assert.equal(api.calls.filter(c => c[0] === 'herdr-app').length, 0);
});

test('cancel ends a paused run and a stale resume cannot launch its steps', async () => {
  const api = core();
  reset(api.handle);
  const runner = new Runner(), run = runner.start(workflow, agents), { cx, flush } = context();
  runner.setPaused(run.id, true, cx);
  runner.tick(cx);
  runner.cancel(run.id, cx);
  runner.setPaused(run.id, false, cx);
  await flush();
  assert.deepEqual(runner.get(run.id).steps.map(s => s.status), ['cancelled', 'cancelled']);
  assert.equal(api.calls.filter(c => c[0] === 'herdr-app').length, 0);
});

test('timeout saves progress and agent notes, stops the root and descendants, and retries with context', async () => {
  const api = core(), { r, run, cx, flush } = running(api);
  api.records.set('child', { address: 'child', parent: 'original', state: 'live', status: 'working' });
  api.records.set('grandchild', { address: 'grandchild', parent: 'child', state: 'live', status: 'working' });
  api.records.set('unrelated', { address: 'unrelated', state: 'live', status: 'working' });
  r.tick(cx); r.tick(cx);
  assert.deepEqual(r.get(run.id).steps.map(s => s.status), ['timing_out', 'queued']);
  await flush();
  const a = r.get(run.id).steps[0];
  assert.equal(a.status, 'timeout'); assert.ok(a.timeoutStoppedAt);
  assert.match(a.checkpoint.text, /Created progress.txt/); assert.match(a.checkpoint.notes, /Remaining: inspect/);
  assert.ok(a.checkpoint.fileSaved); assert.ok(a.checkpoint.path.startsWith('/app/herdr/data/herdr-workflows/'));
  for (const id of ['original', 'child', 'grandchild']) assert.equal(api.records.get(id).state, 'finished');
  assert.equal(api.records.get('unrelated').state, 'live');
  assert.ok(api.calls.findIndex(c => c[0] === 'sh') < api.calls.findIndex(c => c[1] === 'kill'));
  assert.equal(api.calls.filter(c => c[1] === 'send').length, 1);
  r.accept(run.id, 'a', { ended: true, reason: 'status', status: 'done', turn: 9 }, 1, cx);
  r.tick(cx); await flush(); assert.equal(r.get(run.id).steps[1].status, 'queued');
  r.retry(run.id, 'a', cx); r.retry(run.id, 'a', cx); await flush();
  assert.equal(r.get(run.id).steps[0].attempt, 1); assert.equal(r.get(run.id).steps[0].launched, null);
  r.tick(cx); await flush();
  const retry = api.calls.find(c => c[1] === 'send' && /## Your task\n\nONLY a(?:\n|$)/.test(c.at(-1)));
  assert.match(retry.at(-1), /Saved progress report/); assert.match(retry.at(-1), /Completed: created progress.txt/);
  assert.match(retry.at(-1), /Continue the work already present/);
  assert.equal(r.get(run.id).steps[0].status, 'complete'); assert.equal(r.get(run.id).steps[1].status, 'queued');
  r.tick(cx); r.tick(cx); await flush();
  assert.equal(r.get(run.id).steps[1].status, 'complete');
  assert.equal(api.calls.filter(c => c[0] === 'herdr-app').length, 2);
  const lastPrompt = api.calls.find(c => c[1] === 'send' && /## Your task\n\nONLY b(?:\n|$)/.test(c.at(-1))).at(-1);
  assert.doesNotMatch(lastPrompt, /Saved progress report|ONLY a/);
});

test('a late timeout result survives a failed archive write and reaches the retry prompt', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const api = core(), { r, run, cx, flush } = running(api);
  let reads = 0;
  cx.sleep = async ms => { now += ms; };
  setFileReader(async path => {
    if (++reads <= 4) return null;
    api.failWrite = true;
    return files.get(path);
  });
  r.tick(cx); await flush();
  const report = r.get(run.id).steps[0].checkpoint;
  assert.equal(reads, 5);
  assert.equal(report.resultSource.path, report.resultFile.path);
  assert.match(report.notes, /Remaining: inspect/);
  assert.match(report.errors.join(), /Agent notes file/);
  assert.equal(api.records.get('original').state, 'finished');
  api.failWrite = false; setFileReader(null);
  r.retry(run.id, 'a', cx); await flush();
  r.tick(cx); await flush();
  assert.match(sentPrompt(r.get(run.id).steps[0].terminal), /Remaining: inspect/);
});

test('deadline watchdog kills an agent even while the handoff request is still pending', async t => {
  let now = Date.now(), release, entered;
  t.mock.method(Date, 'now', () => now);
  const api = core(); api.holdHandoff = new Promise(resolve => { release = resolve; });
  const handoff = new Promise(resolve => { entered = resolve; }); api.handoffEntered = entered;
  const { r, run, cx, flush, pending } = running(api);
  r.tick(cx); await handoff;
  assert.ok(r.get(run.id).steps[0].checkpoint.text);
  const started = now;
  const deadline = r.get(run.id).steps[0].checkpointUntil;
  assert.equal(deadline - started, 120_000);
  assert.ok(api.handoffTimeout > 30_000 && api.handoffTimeout <= CHECKPOINT_GRACE);
  now = deadline - 1; r.tick(cx);
  assert.equal(api.records.get('original').state, 'live');
  now = deadline; r.tick(cx);
  await pending.at(-1);
  assert.equal(api.records.get('original').state, 'finished');
  assert.deepEqual(r.get(run.id).steps.map(s => s.status), ['timeout', 'queued']);
  release(result({ turn: 2, wait: { ended: true, reason: 'status', status: 'done', turn: 3 } })); await flush();
  assert.deepEqual(r.get(run.id).steps.map(s => s.status), ['timeout', 'queued']);
});

test('blocked steps also expire; report and shutdown work without an agent-authored handoff', async () => {
  const api = core(); api.failInterrupt = true;
  const { r, run, cx, flush } = running(api, { status: 'needs_input', submittedTurn: null });
  r.tick(cx); await flush();
  assert.equal(r.get(run.id).steps[0].status, 'timeout');
  assert.match(r.get(run.id).steps[0].checkpoint.text, /Validation has not run/);
  assert.equal(api.calls.filter(c => c[1] === 'send').length, 0);
  assert.equal(api.records.get('original').state, 'finished');
});

test('shutdown failure keeps the workflow halted and requires Retry stop before retrying the task', async () => {
  const api = core(); api.failKill = true;
  const { r, run, cx, flush } = running(api);
  r.tick(cx); await flush();
  assert.equal(r.get(run.id).steps[0].status, 'timing_out'); assert.match(r.get(run.id).steps[0].timeoutError, /offline/);
  r.retry(run.id, 'a', cx); r.tick(cx); await flush();
  assert.equal(r.get(run.id).steps[0].attempt, 0); assert.equal(api.calls.filter(c => c[0] === 'herdr-app').length, 0);
  api.failKill = false; r.stopTimedOut(run.id, 'a', cx, true); r.stopTimedOut(run.id, 'a', cx, true); await flush();
  assert.equal(r.get(run.id).steps[0].status, 'timeout'); assert.equal(r.get(run.id).steps[1].status, 'queued');
});

test('a worktree report write failure preserves an Activity report and retry context, then still stops the agent', async () => {
  const api = core(); api.failWrite = true; api.failInterrupt = true;
  const { r, run, cx, flush } = running(api);
  r.tick(cx); await flush();
  const a = r.get(run.id).steps[0];
  assert.equal(a.status, 'timeout'); assert.equal(a.checkpoint.fileSaved, false); assert.match(a.checkpoint.errors.join(), /read-only/);
  assert.match(a.checkpoint.text, /Recent agent output/);
  api.failWrite = false; // Restore storage before preparing the next attempt's required result file.
  r.retry(run.id, 'a', cx); await flush(); r.tick(cx); await flush();
  assert.match(api.calls.find(c => c[1] === 'send').at(-1), /handoff notes are included below/);
});

test('a late launch is stopped without ever submitting the task after its deadline', async t => {
  let now = Date.now(), release, entered;
  t.mock.method(Date, 'now', () => now);
  const api = core(), waiting = new Promise(resolve => { entered = resolve; });
  api.holdLaunch = result => { entered(); return new Promise(resolve => { release = () => resolve(result); }); };
  reset(api.handle);
  const r = new Runner(), run = r.start(workflow, agents), { cx, flush, pending } = context();
  r.tick(cx); await waiting; now += 61000; r.tick(cx); await pending.at(-1);
  assert.equal(r.get(run.id).steps[0].status, 'timing_out');
  release(); await flush(); r.tick(cx); await flush();
  assert.equal(r.get(run.id).steps[0].status, 'timeout'); assert.equal(api.records.get('fresh-1').state, 'finished');
  assert.equal(api.calls.filter(c => c[1] === 'send').length, 0); assert.equal(r.get(run.id).steps[1].status, 'queued');
});

test('a reloaded owner stops an interrupted checkpoint without duplicating the handoff prompt', async () => {
  const api = core(), { r, run, cx, flush } = running(api);
  let release, entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  api.handoffEntered = entered; api.holdHandoff = new Promise(resolve => { release = resolve; });
  r.tick(cx); await waiting;
  state.set(LEASES, { [run.id]: Date.now() - 13000 });
  const replacement = new Runner(), next = context(); replacement.tick(next.cx); await next.flush();
  assert.equal(replacement.get(run.id).steps[0].status, 'timeout');
  release(result({ turn: 2, wait: { ended: false, reason: 'exit' } })); await flush();
  assert.equal(api.calls.filter(c => c[1] === 'send').length, 1); assert.equal(r.get(run.id).steps[1].status, 'queued');
});

test('Cancel during handoff stops the run and a late report response cannot resurrect it', async () => {
  const api = core(), { r, run, cx, flush, pending } = running(api);
  let release, entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  api.handoffEntered = entered; api.holdHandoff = new Promise(resolve => { release = resolve; });
  r.tick(cx); await waiting; r.cancel(run.id, cx); await pending.at(-1);
  assert.deepEqual(r.get(run.id).steps.map(s => s.status), ['cancelled', 'cancelled']);
  release(result({ turn: 2, wait: { ended: true, reason: 'status', status: 'done', turn: 3 } })); await flush();
  assert.deepEqual(r.get(run.id).steps.map(s => s.status), ['cancelled', 'cancelled']);
  assert.ok(r.get(run.id).steps[0].checkpoint.text);
});

test('failed child discovery still stops the exact root, and never claims unverified shutdown succeeded', async () => {
  const api = core(); api.failList = true;
  const { r, run, cx, flush } = running(api);
  r.tick(cx); await flush();
  assert.equal(api.records.get('original').state, 'finished');
  assert.equal(r.get(run.id).steps[0].status, 'timing_out');
  assert.match(r.get(run.id).steps[0].timeoutError, /child-agent shutdown/);
  api.failList = false; r.stopTimedOut(run.id, 'a', cx, true); await flush();
  assert.equal(r.get(run.id).steps[0].status, 'timeout');
});

test('the runtime limit still applies after a monitoring failure while the agent is alive', async () => {
  const api = core(), { r, run, cx, flush } = running(api, { status: 'failed', detail: 'Connection check failed' });
  r.update(run.id, null, { steps: r.get(run.id).steps.slice(0, 1) });
  r.tick(cx); await flush();
  assert.equal(api.records.get('original').state, 'finished');
  assert.equal(r.get(run.id).steps[0].status, 'timeout');
  assert.ok(r.get(run.id).steps[0].checkpoint.text);
});

test('timeout shutdown sweeps a helper spawned while stopping and preserves unrelated terminals', async () => {
  const api = core(), { r, run, cx, flush } = running(api);
  api.records.set('other', { address: 'other', state: 'live' });
  api.onKill = terminal => {
    if (terminal.address === 'original') api.records.set('late', { address: 'late', parent: 'original', state: 'live' });
  };
  r.tick(cx); await flush();
  assert.equal(r.get(run.id).steps[0].status, 'timeout');
  assert.equal(api.records.get('late').state, 'finished');
  assert.equal(api.records.get('other').state, 'live');
});
