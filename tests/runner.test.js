import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { dirname } from 'node:path';
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'herdr') return { url: new URL('./herdr-stub.js', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
const { reset, state, setMachines, saveAgentResult, sentPrompt } = await import('./herdr-stub.js');
const { Runner, RUNS, LIBRARY, DRAFT, DELETIONS } = await import('../mods/herdr-workflows/runner.js');
const { reorderSteps } = await import('../mods/herdr-workflows/graph.js');
const { resultFileLocation } = await import('../mods/herdr-workflows/result-file.js');
const agents = [{ key: 'codex', name: 'Codex', installed: true, run: ['codex'], modelFlag: '--model' }];
const w = { id: 'wf', name: 'test', steps: ['a', 'b'].map((id, i) => ({ id, name: id, agent: 'codex', model: i ? 'second' : 'first', prompt: 'ONLY ' + id, timeout: 1, upstream: i ? ['a'] : [], upstreamContext: 'off' })) };
const result = x => ({ code: 0, stdout: JSON.stringify(x), stderr: '' });
function context() {
  const pending = [];
  const cx = { notify() {}, spawn(fn) { pending.push(fn(cx)); } };
  return { cx, pending, async flush() { while (pending.length) await Promise.all(pending.splice(0)); } };
}
test('runner waits for readiness, captures a Claude step, and launches its Codex dependent once', async () => {
  const calls = [], outputs = new Map(); let tab = 0;
  reset(async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'herdr-app') return result({ tab: 'tab' + ++tab, terminal: 't' + tab });
    if (cmd === 'sh') return result({});
    if (args[0] === 'label') return result({});
    if (args[0] === 'wait') return result({ ended: true, reason: 'status', status: 'idle', turn: 1 });
    if (args[0] === 'read') return { code: 0, stdout: outputs.get(args.at(-1)) ?? '', stderr: '' };
    if (args[0] === 'send') {
      const tag = args.at(-1).match(/^Handoff tag: ("[^\n]+")$/m);
      if (tag) outputs.set(args.at(-2), saveAgentResult(args.at(-1), 'Task completed.'));
      return result({ turn: 1, wait: { ended: true, reason: 'status', status: 'done', turn: 2 } });
    }
    throw new Error('Unexpected call');
  });
  const workflow = { ...w, steps: [{ ...w.steps[0], agent: 'claude' }, w.steps[1]] };
  const claude = { key: 'claude', name: 'Claude Code', installed: true, run: ['team-claude', '--permission-mode', 'default'], modelFlag: '--model' };
  const programs = [...agents, claude];
  const r = new Runner(), { cx, flush } = context(), run = r.start(workflow, programs);
  assert.throws(() => r.start(workflow, programs), /already running/);
  r.tick(cx); r.tick(cx); await flush();
  assert.equal(tab, 1); assert.equal(r.get(run.id).steps[0].status, 'complete');
  const firstLaunch = JSON.parse(calls.find(x => x[0] === 'herdr-app')[3]);
  const firstLocation = resultFileLocation(run, run.steps[0]);
  assert.deepEqual(firstLaunch.argv.slice(0, -1), [...claude.run, '--model', 'first', '--settings']);
  assert.deepEqual(JSON.parse(firstLaunch.argv.at(-1)), {
    permissions: { additionalDirectories: [dirname(firstLocation.path)] },
  });
  assert.equal(r.get(run.id).steps[0].handoff.resultSource.path, firstLocation.path);
  const firstSend = calls.find(x => x[1] === 'send');
  assert.equal(firstSend.at(-2), 't1');
  assert.equal(firstSend.at(-1), sentPrompt(r.get(run.id).steps[0].terminal));
  assert.match(firstSend.at(-1), /## Your task\n\nONLY a(?:\n|$)/);
  assert.ok(calls.findIndex(x => x[1] === 'wait') < calls.findIndex(x => x[1] === 'send'));
  r.tick(cx); r.tick(cx); await flush(); r.tick(cx); await flush();
  assert.equal(tab, 2); assert.equal(r.get(run.id).steps[1].status, 'complete');
  const secondLaunch = JSON.parse(calls.filter(x => x[0] === 'herdr-app')[1][3]);
  assert.equal(secondLaunch.folder, '/worktree'); assert.equal(secondLaunch.space, 'space');
  const location = resultFileLocation(run, run.steps[1]);
  assert.deepEqual(secondLaunch.argv, ['codex', '--no-daemon', '--model', 'second', '--add-dir', dirname(location.path)]);
});
test('blocked startup never submits a prompt or launches B; cancel kills only its terminal', async () => {
  const calls = []; let stopped = false;
  reset(async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'herdr-app') return result({ tab: 'tab1', terminal: 't1' });
    if (args[0] === 'wait') return result({ ended: true, reason: 'status', status: 'blocked', turn: 1 });
    if (args[0] === 'ls') return result({ terminals: [{ address: 't1', state: stopped ? 'finished' : 'live' }] });
    if (args[0] === 'get') return result({ address: 't1', state: stopped ? 'finished' : 'live' });
    if (args[0] === 'kill') stopped = true;
    return result({});
  });
  const r = new Runner(), { cx, flush } = context(), run = r.start(w, agents);
  r.tick(cx); await flush(); r.tick(cx); await flush();
  assert.deepEqual(r.get(run.id).steps.map(s => s.status), ['needs_input', 'queued']);
  assert.equal(calls.filter(x => x[1] === 'send').length, 0);
  assert.equal(calls.filter(x => x[0] === 'herdr-app').length, 1);
  r.cancel(run.id, cx); await flush();
  assert.deepEqual(r.get(run.id).steps.map(s => s.status), ['cancelled', 'cancelled']);
  assert.deepEqual(calls.filter(x => x[1] === 'kill'), [['hc', 'kill', 't1']]);
});
test('two visible copies cannot launch the same queued step', async () => {
  let launches = 0;
  reset(async (cmd, args) => {
    if (cmd === 'herdr-app') { launches++; return result({ tab: 'tab1', terminal: 't1' }); }
    if (args[0] === 'wait') return result({ ended: true, reason: 'status', status: 'blocked', turn: 1 });
    return result({});
  });
  const a = new Runner(), b = new Runner(), { cx, flush } = context();
  a.start(w, agents); a.tick(cx); b.tick(cx); await flush();
  assert.equal(launches, 1);
});
test('Cancel kills a session while the readiness wait is still pending', async () => {
  let release, signalBoot, signalKill, stopped = false;
  const boot = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { signalBoot = resolve; });
  const killed = new Promise(resolve => { signalKill = resolve; });
  reset(async (cmd, args) => {
    if (cmd === 'herdr-app') return result({ tab: 'tab1', terminal: 't1' });
    if (args[0] === 'wait') { signalBoot(); return boot; }
    if (args[0] === 'ls') return result({ terminals: [{ address: 't1', state: stopped ? 'finished' : 'live' }] });
    if (args[0] === 'get') return result({ address: 't1', state: stopped ? 'finished' : 'live' });
    if (args[0] === 'kill') { stopped = true; signalKill(); }
    if (args[0] === 'send') assert.fail('Cancelled startup must never submit a prompt');
    return result({});
  });
  const r = new Runner(), { cx, flush } = context(), run = r.start(w, agents);
  r.tick(cx); await entered; r.cancel(run.id, cx); await killed;
  release(result({ ended: true, reason: 'exit', turn: 0 })); await flush();
  assert.deepEqual(r.get(run.id).steps.map(s => s.status), ['cancelled', 'cancelled']);
});
test('retrying a legacy timeout stops its previous terminal before creating a fresh attempt', async () => {
  const calls = []; let stopped = false;
  reset(async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (args[0] === 'ls') return result({ terminals: [{ address: 'old', state: stopped ? 'finished' : 'live' }] });
    if (args[0] === 'get') return result({ address: 'old', state: stopped ? 'finished' : 'live' });
    if (args[0] === 'kill') stopped = true;
    return result({});
  });
  const r = new Runner(), { cx, flush } = context(), run = r.start(w, agents);
  r.update(run.id, 'a', { status: 'timeout', terminal: 'old', submittedTurn: 1, launched: Date.now() - 120000 });
  assert.deepEqual(r.get(run.id).steps.map(s => s.status), ['timeout', 'queued']);
  r.retry(run.id, 'a', cx); r.retry(run.id, 'a', cx); await flush();
  const a = r.get(run.id).steps[0];
  assert.equal(a.status, 'queued'); assert.equal(a.attempt, 1); assert.equal(a.terminal, null);
  assert.deepEqual(calls.filter(call => call[1] === 'kill'), [['hc', 'kill', 'old']]);
});
test('a timed-out final step prevents another Run until the old run is cancelled', () => {
  reset(async () => result({}));
  const r = new Runner(), single = { ...w, steps: [w.steps[0]] }, run = r.start(single, agents);
  r.update(run.id, 'a', { status: 'timeout' });
  assert.throws(() => r.start(single, agents), /unfinished run/);
  r.update(run.id, null, { cancelled: true });
  assert.ok(r.start(single, agents));
});

