import test from 'node:test';
import assert from 'node:assert/strict';
const { reset, saveAgentResult, setTabs, state, uiActions } = await import('./herdr-stub.js');
const { Runner, DELETIONS } = await import('../mods/herdr-workflows/runner.js');
const { nameOpenStepTabs } = await import('../mods/herdr-workflows/tab-names.js');
const agents = [{ key: 'codex', name: 'Codex', installed: true, run: ['codex'] }];
const definition = { id: 'delivery-workflow', name: 'Delivery check', steps: ['a', 'b'].map((id, i) => ({ id, name: id, agent: 'codex', model: '', prompt: 'TASK ' + id, upstream: i ? ['a'] : [], upstreamContext: 'off', timeout: 40 })) };
const result = value => ({ code: 0, stdout: JSON.stringify(value), stderr: '' });
const ready = (status = 'idle', turn = 1) => result({ ended: true, reason: 'status', status, turn });
const rejected = (stream = 'stderr', overrides = {}) => ({ code: 10, stdout: '', stderr: '', [stream]: JSON.stringify({ error: { kind: 'status_mismatch', hint: 'nothing was typed', message: 't1 is working, not idle', ...overrides } }) });
function context() {
  const pending = [], pauses = [];
  const cx = { notify() {}, sleep: async ms => { pauses.push(ms); }, spawn(fn) { pending.push(fn(cx)); } };
  return { cx, pending, pauses, async flush() { while (pending.length) await Promise.all(pending.splice(0)); } };
}
function fixture(options = {}, workflow = definition) {
  const calls = [], records = new Map(), delivered = [];
  let waits = 0, sends = 0, tabs = 0;
  reset(async (cmd, args, settings) => {
    calls.push({ cmd, args, settings });
    if (cmd === 'herdr-app') {
      const address = 't' + ++tabs; records.set(address, { address, state: 'live', labels: {} });
      options.onOpen?.({ id: 'tab' + tabs, name: JSON.parse(args[2]).name }, address);
      return result({ terminal: address, tab: 'tab' + tabs });
    }
    if (cmd === 'sh') return result({});
    assert.equal(cmd, 'hc');
    if (args[0] === 'label') return result({});
    if (args[0] === 'ls') return result({ terminals: [...records.values()] });
    if (args[0] === 'get') return result(records.get(args[1]));
    if (args[0] === 'kill') { records.get(args[1]).state = 'finished'; return result({}); }
    if (args[0] === 'wait') return options.wait ? options.wait(++waits, args, settings) : (waits++, ready());
    if (args[0] === 'read') return { code: 0, stdout: records.get(args.at(-1))?.output ?? '', stderr: '' };
    if (args[0] === 'send') {
      const response = options.send ? await options.send(++sends, args, settings) : (sends++, result({ turn: 1, wait: { ended: true, reason: 'status', status: 'done', turn: 2 } }));
      if (response.code === 0 && Number.isFinite(JSON.parse(response.stdout).turn)) {
        delivered.push(args.at(-1));
        if (args.at(-1).includes('Handoff tag:')) records.get(args.at(-2)).output = saveAgentResult(args.at(-1), 'Task completed.');
      }
      return response;
    }
    assert.fail('Unexpected command ' + args.join(' '));
  });
  const runner = new Runner(), run = runner.start(workflow, agents), ctx = context();
  return { runner, run, calls, records, delivered, ...ctx, counts: () => ({ waits, sends, tabs }) };
}

test('parallel tabs lead with Activity numbers and step names, including a fresh attempt', async () => {
  const workflow = { ...definition, name: 'Release the product', steps: [
    { ...definition.steps[1], name: 'Publish' },
    { ...definition.steps[0], name: '  Review\n changes  ' },
    { ...definition.steps[0], id: 'c', name: 'Review changes' }
  ] };
  const tabs = [];
  const f = fixture({ onOpen(tab) { tabs.push(tab); setTabs(tabs); } }, workflow);
  f.runner.tick(f.cx); await f.flush();
  const titles = () => uiActions.filter(a => a.name === 'tab.rename').map(a => a.args);
  assert.deepEqual(titles(), [
    { id: 'tab1', name: '01 · Review changes · Release the product' },
    { id: 'tab2', name: '03 · Review changes · Release the product' }
  ]);
  f.runner.tick(f.cx); await f.flush();
  assert.equal(titles()[2].name, '02 · Publish · Release the product');
  f.runner.retry(f.run.id, 'b', f.cx, true); await f.flush();
  f.runner.tick(f.cx); await f.flush();
  assert.deepEqual(titles()[3], { id: 'tab4', name: '02 · Publish (attempt 2) · Release the product' });
  assert.equal(f.delivered.length, 4);
});

