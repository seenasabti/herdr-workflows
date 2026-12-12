import test from 'node:test';
import assert from 'node:assert/strict';
const { reset, saveAgentResult } = await import('./herdr-stub.js');
const { withTaskContext } = await import('../mods/herdr-workflows/task-context.js');
const { retryPrompt } = await import('../mods/herdr-workflows/checkpoint.js');
const { Runner } = await import('../mods/herdr-workflows/runner.js');
const step = (id, upstream = [], upstreamContext = 'summary_files') => ({ id, name: 'Title ' + id, prompt: 'TASK_' + id, upstream, upstreamContext, agent: 'codex', timeout: 30, model: '' });

test('a standalone task identifies its fresh session, selected worktree and own task without inheriting unrelated prompts', () => {
  const own = step('audit'), unrelated = step('unrelated');
  unrelated.prompt = 'PRIVATE_OTHER_STEP_INSTRUCTIONS';
  const run = { name: 'Accord usability', folder: '/selected/accord', machine: null, steps: [own, unrelated] };
  const prompt = withTaskContext(run, own, own.prompt);
  assert.match(prompt, /fresh agent session/);
  assert.ok(prompt.includes(JSON.stringify(run.name)) && prompt.includes(JSON.stringify(run.folder)));
  assert.match(prompt, /Your step: "audit" \("Title audit"\); attempt 1/);
  assert.match(prompt, /Direct prerequisite steps: none/);
  assert.match(prompt, /receives no upstream notes/);
  assert.ok(prompt.endsWith('## Your task\n\nTASK_audit'));
  assert.doesNotMatch(prompt, /PRIVATE_OTHER_STEP_INSTRUCTIONS|Title unrelated/);
});

test('a join names its direct prerequisites and consumers without leaking sibling or ancestor instructions', () => {
  const ancestor = step('discovery'), left = step('admin', ['discovery']), right = step('reviewer', ['discovery']);
  const own = step('report', ['admin', 'reviewer']), next = step('publish', ['report']), independent = step('unrelated');
  const steps = [ancestor, left, right, own, next, independent];
  const prompt = withTaskContext({ name: 'Audit', folder: '/selected', machine: 'remote-mac', steps }, own, own.prompt);
  assert.match(prompt, /"admin" \("Title admin"\), "reviewer" \("Title reviewer"\)/);
  assert.match(prompt, /Steps that depend on this result: "publish" \("Title publish"\)/);
  assert.match(prompt, /Machine: "remote-mac"/);
  assert.match(prompt, /Each direct parent can leave a note specific to your task/);
  for (const other of steps.filter(s => s !== own)) assert.ok(!prompt.includes(other.prompt));
  assert.doesNotMatch(prompt, /Title discovery|Title unrelated/);
});