function fakeCore() {
  const records = new Map(), calls = [];
  const fail = text => ({ code: 1, stdout: '', stderr: text });
  let rejectKill = false;
  return { records, calls, rejectKill: value => { rejectKill = value; }, handle: async (cmd, args) => {
    calls.push([cmd, ...args]); if (cmd === 'sh') return result({ removed: 0 }); assert.equal(cmd, 'hc');
    if (args[0] === 'ls') {
      if (!args.includes('--label')) return result({ terminals: [...records.values()] });
      const query = args[args.indexOf('--label') + 1], split = query.indexOf('='), key = query.slice(0, split), value = query.slice(split + 1);
      return result({ terminals: [...records.values()].filter(t => t.labels?.[key] === value).map(t => ({ address: t.address, state: t.state })) });
    }
    const t = records.get(args[1]);
    if (!t) return fail('not_found: no such terminal');
    if (args[0] === 'get') return result(t);
    if (args[0] === 'label') { for (const pair of args.slice(2)) { const i = pair.indexOf('='); t.labels[pair.slice(0, i)] = pair.slice(i + 1); } return result({}); }
    if (args[0] === 'kill') {
      if (rejectKill) return fail('machine unavailable');
      t.state = 'finished'; for (const child of records.values()) if (child.parent === t.address) child.state = 'finished'; return result({});
    }
    if (args[0] === 'rm') { assert.equal(t.state, 'finished'); records.delete(t.address); return result(null); }
    assert.fail('Unexpected command: ' + args.join(' '));
  } };
}
const terminal = (address, labels, extra = {}) => ({ address, labels, state: 'live', created_ms: 100, ...extra });