test('only an original generated name on the recorded tab can be replaced, including after reload', async () => {
  const f = fixture({ onOpen(tab) { setTabs([{ ...tab, name: 'My custom title' }]); } });
  f.runner.tick(f.cx); await f.flush();
  assert.deepEqual(uiActions, []);
  const run = f.runner.get(f.run.id), step = run.steps[0];
  step.tabName = 'Delivery check · a · old-id';
  setTabs([{ id: step.tab, name: 'My custom title' }, { id: 'other', name: step.tabName }]);
  nameOpenStepTabs([run]);
  assert.deepEqual(uiActions, []);
  setTabs([{ id: step.tab, name: step.tabName }]);
  nameOpenStepTabs([run]);
  assert.deepEqual(uiActions, [{ kind: 'command', name: 'tab.rename', args: { id: 'tab1', name: '01 · a · Delivery check' } }]);
});

test('a lost launch reply leaves a unique name for cancellation, even beside a matching readable title', async () => {
  const f = fixture({ onOpen(tab, terminal) {
    setTabs([{ id: 'other', name: '01 · a · Delivery check' }, tab], [
      { tab: 'other', terminal: 'unrelated' }, { tab: tab.id, terminal }
    ]);
    throw new Error('Lost reply');
  } });
  f.runner.tick(f.cx); await f.flush();
  const step = f.runner.get(f.run.id).steps[0];
  assert.equal(step.launchUnresolved, true);
  assert.deepEqual(uiActions, []);
  f.runner.cancel(f.run.id, f.cx); await f.flush();
  assert.equal(f.runner.get(f.run.id).steps[0].terminal, 't1');
  assert.equal(f.records.get('t1').state, 'finished');
});

