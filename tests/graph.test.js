import test from 'node:test';
import assert from 'node:assert/strict';
import { validate, ordered, readySteps, completed, argvFor, isChain, reorderSteps, dependents, starterWorkflow } from '../mods/herdr-workflows/graph.js';
const s = (id, upstream = [], status = 'queued') => ({ id, name: id, prompt: 'Prompt ' + id, agent: 'codex', model: '', timeout: 30, upstream, status });

test('ready steps launch in saved priority and joins wait for every parent', () => {
  const run = { steps: [s('join', ['left', 'right']), s('right', ['root']), s('root'), s('left', ['root'])] };
  const ids = () => readySteps(run).map(step => step.id);
  assert.deepEqual(ids(), ['root']);
  run.steps[2].status = 'running'; assert.deepEqual(ids(), []);
  run.steps[2].status = 'complete'; assert.deepEqual(ids(), ['right', 'left']);
  run.steps[1].status = 'complete'; run.steps[3].status = 'running'; assert.deepEqual(ids(), []);
  run.steps[3].status = 'complete'; assert.deepEqual(ids(), ['join']);
  assert.equal(ordered(run.steps)[0].id, 'root');
});
test('blocked, failed, timed out and cancelled runs never launch dependents', () => {
  for (const status of ['needs_input', 'failed', 'saving_context', 'timing_out', 'timeout', 'submitting', 'launching', 'cancelling']) {
    assert.deepEqual(readySteps({ steps: [s('a', [], status), s('b', ['a'])] }), []);
  }
  assert.deepEqual(readySteps({ cancelled: true, steps: [s('a')] }), []);
});
test('validation rejects cycles, dangling edges, missing settings and bad timeouts', () => {
  const steps = [s('a', ['b']), s('b', ['a'])];
  assert.match(validate({ name: 'cycle', steps }).join(), /Cycle/);
  steps[0].upstream = ['missing']; steps[1].prompt = ''; steps[1].timeout = 0;
  const errors = validate({ name: '', steps }, []).join();
  for (const expected of [/name/i, /missing step/, /prompt/, /timeout/, /not installed/]) assert.match(errors, expected);
  assert.match(validate({ name: 'custom', steps: [{ ...s('a'), modelMode: 'custom', model: '' }] }).join(), /custom model ID/);
});
test('startup idle, unrelated waits, exit and blocked never count as completion', () => {
  const wait = { ended: true, reason: 'status', status: 'idle', turn: 3 };
  assert.equal(completed(wait, 3), false);
  assert.equal(completed(wait, undefined), false);
  assert.equal(completed({ ...wait, turn: 4, status: 'blocked' }, 3), false);
  assert.equal(completed({ ...wait, turn: 4, reason: 'exit' }, 3), false);
  assert.equal(completed({ ...wait, turn: 4, reason: 'message' }, 3), false);
  assert.equal(completed({ ...wait, turn: 4, ended: false }, 3), false);
  assert.equal(completed({ ...wait, turn: 4 }, 3), true);
  assert.equal(completed({ ...wait, turn: 4, status: 'done' }, 3), true);
});
test('CLI model arguments preserve fresh Codex sessions and replace default overrides', () => {
  const a = { key: 'codex', run: ['codex', '-m', 'old'] };
  assert.deepEqual(argvFor(a, 'new', { modelFlag: '--model' }), ['codex', '--no-daemon', '--model', 'new']);
  assert.deepEqual(argvFor({ ...a, run: ['codex'] }, '', {}), ['codex', '--no-daemon']);
  assert.throws(() => argvFor(a, 'custom', {}), /supported model argument/);
  assert.deepEqual(argvFor({ key: 'custom-codex', run: ['/bin/codex'] }, '', {}), ['/bin/codex', '--no-daemon']);
  assert.throws(() => argvFor({ key: 'codex', run: ['codex', 'resume', '--last'] }, '', {}), /existing session/);
});

test('reordering a chain changes its execution sequence and preserves each step’s settings', () => {
  const steps = [s('a'), { ...s('b', ['a']), speed: 'priority', reasoningEffort: 'high', model: 'custom-model' }, s('c', ['b'])];
  const original = structuredClone(steps);
  const moved = reorderSteps(steps, 'c', 0);
  assert.deepEqual(moved.map(s => [s.id, s.upstream]), [['c', []], ['a', ['c']], ['b', ['a']]]);
  assert.equal(isChain(moved), true);
  assert.equal(validate({ name: 'chain', steps: moved }).length, 0);
  assert.deepEqual(steps, original, 'the original definition is not mutated');
  const b = moved.find(s => s.id === 'b');
  assert.equal(b.prompt, original[1].prompt); assert.equal(b.model, 'custom-model');
  assert.equal(b.speed, 'priority'); assert.equal(b.reasoningEffort, 'high');
  assert.deepEqual(reorderSteps(steps, 'a', 2).map(s => s.id), ['b', 'c', 'a']);
});

test('branch reordering preserves joins and rejects moves across dependencies', () => {
  const steps = [s('root'), s('left', ['root']), s('right', ['root']), s('join', ['left', 'right'])];
  assert.equal(isChain(steps), false);
  const moved = reorderSteps(steps, 'right', 1);
  assert.deepEqual(moved.map(s => s.id), ['root', 'right', 'left', 'join']);
  for (const step of steps) assert.deepEqual(moved.find(s => s.id === step.id).upstream, step.upstream);
  assert.throws(() => reorderSteps(steps, 'join', 2), /must stay after/);
  assert.throws(() => reorderSteps(steps, 'root', 1), /must stay after/);
  assert.equal(validate({ name: 'branches', steps: moved }).length, 0);
});

