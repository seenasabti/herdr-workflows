import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, mkdir, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'herdr') return { url: new URL('./herdr-stub.js', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
const { reset, files, saveAgentResult, setFileReader, sentPrompt } = await import('./herdr-stub.js');
const { Runner } = await import('../mods/herdr-workflows/runner.js');
const { snapshotWorktree, changedFiles, contextMode, withUpstreamContext, formatHandoff } = await import('../mods/herdr-workflows/context.js');
const result = value => ({ code: 0, stdout: JSON.stringify(value), stderr: '' });
const text = stdout => ({ code: 0, stdout, stderr: '' });
const agents = [{ key: 'codex', name: 'Codex', installed: true, run: ['codex'], modelFlag: '--model' }];
const step = (id, upstream = [], upstreamContext) => ({ id, name: id, prompt: `TASK[${id}]`, agent: 'codex', model: '', upstream, upstreamContext, timeout: 30 });
function context() {
  const pending = [], cx = { notify() {}, async sleep() {}, spawn(fn) { pending.push(fn(cx)); } };
  return { cx, pending, async flush() { while (pending.length) await Promise.all(pending.splice(0)); } };
}

test('Git snapshots attribute edits to already dirty files, additions, deletions and committed work', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'workflow-context-')), execute = promisify(execFile);
  t.after(() => rm(folder, { recursive: true, force: true }));
  const git = args => execute('git', args, { cwd: folder });
  await git(['init', '-q']); await writeFile(join(folder, 'dirty.txt'), 'initial\n'); await writeFile(join(folder, 'delete.txt'), 'initial\n');
  await git(['add', '.']); await git(['-c', 'user.name=Workflow test', '-c', 'user.email=workflow@example.invalid', 'commit', '-qm', 'baseline']);
  await writeFile(join(folder, 'dirty.txt'), 'user edit before the step\n'); await writeFile(join(folder, 'untouched.txt'), 'pre-existing untracked content\n');
  reset(async (cmd, args, options) => {
    try { const r = await execute(cmd, args, { cwd: options.cwd, encoding: 'utf8' }); return text(r.stdout); }
    catch (e) { return { code: e.code, stdout: e.stdout ?? '', stderr: e.stderr ?? '' }; }
  });
  const run = { folder, machine: null }, before = await snapshotWorktree(run);
  await writeFile(join(folder, 'dirty.txt'), 'agent edit during this step\n'); await unlink(join(folder, 'delete.txt'));
  await writeFile(join(folder, 'notes space ☃.txt'), 'created by the step\n'); await writeFile(join(folder, 'image.bin'), Buffer.from([0, 1, 2, 255]));
  await git(['add', '-A']); await git(['-c', 'user.name=Workflow test', '-c', 'user.email=workflow@example.invalid', 'commit', '-qm', 'step work']);
  const after = await snapshotWorktree(run), delta = changedFiles(before, after);
  assert.deepEqual(delta, [
    { path: 'delete.txt', change: 'deleted' }, { path: 'dirty.txt', change: 'modified' },
    { path: 'image.bin', change: 'added' }, { path: 'notes space ☃.txt', change: 'added' }
  ]);
  assert.equal(before.partial, false); assert.equal(after.partial, false);
});