test('every step gets the reading guidance, and the workflow brief just before its task', () => {
  const own = step('build'), run = { name: 'Release', steps: [own], brief: 'BRIEF: branch release/2, base 172027b; test with npm test.' };
  const prompt = withTaskContext(run, own, own.prompt);
  assert.match(prompt, /## Reading within your context/);
  assert.match(prompt, /Search before reading/);
  assert.match(prompt, /by the sections your task names/);
  assert.ok(prompt.endsWith('## Workflow brief\n\nEvery step of this workflow receives this brief.\n\n' + run.brief + '\n\n## Your task\n\nTASK_build'));
  assert.doesNotMatch(withTaskContext({ ...run, brief: undefined }, own, own.prompt), /## Workflow brief/);
});

test('context Off and Files only are explained without injecting any saved summaries', () => {
  const parent = { ...step('a'), handoff: { summary: 'DO_NOT_INJECT_THIS' } };
  for (const mode of ['off', 'files']) {
    const own = step('b', ['a'], mode);
    const prompt = withTaskContext({ steps: [parent, own] }, own, own.prompt);
    assert.match(prompt, /"a" \("Title a"\)/);
    assert.doesNotMatch(prompt, /DO_NOT_INJECT_THIS/);
    assert.match(prompt, mode === 'off' ? /Upstream context is disabled/ : /summaries are disabled/);
  }
  const legacy = { id: 'b', name: 'Legacy', upstream: ['a'], prompt: 'Legacy task' };
  assert.match(withTaskContext({ steps: [parent, legacy] }, legacy, legacy.prompt), /Upstream context is disabled/);
});

test('retry keeps the original task and progress in the packet with the current attempt identity', () => {
  const own = { ...step('audit'), attempt: 2, retryContext: { text: 'Observed issue UX-7. Need to verify keyboard behavior.' } };
  const prompt = withTaskContext({ name: 'Accord audit', steps: [own] }, own, retryPrompt(own));
  assert.match(prompt, /attempt 3/);
  assert.match(prompt, /TASK_audit/);
  assert.match(prompt, /explicit retry/);
  assert.match(prompt, /Observed issue UX-7/);
  assert.equal(prompt.split(own.prompt).length - 1, 1);
});

test('metadata stays bounded for a 50-step join and escapes embedded line breaks or terminal controls', () => {
  const parents = Array.from({ length: 49 }, (_, i) => ({ ...step('p' + i), name: '\n\u001b'.repeat(60) }));
  const own = step('report', parents.map(s => s.id));
  const prompt = withTaskContext({ name: 'Audit\nTASK_INJECT', folder: '/chosen/"with\nnewline', steps: [...parents, own] }, own, own.prompt);
  assert.ok(prompt.length < 10000);
  for (const parent of parents) assert.ok(prompt.includes(JSON.stringify(parent.id)));
  assert.ok(!prompt.includes('\u001b'));
  assert.ok(!prompt.includes('\nTASK_INJECT'));
  assert.ok(prompt.includes('Audit\\nTASK_INJECT'));
  assert.ok(prompt.endsWith(own.prompt));
});

test('runner submits the packet from the frozen run to each fresh terminal and stores exactly what was sent', async () => {
  const restriction = 'Use only Codex for all work, including helpers.';
  const calls = [], definition = { id: 'task-packet', name: 'Original workflow', brief: '  ' + restriction + '\n', steps: [step('a'), step('b', ['a'], 'off')] };
  const outputs = new Map();
  const result = value => ({ code: 0, stdout: JSON.stringify(value), stderr: '' });
  reset(async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'herdr-app') return result({ terminal: 'fresh-' + calls.filter(c => c[0] === 'herdr-app').length, tab: 'tab' });
    if (cmd === 'sh') return result({});
    if (args[0] === 'label') return result({});
    if (args[0] === 'wait') return result({ ended: true, reason: 'status', status: 'idle', turn: 1 });
    if (args[0] === 'read') return { code: 0, stdout: outputs.get(args.at(-1)) ?? '', stderr: '' };
    if (args[0] === 'send') {
      const tag = args.at(-1).match(/^Handoff tag: ("[^\n]+")$/m);
      if (tag) outputs.set(args.at(-2), saveAgentResult(args.at(-1), 'Own task completed.'));
      return result({ turn: 1, wait: { ended: true, reason: 'status', status: 'done', turn: 2 } });
    }
    assert.fail('Unexpected command: ' + cmd + ' ' + args.join(' '));
  });
  const runner = new Runner(), run = runner.start(definition, [{ key: 'codex', installed: true, run: ['codex'] }]);
  definition.name = 'Edited afterwards'; definition.brief = 'Edited brief'; definition.steps[0].name = 'Changed title';
  const pending = [], cx = { notify() {}, spawn(fn) { pending.push(fn(cx)); } };
  for (let i = 0; i < 2; i++) {
    runner.tick(cx);
    while (pending.length) await Promise.all(pending.splice(0));
  }
  const sends = calls.filter(c => c[1] === 'send');
  assert.equal(sends.length, 2);
  assert.notEqual(sends[0].at(-2), sends[1].at(-2));
  const final = runner.get(run.id);
  for (let i = 0; i < final.steps.length; i++) {
    assert.equal(final.steps[i].submittedPrompt, undefined, 'the delivered packet is not kept in shared state');
    assert.match(sends[i].at(-1), /may spawn subagents/);
    assert.match(sends[i].at(-1), /Only you publish the workflow handoff/);
    assert.match(sends[i].at(-1), /Workflow: "Original workflow"/);
    assert.match(sends[i].at(-1), /native or Core helper.*allowed agents and providers/);
    assert.ok(sends[i].at(-1).includes('\n\n' + restriction + '\n\n## Your task'));
    assert.doesNotMatch(sends[i].at(-1), /Edited afterwards|Edited brief|Changed title/);
    assert.ok(sends[i].at(-1).includes(final.steps[i].prompt));
  }
  assert.match(sends[1].at(-1), /Direct prerequisite steps: "a" \("Title a"\)/);
  assert.doesNotMatch(sends[1].at(-1), /TASK_a/);
  assert.ok(final.steps.every(s => s.status === 'complete'));
});