test('Delete removes completed and active agents, retired retries, descendants and history, while preserving other workflows', async () => {
  const core = fakeCore(); reset(core.handle);
  state.set(LIBRARY, [w, { ...w, id: 'other' }]); state.set(DRAFT, w);
  const r = new Runner(), { cx, flush } = context(), first = r.start(w, agents);
  r.update(first.id, 'a', { status: 'complete', terminal: 'old-a' }); r.update(first.id, 'b', { status: 'complete', terminal: 'old-b' });
  const second = r.start(w, agents);
  r.update(second.id, 'a', { status: 'running', terminal: 'live-a' });
  core.records.set('old-a', terminal('old-a', { 'herdr-workflows.run': first.id }, { state: 'finished' }));
  core.records.set('old-b', terminal('old-b', { 'herdr-workflows.run': first.id }, { state: 'finished' }));
  core.records.set('retry-retired', terminal('retry-retired', { 'herdr-workflows.run': first.id }, { state: 'finished' }));
  core.records.set('live-a', terminal('live-a', { 'herdr-workflows.workflow': w.id, 'herdr-workflows.run': second.id }));
  const child = terminal('child', {}, { parent: 'live-a' }); core.records.set('child', child); // A headless helper absent from the desktop snapshot.
  core.records.set('unrelated', terminal('unrelated', { 'herdr-workflows.workflow': 'other' }));
  r.deleteWorkflow(w.id, cx); r.deleteWorkflow(w.id, cx);
  assert.ok(r.all().every(run => run.cancelled));
  assert.equal(r.get(second.id).steps[1].status, 'cancelled');
  assert.throws(() => r.start(w, agents), /being deleted/);
  await flush();
  assert.deepEqual([...core.records.keys()], ['unrelated']);
  assert.deepEqual(state.get(LIBRARY).map(w => w.id), ['other']); assert.equal(state.get(DRAFT), null);
  assert.equal(r.all().length, 0); assert.equal(r.deletion(w.id).state, 'complete');
  assert.equal(core.calls.filter(c => c[1] === 'rm').length, 5);
  r.save(first); assert.equal(r.all().length, 0, 'a stale callback cannot resurrect deleted history');
});