function fakeCore() {
  const contents = new Map(), calls = [], records = new Map();
  let launched = 0, post = false;
  const api = { contents, calls, records, noGit: false, failWrite: false, holdPost: null, postEntered: null };
  const hash = value => value.charCodeAt(0).toString(16).padStart(40, '0');
  api.handle = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'git') {
      if (api.noGit) return { code: 128, stdout: '', stderr: 'not a repository' };
      if (args[0] === 'rev-parse') return text('/worktree\n');
      if (args[0] === 'status') return text([...contents.keys()].map(p => `?? ${p}\0`).join(''));
      if (args[0] === 'ls-files') {
        if (args.includes('--stage') && api.holdPost && post) { api.postEntered?.(); await api.holdPost; }
        return text('');
      }
      if (args[0] === 'hash-object') return text(args.slice(args.indexOf('--') + 1).map(path => hash(contents.get(path) ?? 'x')).join('\n') + '\n');
    }
    if (cmd === 'sh') { if (api.failWrite && args[1].includes('SUMMARY_')) throw new Error('report write failed'); return result({}); }
    if (cmd === 'herdr-app') {
      const address = 'agent-' + ++launched; records.set(address, { address, state: 'live' });
      return result({ tab: 'tab-' + launched, terminal: address });
    }
    assert.equal(cmd, 'hc');
    if (args[0] === 'ls') return result({ terminals: [...records.values()] });
    if (args[0] === 'get') {
      if (!records.has(args[1])) throw new Error('not_found: no such terminal');
      return result(records.get(args[1]));
    }
    if (args[0] === 'kill') {
      if (!records.has(args[1])) throw new Error('not_found: no such terminal');
      records.get(args[1]).state = 'finished'; return result({});
    }
    if (args[0] === 'label') return result({});
    if (args[0] === 'wait') return result({ ended: true, reason: 'status', status: 'idle', turn: 1 });
    if (args[0] === 'read') return text(records.get(args.at(-1))?.output ?? 'Recent completion output: changed the intended file; validation passed.');
    if (args[0] === 'send') {
      const prompt = args.at(-1), id = prompt.match(/TASK\[([^\]]+)\]/)[1];
      contents.set(id + '.txt', id);
      const note = prompt.match(/write a concise Markdown handoff to ("[^\n]+")\. Create/);
      if (note) files.set(JSON.parse(note[1]), `SUMMARY_${id}: completed the task. Checks: validation passed. Remaining: review the result.`);
      const tag = prompt.match(/^Handoff tag: ("[^\n]+")$/m);
      if (tag) {
        const recipients = /^Handoff recipients: (.+)$/m.exec(prompt);
        const notes = Object.fromEntries(Object.keys(JSON.parse(recipients?.[1] ?? '{}')).map(child => [child, `SUMMARY_${id}: check ${id}.txt for ${child}.`]));
        records.get(args.at(-2)).output = saveAgentResult(prompt, `SUMMARY_${id}: completed the task. Checks: validation passed. Remaining: review the result.`, api.claims ? api.claims(id) : [id + '.txt'], notes);
      }
      post = true;
      return result({ turn: 1, wait: { ended: true, reason: 'status', status: 'done', turn: 2 } });
    }
    assert.fail('Unexpected command: ' + cmd + ' ' + args.join(' '));
  };
  return api;
}
async function finish(runner, id, ctx) {
  for (let i = 0; i < 12 && runner.get(id).steps.some(s => s.status !== 'complete'); i++) { runner.tick(ctx.cx); await ctx.flush(); }
  assert.ok(runner.get(id).steps.every(s => s.status === 'complete'));
}