test('independent step order determines priority without introducing connections', () => {
  const moved = reorderSteps([s('a'), s('b'), s('c')], 'c', 0);
  assert.deepEqual(moved.map(s => s.id), ['c', 'a', 'b']);
  assert.ok(moved.every(s => !s.upstream.length));
  assert.equal(readySteps({ steps: moved })[0].id, 'c');
});

test('display order matches sequential scheduling when a child is prioritized before another root', () => {
  const steps = [s('a'), s('child', ['a']), s('independent')];
  const displayed = ordered(steps).map(s => s.id), actual = [];
  for (let next = readySteps({ steps })[0]; next; next = readySteps({ steps })[0]) { actual.push(next.id); next.status = 'complete'; }
  assert.deepEqual(displayed, ['a', 'child', 'independent']); assert.deepEqual(displayed, actual);
});

test('reordering handles boundaries and refuses broken graphs', () => {
  const steps = [s('a'), s('b', ['a'])];
  assert.throws(() => reorderSteps(steps, 'a', -1), /already first/);
  assert.throws(() => reorderSteps(steps, 'b', 2), /already last/);
  assert.throws(() => reorderSteps(steps, 'unknown', 0), /Select a step/);
  assert.throws(() => reorderSteps([s('a', ['b']), s('b', ['a'])], 'a', 1), /Fix the workflow/);
  assert.deepEqual(reorderSteps(steps, 'a', 0), steps);
});

test('ready branches fill free slots by saved priority, including while a sibling needs input', () => {
  const steps = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => s(id));
  const join = { ...s('join', ['a', 'b']), upstreamContext: 'summary_files' };
  const run = { steps: [join, ...steps] };
  const readyIds = () => readySteps(run).map(step => step.id);
  assert.deepEqual(readyIds(), ['a', 'b', 'c', 'd']);
  ['running', 'needs_input', 'submitting', 'saving_context'].forEach((status, i) => { steps[i].status = status; });
  assert.deepEqual(readyIds(), []);
  steps[0].status = 'complete'; steps[0].handoff = { summaryStatus: 'captured' };
  assert.deepEqual(readyIds(), ['e']);
  steps[1].status = 'complete';
  assert.deepEqual(readyIds(), ['e', 'f'], 'every required parent result must exist before join');
  steps[1].handoff = { summaryStatus: 'captured' };
  assert.deepEqual(readyIds(), ['join', 'e']);
  for (const status of ['failed', 'result_missing', 'timing_out', 'timeout', 'cancelling']) {
    steps[3].status = status;
    assert.deepEqual(readyIds(), []);
  }
});

test('a wait-only parent must finish, and an explicit evidence request requires a captured result', () => {
  const audit = s('audit'), build = s('build');
  const release = { ...s('release', ['audit', 'build']), upstreamContext: 'off', upstreamRequests: { audit: 'Test names?', build: null } };
  const run = { steps: [audit, build, release] };
  audit.status = 'complete'; build.status = 'complete';
  assert.deepEqual(readySteps(run), []);
  audit.handoff = { summaryStatus: 'captured' }; build.status = 'running';
  assert.deepEqual(readySteps(run), []);
  build.status = 'complete';
  assert.deepEqual(readySteps(run), [release]);
});

test('reordering a chain keeps requests only for edges with the same endpoints', () => {
  const steps = [s('a'), s('b', ['a']), s('c', ['b']), s('d', ['c'])];
  steps[1].upstreamRequests = { a: null }; steps[2].upstreamRequests = { b: 'What failed?' }; steps[3].upstreamRequests = { c: 'Which tests?' };
  const moved = reorderSteps(steps, 'a', 1);
  assert.deepEqual(moved.map(s => s.upstreamRequests), [undefined, undefined, undefined, { c: 'Which tests?' }]);
  assert.deepEqual(steps[2].upstreamRequests, { b: 'What failed?' });
});

test('the editor accepts a six-hour step and rejects longer timeouts before launch', () => {
  const workflow = { name: 'Long-running step', steps: [{ ...s('a'), timeout: 360 }] };
  assert.deepEqual(validate(workflow), []);
  workflow.steps[0].timeout = 361;
  assert.match(validate(workflow).join('\n'), /timeout must be 1–360 minutes/);
});

test('dependents lists every step that waits for a step, so only those links would close a cycle', () => {
  const steps = [s('plan'), s('build', ['plan']), s('docs', ['plan']), s('review', ['build', 'docs']), s('lint')];
  assert.deepEqual([...dependents(steps, 'plan')].sort(), ['build', 'docs', 'review']);
  assert.deepEqual([...dependents(steps, 'build')], ['review']);
  assert.deepEqual([...dependents(steps, 'lint')], []);
  // A cycle elsewhere does not mark unrelated steps.
  const looped = [...steps, s('a', ['b']), s('b', ['a'])];
  assert.deepEqual([...dependents(looped, 'lint')], []);
  assert.deepEqual([...dependents(looped, 'a')], ['b']);
});

test('the starter passes results between steps instead of writing files into the project', () => {
  const w = starterWorkflow('codex'), [plan, build, review] = w.steps;
  assert.deepEqual(validate(w, [{ key: 'codex', name: 'Codex', installed: true, run: ['codex'] }]), []);
  assert.deepEqual([plan.upstream, build.upstream, review.upstream], [[], [plan.id], [plan.id, build.id]]);
  for (const s of w.steps) {
    assert.match(s.prompt, /^TL;DR: /);
    assert.doesNotMatch(s.prompt, /\.md\b/, 'no hand-off files in the project');
    assert.equal(s.upstreamContext, 'summary_files');
  }
  assert.notEqual(starterWorkflow('codex').steps[0].id, plan.id, 'each starter has fresh ids');
});