test('Delete retains the definition when cleanup fails and Retry delete finishes cleanup', async () => {
  const core = fakeCore(); reset(core.handle); core.rejectKill(true); state.set(LIBRARY, [w]);
  const r = new Runner(), { cx, flush } = context(), run = r.start(w, agents);
  r.update(run.id, 'a', { status: 'running', terminal: 'a' });
  core.records.set('a', terminal('a', { 'herdr-workflows.run': run.id }));
  r.deleteWorkflow(w.id, cx); await flush();
  assert.equal(r.deletion(w.id).state, 'failed'); assert.match(r.deletion(w.id).error, /Retry delete/);
  assert.equal(state.get(LIBRARY)[0].id, w.id); assert.equal(core.records.size, 1);
  core.rejectKill(false); r.deleteWorkflow(w.id, cx); await flush();
  assert.equal(r.deletion(w.id).state, 'complete'); assert.equal(core.records.size, 0); assert.deepEqual(state.get(LIBRARY), []);
});

test('Delete waits for an in-flight launch, removes its late agent and never submits or starts a dependent', async () => {
  const core = fakeCore(); let release, signalLaunch;
  const launched = new Promise(resolve => { signalLaunch = resolve; });
  const tab = new Promise(resolve => { release = resolve; });
  reset(async (cmd, args) => { if (cmd === 'herdr-app') { signalLaunch(); return tab; } return core.handle(cmd, args); });
  state.set(LIBRARY, [w]);
  const r = new Runner(), ctx = context(), run = r.start(w, agents);
  r.tick(ctx.cx); await launched; r.deleteWorkflow(w.id, ctx.cx);
  await ctx.pending[1];
  assert.equal(r.deletion(w.id).state, 'queued'); assert.equal(state.get(LIBRARY).length, 1);
  core.records.set('late', terminal('late', {})); release(result({ tab: 'late-tab', terminal: 'late' })); await ctx.flush();
  r.tick(ctx.cx); await ctx.flush();
  assert.equal(r.deletion(w.id).state, 'complete'); assert.equal(core.records.size, 0);
  assert.equal(core.calls.filter(c => c[1] === 'send').length, 0);
  assert.equal(r.get(run.id), undefined);
});

test('deletion during result preparation completes without waiting for a nonexistent tab', async () => {
  const core = fakeCore(); let entered, release;
  const preparing = new Promise(resolve => { entered = resolve; });
  reset(async (cmd, args) => {
    if (args.includes('herdr-prepare-result')) { entered(); return new Promise(resolve => { release = () => resolve(result({})); }); }
    assert.notEqual(cmd, 'herdr-app');
    return core.handle(cmd, args);
  });
  const runner = new Runner(), ctx = context(), run = runner.start(w, agents);
  runner.tick(ctx.cx); await preparing;
  runner.deleteWorkflow(w.id, ctx.cx);
  await ctx.pending.at(-1);
  assert.equal(runner.get(run.id).steps[0].status, 'cancelled');
  release(); await ctx.flush();
  runner.tick(ctx.cx); await ctx.flush();
  assert.equal(runner.deletion(w.id).state, 'complete');
});

test('time queued behind a sibling tab does not consume the step timeout', async t => {
  let now = 100000, entered, release;
  t.mock.method(Date, 'now', () => now);
  const opening = new Promise(resolve => { entered = resolve; });
  const tabs = [];
  reset(async (cmd, args) => {
    if (cmd === 'herdr-app') {
      const id = 'tab' + (tabs.length + 1); tabs.push(id);
      if (tabs.length === 1) { entered(); await new Promise(resolve => { release = resolve; }); }
      return result({ tab: id, terminal: id });
    }
    if (args[0] === 'wait') return result({ ended: true, reason: 'status', status: 'blocked', turn: 1 });
    return result({});
  });
  const definition = structuredClone(w);
  definition.steps[0].timeout = 10;
  definition.steps[1].upstream = [];
  const runner = new Runner(), ctx = context(), run = runner.start(definition, agents);
  runner.tick(ctx.cx); await opening;
  now += 65000; runner.tick(ctx.cx);
  assert.equal(runner.get(run.id).steps[1].launched, null);
  release(); await ctx.flush();
  const steps = runner.get(run.id).steps;
  assert.deepEqual(tabs, ['tab1', 'tab2']);
  assert.deepEqual(steps.map(step => step.status), ['needs_input', 'needs_input']);
  assert.equal(steps[1].launched, now);
});

