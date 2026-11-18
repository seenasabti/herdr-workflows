import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'herdr') return { url: new URL('./herdr-stub.js', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
const { reset, setTerminals } = await import('./herdr-stub.js');
const { Runner } = await import('../mods/herdr-workflows/runner.js');
const agents = [{ key: 'codex', name: 'Codex', installed: true, run: ['codex'], modelFlag: '--model' }];
const definition = { id: 'cancel-workflow', name: 'Cancel check', steps: ['a', 'b'].map((id, i) => ({ id, name: id, agent: 'codex', model: '', prompt: `TASK ${id}`, upstream: i ? ['a'] : [], upstreamContext: 'off', timeout: 30 })) };
const result = value => ({ code: 0, stdout: JSON.stringify(value), stderr: '' });
function context() {
  const pending = [], cx = { notify() {}, spawn(fn) { pending.push(fn(cx)); } };
  return { cx, pending, async flush() { while (pending.length) await Promise.all(pending.splice(0)); } };
}
function core() {
  const records = new Map(), calls = [];
  const api = { records, calls, failList: false, failKill: null, onKill: null, holdLaunch: null, noStop: false };
  api.handle = async (command, args, options) => {
    calls.push({ command, args, options });
    if (command === 'sh') return result({});
    if (command === 'herdr-app') { api.launchEntered?.(); return api.holdLaunch; }
    assert.equal(command, 'hc');
    if (args[0] === 'ls') {
      if (api.failList) throw new Error('discovery offline');
      return result({ terminals: [...records.values()].filter(t => !options.on || t.address.startsWith(options.on + '/')).map(t => options.on ? { ...t, address: t.address.replace(options.on + '/', '') } : t) });
    }
    const record = records.get(args[1]);
    if (!record) throw new Error('not_found: no such terminal');
    if (args[0] === 'get') return result(record);
    if (args[0] === 'label') {
      record.labels ??= {};
      for (const pair of args.slice(2)) { const i = pair.indexOf('='); record.labels[pair.slice(0, i)] = pair.slice(i + 1); }
      return result({});
    }
    if (args[0] === 'kill') {
      if (api.failKill === args[1]) throw new Error('stop offline');
      await api.onKill?.(record);
      if (!api.noStop) record.state = 'finished';
      return result({});
    }
    assert.fail('Unexpected Core command ' + args.join(' '));
  };
  return api;
}
function started(api, extra = {}) {
  reset(api.handle);
  const runner = new Runner(), run = runner.start(definition, agents), ctx = context();
  runner.update(run.id, 'a', { status: 'running', terminal: 'root', launched: Date.now(), submittedTurn: 1, ...extra });
  api.records.set('root', { address: 'root', state: 'live', labels: { 'herdr-workflows.run': run.id }, created_ms: 1 });
  return { runner, run, ...ctx };
}
const child = (address, parent, created_ms = 2) => ({ address, parent, state: 'live', created_ms });

test('Cancel stops headless descendants and grandchildren while preserving unrelated agents', async () => {
  const api = core(), { runner, run, cx, flush } = started(api);
  api.records.set('child', child('child', 'root'));
  api.records.set('grandchild', child('grandchild', 'child', 3));
  api.records.set('other', child('other', 'unrelated'));
  runner.cancel(run.id, cx); await flush();
  assert.deepEqual(runner.get(run.id).steps.map(s => s.status), ['cancelled', 'cancelled']);
  assert.equal(runner.get(run.id).cancelError, null);
  for (const name of ['root', 'child', 'grandchild']) assert.equal(api.records.get(name).state, 'finished');
  assert.equal(api.records.get('other').state, 'live');
});

test('Retry discovers surviving descendants even when the old root no longer exists', async () => {
  const api = core(), { runner, run, cx, flush } = started(api, { status: 'failed' });
  api.records.delete('root'); api.records.set('child', child('child', 'root'));
  api.records.set('grandchild', child('grandchild', 'child', 3));
  runner.retry(run.id, 'a', cx); await flush();
  assert.equal(runner.get(run.id).steps[0].status, 'queued');
  assert.equal(runner.get(run.id).steps[0].attempt, 1);
  assert.equal(api.records.get('child').state, 'finished');
  assert.equal(api.records.get('grandchild').state, 'finished');
});

test('remote Core discovery qualifies bare terminal and parent IDs on the correct machine', async () => {
  const api = core(), { runner, run, cx, flush } = started(api, { terminal: 'box/root' });
  const root = api.records.get('root'); api.records.delete('root'); api.records.set('box/root', { ...root, address: 'box/root' });
  api.records.set('box/child', child('box/child', 'root'));
  api.records.set('box/grandchild', child('box/grandchild', 'child', 3));
  const other = child('other/root', 'root'); api.records.set('other/root', other); setTerminals([other]);
  runner.cancel(run.id, cx); await flush();
  assert.equal(runner.get(run.id).cancelError, null);
  for (const id of ['box/root', 'box/child', 'box/grandchild']) assert.equal(api.records.get(id).state, 'finished');
  assert.equal(api.records.get('other/root').state, 'live');
  assert.ok(api.calls.filter(c => c.args[0] === 'ls').every(c => c.options.on === 'box'));
});

test('failed discovery stops known agents but does not claim cancellation succeeded', async () => {
  const api = core(), { runner, run, cx, flush } = started(api);
  const known = child('known', 'root'); api.records.set('known', known); setTerminals([known]);
  api.failList = true; runner.cancel(run.id, cx); await flush();
  assert.equal(api.records.get('root').state, 'finished'); assert.equal(api.records.get('known').state, 'finished');
  assert.equal(runner.get(run.id).steps[0].status, 'cancelling');
  assert.match(runner.get(run.id).cancelError, /discovery offline/);
  api.failList = false; runner.cancel(run.id, cx); await flush();
  assert.equal(runner.get(run.id).steps[0].status, 'cancelled'); assert.equal(runner.get(run.id).cancelError, null);
});

test('failed descendant shutdown prevents Retry and preserves targets for another attempt', async () => {
  const api = core(), { runner, run, cx, flush } = started(api, { status: 'failed' });
  api.records.set('child', child('child', 'root')); api.failKill = 'child';
  runner.retry(run.id, 'a', cx); await flush();
  assert.equal(runner.get(run.id).steps[0].status, 'failed'); assert.equal(runner.get(run.id).steps[0].attempt, 0);
  assert.match(runner.get(run.id).steps[0].detail, /stop offline/);
  assert.ok(runner.get(run.id).steps[0].stopTargets.some(t => t.address === 'child'));
  api.records.delete('root'); api.failKill = null;
  runner.retry(run.id, 'a', cx); await flush();
  assert.equal(api.records.get('child').state, 'finished'); assert.equal(runner.get(run.id).steps[0].attempt, 1);
});

test('a reassigned root is left untouched along with its descendants', async () => {
  const api = core(), { runner, run, cx, flush } = started(api, { status: 'failed' });
  api.records.get('root').labels['herdr-workflows.run'] = 'other-run'; api.records.set('child', child('child', 'root'));
  runner.retry(run.id, 'a', cx); await flush();
  assert.equal(api.calls.filter(c => c.args[0] === 'kill').length, 0);
  assert.equal(runner.get(run.id).steps[0].attempt, 0); assert.match(runner.get(run.id).steps[0].detail, /no longer belongs/);
});

test('shutdown catches a child created while the root was stopping', async () => {
  const api = core(), { runner, run, cx, flush } = started(api);
  api.onKill = record => { if (record.address === 'root') api.records.set('late-child', child('late-child', 'root')); };
  runner.cancel(run.id, cx); await flush();
  assert.equal(api.records.get('late-child').state, 'finished'); assert.equal(runner.get(run.id).steps[0].status, 'cancelled');
});

test('Retry remains halted when Core acknowledges kill but the agent is still live', async () => {
  const api = core(), { runner, run, cx, flush } = started(api, { status: 'failed' });
  api.noStop = true; runner.retry(run.id, 'a', cx); await flush();
  assert.equal(runner.get(run.id).steps[0].attempt, 0); assert.match(runner.get(run.id).steps[0].detail, /still live/);
});

test('Cancel during a pending launch waits for the exact tab then stops its tree without submitting', async () => {
  const api = core(); let release, entered;
  const waiting = new Promise(resolve => { entered = resolve; }); api.launchEntered = entered;
  api.holdLaunch = new Promise(resolve => { release = resolve; }); reset(api.handle);
  const runner = new Runner(), run = runner.start(definition, agents), { cx, pending, flush } = context();
  runner.tick(cx); await waiting; runner.cancel(run.id, cx); await pending.at(-1);
  assert.equal(runner.get(run.id).steps[0].status, 'cancelling');
  api.records.set('late', { address: 'late', state: 'live', labels: {} });
  api.records.set('late-child', child('late-child', 'late'));
  release(result({ tab: 'late-tab', terminal: 'late' })); await flush();
  assert.equal(runner.get(run.id).steps[0].status, 'cancelled');
  assert.equal(api.records.get('late-child').state, 'finished');
  assert.equal(api.calls.filter(c => c.args[0] === 'send').length, 0);
});

test('Cancel while Retry is stopping an attempt cannot queue a replacement', async () => {
  const api = core(), { runner, run, cx, pending, flush } = started(api, { status: 'failed' });
  let release, entered;
  const held = new Promise(resolve => { release = resolve; }), waiting = new Promise(resolve => { entered = resolve; });
  api.onKill = async () => { entered(); await held; };
  runner.retry(run.id, 'a', cx); await waiting;
  runner.cancel(run.id, cx); release(); await flush();
  assert.equal(runner.get(run.id).steps[0].status, 'cancelled');
  assert.equal(runner.get(run.id).steps[0].attempt, 0);
  assert.equal(api.calls.filter(c => c.command === 'herdr-app').length, 0);
});

test('cancel attempts shutdown for all active branches when one terminal cannot be stopped', async () => {
  const api = core(), { runner, run, cx, flush } = started(api);
  runner.update(run.id, 'b', { upstream: [], status: 'running', terminal: 'second', launched: Date.now(), submittedTurn: 1 });
  api.records.set('second', { address: 'second', state: 'live', labels: { 'herdr-workflows.run': run.id }, created_ms: 2 });
  api.failKill = 'root';
  runner.cancel(run.id, cx); await flush();
  assert.deepEqual(runner.get(run.id).steps.map(step => step.status), ['cancelling', 'cancelled']);
  assert.equal(api.records.get('second').state, 'finished');
  assert.match(runner.get(run.id).cancelError, /stop offline/);
  api.failKill = null;
  runner.cancel(run.id, cx); await flush();
  assert.ok(runner.get(run.id).steps.every(step => step.status === 'cancelled'));
});