for (const stream of ['stderr', 'stdout']) test(`a structured zero-input ${stream} rejection re-waits and delivers once in the same tab`, async () => {
  const f = fixture({ send: count => count === 1 ? rejected(stream) : result({ turn: 5, wait: { ended: true, reason: 'status', status: 'done', turn: 6 } }) });
  f.runner.tick(f.cx); await f.flush();
  assert.deepEqual(f.counts(), { waits: 2, sends: 2, tabs: 1 });
  assert.equal(f.runner.get(f.run.id).steps[0].status, 'complete');
  assert.equal(f.runner.get(f.run.id).steps[0].submittedTurn, 5);
  assert.equal(f.runner.get(f.run.id).steps[1].status, 'queued');
  const sendCalls = f.calls.filter(call => call.args[0] === 'send');
  assert.ok(sendCalls.every(call => call.args.at(-2) === 't1' && call.args.at(-1) === sendCalls[0].args.at(-1)));
  assert.match(sendCalls[0].args.at(-1), /## Your task\n\nTASK a(?:\n|$)/);
  assert.ok(sendCalls.every(call => call.args.includes('--if') && call.args[call.args.indexOf('--if') + 1] === 'idle' && !call.args.includes('--force')));
  const firstSend = f.calls.indexOf(sendCalls[0]), nextWait = f.calls.findIndex((call, i) => i > firstSend && call.args[0] === 'wait');
  assert.ok(nextWait > firstSend && nextWait < f.calls.indexOf(sendCalls[1]));
  assert.deepEqual(f.pauses, [150]);
});

const unsettled = (overrides = {}) => rejected('stderr', {
  kind: 'unavailable', message: 't1 is still starting: its output has not settled',
  hint: 'nothing was typed; check hc read t1, then retry', ...overrides
});

test('startup output can take several checks to settle before exactly one prompt is delivered in the original tab', async t => {
  let now = 100000;
  t.mock.method(Date, 'now', () => now);
  const f = fixture({ send: count => {
    now += 5000;
    return count <= 5 ? unsettled() : result({ turn: 5, wait: { ended: true, reason: 'status', status: 'done', turn: 6 } });
  } });
  f.runner.tick(f.cx); await f.flush();
  assert.deepEqual(f.counts(), { waits: 6, sends: 6, tabs: 1 });
  assert.equal(f.delivered.length, 1);
  const sends = f.calls.filter(call => call.args[0] === 'send').map(call => call.args);
  assert.ok(sends.every(args => args.at(-2) === 't1' && args.at(-1) === sends[0].at(-1) && args[2] === 'idle'));
  assert.equal(f.runner.get(f.run.id).steps[0].submittedTurn, 5);
  assert.deepEqual(f.runner.get(f.run.id).steps.map(s => s.status), ['complete', 'queued']);
});

test('a continuously redrawing CLI stops at the shared startup deadline', async t => {
  let now = 100000;
  t.mock.method(Date, 'now', () => now);
  const f = fixture({ send: () => { now += 10000; return unsettled(); } });
  f.runner.tick(f.cx); await f.flush();
  assert.deepEqual(f.counts(), { waits: 6, sends: 6, tabs: 1 });
  const step = f.runner.get(f.run.id).steps[0];
  assert.equal(step.submittedTurn, undefined);
  assert.match(step.detail, /within 60 seconds/);
  assert.deepEqual(f.runner.get(f.run.id).steps.map(s => s.status), ['failed', 'queued']);
});

test('repeated verified zero-input rejections have a finite retry cap and hold dependents', async () => {
  const f = fixture({ send: () => rejected() });
  f.runner.tick(f.cx); await f.flush();
  assert.deepEqual(f.counts(), { waits: 4, sends: 4, tabs: 1 });
  const step = f.runner.get(f.run.id).steps[0];
  assert.equal(step.status, 'failed'); assert.equal(step.submittedTurn, undefined);
  assert.match(step.detail, /No prompt was typed/); assert.doesNotMatch(step.detail, /\{"error"/);
  f.runner.tick(f.cx); await f.flush(); assert.equal(f.counts().tabs, 1);
});

test('the startup delivery deadline is shared by all retries', async t => {
  let now = 100000;
  t.mock.method(Date, 'now', () => now);
  const f = fixture({ wait: count => { if (count === 2) now += 60001; return ready(); }, send: () => rejected() });
  f.runner.tick(f.cx); await f.flush();
  assert.equal(f.counts().sends, 1);
  assert.equal(f.runner.get(f.run.id).steps[0].status, 'failed');
  assert.match(f.runner.get(f.run.id).steps[0].detail, /within 60 seconds/);
});

test('blocked readiness after a rejection waits for human input without another send', async () => {
  const f = fixture({ wait: count => ready(count === 2 ? 'blocked' : 'idle'), send: () => rejected() });
  f.runner.tick(f.cx); await f.flush();
  assert.deepEqual(f.counts(), { waits: 2, sends: 1, tabs: 1 });
  assert.deepEqual(f.runner.get(f.run.id).steps.map(s => s.status), ['needs_input', 'queued']);
});

test('a structured blocked delivery error keeps its human-readable message out of raw JSON', async () => {
  const f = fixture({ send: () => rejected('stderr', { kind: 'blocked', message: 'Permission is required', hint: 'Answer in the terminal' }) });
  f.runner.tick(f.cx); await f.flush();
  assert.equal(f.counts().sends, 1); assert.equal(f.runner.get(f.run.id).steps[0].status, 'needs_input');
  assert.doesNotMatch(f.runner.get(f.run.id).steps[0].detail, /\{"error"/);
});

for (const [label, response] of [
  ['settle refusal without its zero-input guarantee', unsettled({ hint: undefined })],
  ['settle refusal that names another terminal', unsettled({ message: 't2 is still starting: its output has not settled' })],
  ['a different unavailable send', unsettled({ message: 'Connection was interrupted' })],
  ['unverified startup advice', unsettled({ hint: 'check the terminal, then retry' })],
  ['missing zero-input guarantee', rejected('stderr', { hint: undefined })],
  ['different error kind', rejected('stderr', { kind: 'delivery_failed' })],
  ['ambiguous hint', rejected('stderr', { hint: 'prompt may have been typed' })],
  ['plain-text lookalike', { code: 10, stdout: '', stderr: 'status_mismatch: nothing was typed' }]
]) test(`${label} never causes an automatic resend`, async () => {
  const f = fixture({ send: () => response });
  f.runner.tick(f.cx); await f.flush();
  assert.deepEqual(f.counts(), { waits: 1, sends: 1, tabs: 1 });
  assert.equal(f.runner.get(f.run.id).steps[0].status, 'failed');
});

test('a delivery error that only mentions "blocked" fails the step instead of waiting for input', async () => {
  const f = fixture({ send: () => rejected('stderr', { kind: 'delivery_failed', message: 'Outbound connection blocked by the proxy', hint: 'Inspect the terminal' }) });
  f.runner.tick(f.cx); await f.flush();
  assert.equal(f.counts().sends, 1);
  assert.equal(f.runner.get(f.run.id).steps[0].status, 'failed');
  assert.match(f.runner.get(f.run.id).steps[0].detail, /^Outbound connection blocked by the proxy\n/);
});

test('a lost send response is treated as ambiguous even if its exception text looks retryable', async () => {
  const f = fixture({ send: () => { throw new Error('status_mismatch: nothing was typed; connection timed out'); } });
  f.runner.tick(f.cx); await f.flush();
  assert.equal(f.counts().sends, 1); assert.equal(f.runner.get(f.run.id).steps[0].status, 'failed');
});

test('structured stderr errors are displayed as their message when retry is unsafe', async () => {
  const f = fixture({ send: () => rejected('stderr', { kind: 'delivery_failed', message: 'Connection was interrupted', hint: 'Inspect the terminal' }) });
  f.runner.tick(f.cx); await f.flush();
  assert.match(f.runner.get(f.run.id).steps[0].detail, /^Connection was interrupted\n/);
  assert.doesNotMatch(f.runner.get(f.run.id).steps[0].detail, /kind|hint|\{"error"/);
});

test('cancellation while readiness is being retried stops the original tab and sends nothing more', async () => {
  let release, entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  const pendingWait = new Promise(resolve => { release = resolve; });
  const f = fixture({ wait: count => { if (count === 2) { entered(); return pendingWait; } return ready(); }, send: () => rejected() });
  f.runner.tick(f.cx); await waiting;
  f.runner.cancel(f.run.id, f.cx); await f.pending.at(-1);
  release(ready()); await f.flush();
  assert.deepEqual(f.runner.get(f.run.id).steps.map(s => s.status), ['cancelled', 'cancelled']);
  assert.equal(f.counts().sends, 1); assert.equal(f.records.get('t1').state, 'finished');
});

for (const change of ['deletion', 'owner', 'attempt']) test(`${change} during readiness retry invalidates the old delivery callback`, async () => {
  let f;
  f = fixture({ wait: count => {
    if (count === 2) {
      if (change === 'deletion') { state.set(DELETIONS, { [f.run.workflow]: { state: 'running' } }); f.runner.update(f.run.id, null, { deleting: true, cancelled: true }); }
      if (change === 'owner') f.runner.update(f.run.id, null, { owner: 'replacement' });
      if (change === 'attempt') f.runner.update(f.run.id, 'a', { attempt: 1, status: 'queued', detail: 'New attempt owns this step' });
    }
    return ready();
  }, send: () => rejected() });
  f.runner.tick(f.cx); await f.flush();
  assert.equal(f.counts().sends, 1); assert.equal(f.counts().tabs, 1);
  const latest = f.runner.get(f.run.id).steps[0];
  if (change === 'attempt') { assert.equal(latest.status, 'queued'); assert.equal(latest.detail, 'New attempt owns this step'); }
  else assert.equal(latest.status, 'submitting');
});

test('the original step budget takes precedence over another delivery retry', async t => {
  let now = 100000, timedOut = 0;
  t.mock.method(Date, 'now', () => now);
  const short = { ...definition, steps: definition.steps.map(s => ({ ...s, timeout: 1 })) };
  const f = fixture({ wait: count => { if (count === 2) now += 61000; return ready(); }, send: () => rejected() }, short);
  t.mock.method(f.runner, 'beginTimeout', (id, sid) => { timedOut++; f.runner.update(id, sid, { status: 'timing_out' }); });
  f.runner.tick(f.cx); await f.flush();
  assert.equal(timedOut, 1); assert.equal(f.counts().sends, 1);
  assert.deepEqual(f.runner.get(f.run.id).steps.map(s => s.status), ['timing_out', 'queued']);
});

test('a startup done transition cannot complete the step before its own submitted turn advances', async () => {
  const f = fixture({ wait: count => ready(count === 1 ? 'done' : 'idle', count > 2 ? 10 : 9), send: count => count === 1 ? rejected() : result({ turn: 9, wait: { ended: true, reason: 'status', status: 'idle', turn: 9 } }) });
  f.runner.tick(f.cx); await f.flush();
  assert.deepEqual(f.runner.get(f.run.id).steps.map(s => s.status), ['running', 'queued']);
  assert.equal(f.counts().tabs, 1); assert.equal(f.runner.get(f.run.id).steps[0].submittedTurn, 9);
  f.runner.tick(f.cx);
  await f.flush();
  assert.equal(f.runner.get(f.run.id).steps[0].status, 'complete');
});

test('a successful-looking send without a turn is ambiguous and is never resent', async () => {
  const f = fixture({ send: () => result({ wait: { ended: true, reason: 'status', status: 'done', turn: 2 } }) });
  f.runner.tick(f.cx); await f.flush();
  assert.equal(f.counts().sends, 1); assert.equal(f.runner.get(f.run.id).steps[0].status, 'failed');
  assert.match(f.runner.get(f.run.id).steps[0].detail, /did not confirm prompt delivery/);
});