test('Delete finds agents from pruned run history through the ownership index', async () => {
  const core = fakeCore(); reset(core.handle); state.set(LIBRARY, [w]);
  const r = new Runner(), { cx, flush } = context(), run = r.start(w, agents);
  core.records.set('retained', terminal('retained', { 'herdr-workflows.run': run.id }, { state: 'finished' }));
  state.set(RUNS, []); r.deleteWorkflow(w.id, cx); await flush();
  assert.equal(core.records.size, 0); assert.equal(r.deletion(w.id).state, 'complete');
});

test('Delete fails safely for an offline machine and can resume with qualified remote addresses', async () => {
  const core = fakeCore(); reset(core.handle); state.set(LIBRARY, [w]);
  const r = new Runner(), { cx, flush } = context(), run = r.start(w, agents);
  r.update(run.id, null, { machine: 'vps' }); r.update(run.id, 'a', { status: 'running', terminal: 'vps/t1' });
  core.records.set('vps/t1', terminal('vps/t1', { 'herdr-workflows.run': run.id }));
  core.records.set('t1', terminal('t1', { 'herdr-workflows.workflow': 'other' }));
  r.deleteWorkflow(w.id, cx); await flush();
  assert.equal(r.deletion(w.id).state, 'failed'); assert.match(r.deletion(w.id).error, /offline/);
  assert.equal(core.calls.length, 0); assert.equal(state.get(LIBRARY).length, 1);
  setMachines([{ name: 'vps', layout: 'ready' }]); r.deleteWorkflow(w.id, cx); await flush();
  assert.deepEqual([...core.records.keys()], ['t1']); assert.equal(r.deletion(w.id).state, 'complete');
});

test('Delete refuses to remove a terminal whose ownership no longer matches', async () => {
  const core = fakeCore(); reset(core.handle); state.set(LIBRARY, [w]);
  const r = new Runner(), { cx, flush } = context(), run = r.start(w, agents);
  r.update(run.id, 'a', { status: 'failed', terminal: 'someone-else' });
  core.records.set('someone-else', terminal('someone-else', { 'herdr-workflows.workflow': 'other' }));
  r.deleteWorkflow(w.id, cx); await flush();
  assert.equal(r.deletion(w.id).state, 'failed'); assert.match(r.deletion(w.id).error, /left untouched/);
  assert.ok(core.records.has('someone-else')); assert.equal(core.calls.filter(c => ['kill', 'rm'].includes(c[1])).length, 0);
});

test('Delete retains the workflow when a timed-out spawn could still create an unidentified agent', async () => {
  const core = fakeCore(); reset(core.handle); state.set(LIBRARY, [w]);
  const r = new Runner(), { cx, flush } = context(), run = r.start(w, agents);
  r.update(run.id, 'a', { status: 'failed', launchUnresolved: true, launched: Date.now() - 120000 });
  r.deleteWorkflow(w.id, cx); await flush();
  assert.equal(r.deletion(w.id).state, 'failed'); assert.match(r.deletion(w.id).error, /unresolved/);
  assert.equal(state.get(LIBRARY).length, 1);
});