test('default context follows direct parents and joins; independent work is not inherited', async () => {
  const api = fakeCore(); reset(api.handle);
  const definition = { id: 'graph', name: 'Graph', steps: [step('A'), step('independent'), step('B', ['A']), step('C'), step('join', ['B', 'C'])] };
  const r = new Runner(), ctx = context(), run = r.start(definition, agents);
  assert.equal(r.get(run.id).steps[2].upstreamContext, 'summary_files');
  await finish(r, run.id, ctx);
  const prompts = api.calls.filter(c => c[1] === 'send').map(c => c.at(-1));
  assert.equal(prompts.length, 5); assert.doesNotMatch(prompts.find(p => p.includes('## Your task\n\nTASK[independent]')), /SUMMARY_A|Context from completed upstream steps/);
  const b = prompts.find(p => p.includes('## Your task\n\nTASK[B]')), joined = prompts.find(p => p.includes('## Your task\n\nTASK[join]'));
  assert.ok(prompts.every(p => /^Result file: "\/app\/herdr\/data\/herdr-workflows\//m.test(p) && !p.includes('.herdr/workflows/')));
  assert.match(b, /SUMMARY_A/); assert.match(b, /a\.txt/i); assert.doesNotMatch(b, /SUMMARY_independent|independent\.txt/);
  assert.match(joined, /SUMMARY_B/); assert.match(joined, /SUMMARY_C/); assert.doesNotMatch(joined, /SUMMARY_A|independent\.txt/);
  const a = r.get(run.id).steps.find(s => s.id === 'A');
  assert.deepEqual(a.handoff.files, [{ path: 'A.txt', change: 'added' }]); assert.equal(a.fileBaseline, null);
  assert.ok(api.calls.findIndex(c => c[0] === 'sh') < api.calls.findIndex(c => c[1] === 'send' && c.at(-1).includes('## Your task\n\nTASK[B]')));
  assert.equal(definition.steps[2].upstreamContext, undefined);
});

test('Files only excludes parent summaries; Off excludes parent context while every new step saves its own result', async () => {
  for (const mode of ['files', 'off']) {
    const api = fakeCore(); reset(api.handle);
    const r = new Runner(), ctx = context(), run = r.start({ id: 'file-mode', name: 'File mode', steps: [step('A'), step('B', ['A'], mode)] }, agents);
    await finish(r, run.id, ctx);
    const prompts = api.calls.filter(c => c[1] === 'send').map(c => c.at(-1));
    assert.doesNotMatch(prompts[0], /Context from completed upstream steps/);
    if (mode === 'files') { assert.match(prompts[1], /A\.txt/); assert.doesNotMatch(prompts[1], /SUMMARY_|completed\.md|handoff\.md/); }
    else { assert.doesNotMatch(prompts[1], /Context from completed upstream steps|SUMMARY_A/); assert.equal(api.calls.filter(c => c[0] === 'git').length, 0); }
    assert.ok(r.get(run.id).steps.every(s => s.handoff.summaryStatus === 'captured'));
    const b = r.get(run.id).steps[1].handoff;
    assert.match(files.get(b.resultSource.path), /SUMMARY_B/); assert.equal(b.result, undefined, 'an archived result stays out of shared state');
  }
});

test('independent steps ignore a stored context preference and existing run options stay frozen', async () => {
  const api = fakeCore(); reset(api.handle);
  const definition = { id: 'frozen', name: 'Frozen', steps: [step('A', [], 'summary_files'), step('B', ['A'], 'files')] };
  const r = new Runner(), ctx = context(), run = r.start(definition, agents);
  definition.steps[1].upstreamContext = 'off';
  assert.equal(contextMode(definition.steps[0]), 'off'); assert.equal(r.get(run.id).steps[1].upstreamContext, 'files');
  await finish(r, run.id, ctx);
  assert.doesNotMatch(api.calls.find(c => c[1] === 'send').at(-1), /Context from completed upstream steps/);
});

test('missing Git tracking or report-write permission keeps the summary available without blocking children', async () => {
  const api = fakeCore(); api.noGit = true; api.failWrite = true; reset(api.handle);
  const r = new Runner(), ctx = context(), run = r.start({ id: 'fallback', name: 'Fallback', steps: [step('A'), step('B', ['A'])] }, agents);
  await finish(r, run.id, ctx);
  const report = r.get(run.id).steps[0].handoff;
  assert.equal(report.files, null); assert.equal(report.fileSaved, false); assert.match(report.errors.join(), /write failed/);
  const prompt = api.calls.find(c => c[1] === 'send' && c.at(-1).includes('## Your task\n\nTASK[B]')).at(-1);
  assert.match(prompt, /SUMMARY_A/); assert.match(report.result, /SUMMARY_A/, 'an unarchived result stays in Activity'); assert.match(formatHandoff(report, r.get(run.id).steps[0]), /file tracking was unavailable/); assert.match(prompt, /Complete parent result file/); assert.doesNotMatch(prompt, /Full handoff saved/);
});

test('a collection deadline halts the run for recapture and rejects late file attribution', async () => {
  const api = fakeCore(); let entered, release;
  const waiting = new Promise(resolve => { entered = resolve; }); api.postEntered = entered;
  api.holdPost = new Promise(resolve => { release = resolve; }); reset(api.handle);
  const r = new Runner(), ctx = context(), run = r.start({ id: 'late', name: 'Late', steps: [step('A'), step('B', ['A'])] }, agents);
  r.tick(ctx.cx); await waiting;
  assert.equal(r.get(run.id).steps[0].status, 'saving_context');
  r.tick(ctx.cx); assert.equal(api.calls.filter(c => c[0] === 'herdr-app').length, 1);
  r.update(run.id, 'A', { handoffDeadline: Date.now() - 1 }); r.tick(ctx.cx);
  assert.equal(r.get(run.id).steps[0].status, 'result_missing');
  const report = r.get(run.id).steps[0].handoff;
  r.tick(ctx.cx); assert.equal(api.calls.filter(c => c[0] === 'herdr-app').length, 1);
  const late = ctx.pending.splice(0);
  let allowRead;
  const waitingForFile = new Promise(resolve => { allowRead = resolve; });
  setFileReader(async path => { await waitingForFile; return files.get(path); });
  r.update(run.id, 'A', { finished: Date.now() - 5000 });
  r.tick(ctx.cx);
  release(); await Promise.all(late);
  assert.equal(r.get(run.id).steps[0].status, 'saving_context', 'the expired collection cannot finish the new round');
  assert.deepEqual(r.get(run.id).steps[0].handoff, report); assert.equal(r.get(run.id).steps[1].status, 'queued');
  allowRead(); await ctx.flush();
  assert.equal(r.get(run.id).steps[0].status, 'complete');
  assert.equal(r.get(run.id).steps[0].handoff.files, null, 'expired Git observations stay excluded');
});

test('context injection respects a total budget and names every joined parent', () => {
  const parents = Array.from({ length: 12 }, (_, i) => ({ ...step('parent-' + i), handoff: { summary: 'x'.repeat(10000), path: '/report', fileSaved: true, root: '/worktree', files: [], warnings: [] } }));
  const child = step('join', parents.map(p => p.id), 'summary_files'), prompt = withUpstreamContext({ steps: [...parents, child] }, child, child.prompt);
  assert.ok(prompt.length < 26000); for (const p of parents) assert.ok(prompt.includes('### ' + p.name));
});

test('a completed retry keeps the original file baseline so children see work from both attempts', async () => {
  const api = fakeCore(); reset(api.handle);
  const r = new Runner(), ctx = context(), run = r.start({ id: 'retry-context', name: 'Retry context', steps: [step('A'), step('B', ['A'])] }, agents);
  api.contents.set('prior-attempt.txt', 'p');
  r.update(run.id, 'A', { status: 'timeout', terminal: 'old', fileBaseline: { available: true, root: '/worktree', files: [], partial: false }, checkpoint: { text: 'Earlier attempt created prior-attempt.txt.', fileSaved: false, path: '/old-report', notes: '' } });
  r.retry(run.id, 'A', ctx.cx); await ctx.flush(); await finish(r, run.id, ctx);
  const a = r.get(run.id).steps[0];
  assert.deepEqual(a.handoff.files.map(f => f.path), ['A.txt', 'prior-attempt.txt']);
  const prompt = api.calls.find(c => c[1] === 'send' && c.at(-1).includes('## Your task\n\nTASK[B]')).at(-1);
  assert.doesNotMatch(prompt, /prior-attempt\.txt/); assert.match(prompt, /check A\.txt for B/); assert.equal(a.attempt, 1);
});

test('overlapping parents pass only declared changes observed in Git, and preserve a result when attribution is unavailable', async () => {
  for (const [claim, expected] of [[undefined, null], [['../untrusted'], null], [[], []],
    [['A.txt', 'never-edited.txt'], [{ path: 'A.txt', change: 'added' }]]]) {
    const api = fakeCore();
    api.claims = id => id === 'A' ? claim : [id + '.txt'];
    reset(api.handle);
    const runner = new Runner(), ctx = context();
    const run = runner.start({ id: 'parallel-files', name: 'Concurrent changes', steps: [step('A'), step('sibling'), step('B', ['A'])] }, agents);
    await finish(runner, run.id, ctx);
    const a = runner.get(run.id).steps[0];
    assert.equal(a.sharedFileWindow, true);
    assert.deepEqual(a.handoff.files, expected); assert.equal(a.handoff.summaryStatus, 'captured');
    const packet = api.calls.find(c => c[1] === 'send' && c.at(-1).includes('## Your task\n\nTASK[B]')).at(-1);
    assert.match(packet, /SUMMARY_A/); assert.doesNotMatch(packet, /sibling\.txt|never-edited\.txt|HERDR_CHANGED_FILES_/);
    if (expected === null) assert.match(a.handoff.warnings.join('\n'), /File attribution is unavailable/);
  }
});

test('recapture attributes a late file declaration against the original overlapping Git observations', async () => {
  const api = fakeCore(); reset(api.handle);
  const runner = new Runner(), ctx = context();
  const run = runner.start({ id: 'late-files', name: 'Late files', steps: [step('A'), step('sibling'), step('B', ['A'], 'files')] }, agents);
  setFileReader(async path => files.get(path)?.includes('SUMMARY_A:') ? '' : files.get(path));
  runner.tick(ctx.cx); await ctx.flush();
  const missing = runner.get(run.id).steps[0];
  assert.equal(missing.status, 'result_missing');
  assert.equal(missing.handoff.files, null);
  assert.ok(missing.handoff.observedFiles.some(file => file.path === 'A.txt'));
  const gitCalls = () => api.calls.filter(call => call[0] === 'git').length;
  const scans = gitCalls();
  api.contents.set('later-edit.txt', 'later');
  runner.recapture(run.id, 'A', ctx.cx); await ctx.flush();
  assert.deepEqual(runner.get(run.id).steps[0].handoff.observedFiles, missing.handoff.observedFiles);
  setFileReader(null);
  runner.recapture(run.id, 'A', ctx.cx); await ctx.flush();
  const recovered = runner.get(run.id).steps[0];
  assert.equal(gitCalls(), scans);
  assert.deepEqual(recovered.handoff.files, [{ path: 'A.txt', change: 'added' }]);
  assert.doesNotMatch(recovered.handoff.warnings.join('\n'), /attribution is unavailable/);
  await finish(runner, run.id, ctx);
  const packet = sentPrompt(runner.get(run.id).steps[2].terminal);
  assert.match(packet, /A\.txt/);
  assert.doesNotMatch(packet, /sibling\.txt|later-edit\.txt|SUMMARY_A:/);
});

test('automatic recapture survives owner takeover and releases a dependent with exactly one task send per step', async t => {
  const api = fakeCore(); reset(api.handle);
  let now = Date.now(), visible = false;
  t.mock.method(Date, 'now', () => now);
  setFileReader(path => !visible && files.get(path)?.includes('SUMMARY_A:') ? '' : files.get(path));
  const ctx = context(), original = new Runner();
  const run = original.start({ id: 'auto-capture', name: 'Delayed file', steps: [step('A'), step('B', ['A'])] }, agents);
  original.tick(ctx.cx); await ctx.flush();
  const first = original.get(run.id).steps[0];
  assert.equal(first.status, 'result_missing');
  const scans = api.calls.filter(c => c[0] === 'git').length;
  now += 4999; original.tick(ctx.cx);
  assert.equal(original.get(run.id).steps[0].status, 'result_missing');
  now++; original.tick(ctx.cx); original.tick(ctx.cx); await ctx.flush();
  assert.equal(original.get(run.id).steps[0].captureRound, 1);
  const successor = new Runner();
  now += 14999; successor.tick(ctx.cx);
  assert.equal(successor.get(run.id).steps[0].status, 'result_missing');
  visible = true; now++; successor.tick(ctx.cx); original.tick(ctx.cx); await ctx.flush();
  const recovered = successor.get(run.id).steps[0];
  assert.equal(recovered.status, 'complete'); assert.equal(recovered.captureRound, 2);
  assert.equal(recovered.terminal, first.terminal); assert.equal(recovered.attempt, first.attempt);
  assert.equal(api.calls.filter(c => c[0] === 'git').length, scans);
  await finish(successor, run.id, ctx);
  const sends = api.calls.filter(c => c[1] === 'send');
  assert.equal(sends.length, 2); assert.match(sends[0].at(-1), /TASK\[A\]/);
  assert.match(sends[1].at(-1), /TASK\[B\]/); assert.match(sends[1].at(-1), /SUMMARY_A:/);
  assert.equal(api.calls.filter(c => c[0] === 'herdr-app').length, 2);
});

test('two failed recaptures stop automatic reads across restarts and leave manual recovery available', async t => {
  const api = fakeCore(); reset(api.handle);
  let now = Date.now(), reads = 0;
  t.mock.method(Date, 'now', () => now);
  setFileReader(() => { reads++; return ''; });
  const runner = new Runner(), ctx = context();
  const run = runner.start({ id: 'missing', name: 'Missing result', steps: [step('A'), step('B', ['A'])] }, agents);
  for (const advance of [0, 5000, 15000]) {
    now += advance; runner.tick(ctx.cx); await ctx.flush();
  }
  const missing = runner.get(run.id).steps[0];
  assert.equal(missing.captureRound, 2); assert.equal(missing.status, 'result_missing');
  assert.match(missing.detail, /Automatic result capture stopped/);
  const lastReads = reads, successor = new Runner();
  now += 86400000; successor.tick(ctx.cx); await ctx.flush();
  assert.equal(reads, lastReads);
  assert.equal(successor.get(run.id).steps[1].status, 'queued');
  setFileReader(null);
  successor.recapture(run.id, 'A', ctx.cx); await ctx.flush();
  await finish(successor, run.id, ctx);
  assert.equal(api.calls.filter(c => c[1] === 'send').length, 2);
});