test('each step snapshots its own speed/effort and launches with those exact arguments', async () => {
  const launches = [];
  reset(async (cmd, args) => {
    if (cmd === 'herdr-app') { launches.push(JSON.parse(args[2])); return result({ tab: 'tab' + launches.length, terminal: 't' + launches.length }); }
    if (cmd === 'python3') {
      const { prompt } = JSON.parse(args[2]), tag = JSON.parse(/^Handoff tag: ("[^\n]+")$/m.exec(prompt)[1]);
      return result({ state: 'captured', text: `HERDR_HANDOFF_BEGIN_${tag}\nTask completed.\nHERDR_HANDOFF_END_${tag}`, path: '/session.jsonl' });
    }
    if (args[0] === 'wait') return result({ ended: true, reason: 'status', status: 'idle', turn: 1 });
    if (args[0] === 'send') { saveAgentResult(args.at(-1), 'Task completed.'); return result({ turn: 1, wait: { ended: true, reason: 'status', status: 'done', turn: 2 } }); }
    return result({});
  });
  const capability = { ...agents[0], executionKind: 'codex', fastFeature: true, models: [{ id: 'first', reasoningLevels: [{ id: 'low' }], speeds: [{ id: 'priority', name: 'Fast' }] }, { id: 'second', reasoningLevels: [{ id: 'high' }], speeds: [] }] };
  const definition = structuredClone(w);
  Object.assign(definition.steps[0], { speed: 'priority', reasoningEffort: 'low' });
  Object.assign(definition.steps[1], { speed: 'default', reasoningEffort: 'high' });
  const r = new Runner(), { cx, flush } = context(), run = r.start(definition, [capability]);
  definition.steps[0].reasoningEffort = 'high';
  assert.equal(r.get(run.id).steps[0].reasoningEffort, 'low');
  r.tick(cx); await flush(); r.tick(cx); await flush();
  assert.deepEqual(launches[0].argv.slice(-8, -2), ['--config', 'service_tier="priority"', '--config', 'features.fast_mode=true', '--config', 'model_reasoning_effort="low"']);
  assert.deepEqual(launches[1].argv.slice(-6, -2), ['--config', 'service_tier="default"', '--config', 'model_reasoning_effort="high"']);
  assert.deepEqual(r.get(run.id).steps.map(s => s.status), ['complete', 'complete']);
});

test('reordering the editor preserves an existing run and applies to the next run', () => {
  reset(async () => result({}));
  const definition = structuredClone(w), runner = new Runner(), first = runner.start(definition, agents);
  definition.steps = reorderSteps(definition.steps, 'b', 0);
  assert.deepEqual(runner.get(first.id).steps.map(s => [s.id, s.upstream]), [['a', []], ['b', ['a']]]);
  runner.update(first.id, 'a', { status: 'complete' }); runner.update(first.id, 'b', { status: 'complete' });
  const next = runner.start(definition, agents);
  assert.deepEqual(next.steps.map(s => [s.id, s.upstream]), [['b', []], ['a', ['b']]]);
  assert.equal(next.steps[0].prompt, 'ONLY b'); assert.equal(next.steps[0].model, 'second');
});

test('a failed branch pauses new launches and other active branches still save their results', async () => {
  const { cx, flush } = context(), runner = new Runner(), otherWindow = new Runner();
  let launches = 0, waited = [];
  reset(async (cmd, args) => {
    if (cmd === 'sh') return result({});
    if (cmd === 'herdr-app') { launches++; return result({ terminal: 'extra', tab: 'tab' }); }
    if (args[0] === 'wait') {
      waited.push(args[1]);
      return result({ ended: true, reason: 'status', status: 'done', turn: 2 });
    }
    throw new Error('Unexpected ' + cmd + ' ' + args[0]);
  });
  const definition = { ...w, steps: ['failed', 'left', 'right', 'queued'].map(id => ({ ...w.steps[0], id, upstream: [] })) };
  const run = runner.start(definition, agents);
  runner.update(run.id, 'failed', { status: 'failed', agentExitedAt: Date.now() });
  for (const id of ['left', 'right']) {
    runner.update(run.id, id, { status: 'running', terminal: id, launched: Date.now(), submittedTurn: 1 });
    const location = resultFileLocation(run, run.steps.find(step => step.id === id));
    saveAgentResult('Result file: ' + JSON.stringify(location.path) + '\nHandoff tag: ' + JSON.stringify(location.tag), id + ' evidence');
  }
  runner.tick(cx); otherWindow.tick(cx); runner.tick(cx); await flush();
  assert.deepEqual(runner.get(run.id).steps.map(step => step.status), ['failed', 'complete', 'complete', 'queued']);
  assert.equal(launches, 0);
  assert.deepEqual(waited.sort(), ['left', 'right']);
});
