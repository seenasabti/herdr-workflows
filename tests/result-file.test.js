import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
registerHooks({ resolve(specifier, context, next) {
  return specifier === 'herdr' ? { url: new URL('./herdr-stub.js', import.meta.url).href, shortCircuit: true } : next(specifier, context);
} });
const { reset, files, state, setFileReader } = await import('./herdr-stub.js');
const { Runner } = await import('../mods/herdr-workflows/runner.js');
const { collectStepHandoff, handoffInstruction, withUpstreamContext } = await import('../mods/herdr-workflows/context.js');
const { FILE_RESULT_PROTOCOL, resultFileLocation, readResultFile, resolveResultStore, prepareResultFile } = await import('../mods/herdr-workflows/result-file.js');
const { artifactLocations, rememberArtifacts, OWNERSHIP } = await import('../mods/herdr-workflows/artifacts.js');
const { newCheckpoint, handoffPrompt, readHandoff } = await import('../mods/herdr-workflows/checkpoint.js');
const json = value => ({ code: 0, stdout: JSON.stringify(value), stderr: '' });
function fixture(agent = 'any-cli', machine = null) {
  const step = { id: 'audit', name: 'Audit', agent, upstream: [], attempt: 0, prompt: 'Analyze usability only.', terminal: 'terminal' };
  return { step, run: { id: 'test', workflow: 'workflow', name: 'Workflow', folder: '/project', machine,
    resultProtocol: FILE_RESULT_PROTOCOL, captureResults: true,
    artifactStore: { kind: 'appdata', folder: '/desktop/custom-app', machine: null, namespace: 'herdr-workflows' },
    resultStore: { kind: 'appdata', folder: machine ? '/remote/state/herdr-app' : '/desktop/custom-app', machine, namespace: 'herdr-workflows' }, steps: [step] } };
}
const frame = (location, body) => `HERDR_HANDOFF_BEGIN_${location.tag}\n${body}\nHERDR_HANDOFF_END_${location.tag}`;

test('workspace-write launchers receive the prepared step directory on the agent host once per attempt', async t => {
  const folder = await mkdtemp(join(tmpdir(), "herdr publication ' "));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const execute = promisify(execFile);
  reset(async (command, args, options) => {
    assert.equal(options.on, 'remote');
    const { stdout, stderr } = await execute(command, args);
    return { code: 0, stdout, stderr };
  });
  const { run, step } = fixture('custom-codex', 'remote');
  run.resultStore.folder = folder;
  step.argv = ['/bin/codex', '--sandbox', 'workspace-write', '--ask-for-approval', 'never'];
  const location = resultFileLocation(run, step), directory = dirname(location.path);
  const argv = await prepareResultFile(run, step);
  assert.equal(await readFile(location.path, 'utf8'), '');
  assert.deepEqual(argv, [...step.argv, '--add-dir', directory]);
  const next = { ...step, attempt: 1, argv };
  assert.deepEqual(await prepareResultFile(run, next), argv);
  assert.deepEqual((await readdir(directory)).sort(), ['attempt-1-result.md', 'attempt-2-result.md']);

  const third = { ...step, attempt: 2 }, occupied = resultFileLocation(run, third);
  await mkdir(occupied.path);
  await assert.rejects(prepareResultFile(run, third), /destination is occupied/);
  assert.deepEqual(await readdir(occupied.path), []);
  const fourth = { ...step, attempt: 3 }, temporary = resultFileLocation(run, fourth).path + '.tmp';
  await writeFile(temporary, 'unfinished');
  await assert.rejects(prepareResultFile(run, fourth), /destination is occupied/);
  assert.equal(await readFile(temporary, 'utf8'), 'unfinished');
});

test('a custom Claude executable gets its remote result directory once across retries', async () => {
  const { run, step } = fixture('team-agent', 'remote');
  const directory = dirname(resultFileLocation(run, step).path);
  reset(async (command, args, options) => {
    assert.equal(command, 'sh');
    assert.equal(options.on, 'remote');
    assert.equal(args.at(-2), directory);
    return json({});
  });
  const original = ['/opt/tools/claude', '--permission-mode', 'default', '--add-dir', '/shared docs'];
  const settings = { fastMode: true, permissions: { additionalDirectories: ['/more docs'], deny: ['Bash(git push *)'] } };
  step.argv = [...original, '--settings=' + JSON.stringify(settings)];
  const argv = await prepareResultFile(run, step);
  assert.deepEqual(argv.slice(0, -2), original);
  assert.equal(argv.at(-2), '--settings');
  assert.deepEqual(JSON.parse(argv.at(-1)), {
    ...settings, permissions: { ...settings.permissions, additionalDirectories: ['/more docs', directory] },
  });
  assert.equal(dirname(resultFileLocation(run, step, 'timeout').path), directory);
  assert.deepEqual(await prepareResultFile(run, { ...step, attempt: 1, argv }), argv);
  const fileSettings = { ...step, argv: [...original, '--settings', './claude-settings.json'] };
  assert.deepEqual(await prepareResultFile(run, fileSettings), [...fileSettings.argv, '--add-dir', directory]);
  const other = { ...step, argv: ['/opt/tools/custom-cli'] };
  assert.deepEqual(await prepareResultFile(run, other), other.argv);
});

test('all CLI programs use the same durable result contract without reading terminals or private provider logs', async () => {
  for (const agent of ['codex', 'claude', 'gemini', 'custom-cli']) {
    reset(async command => { assert.equal(command, 'sh', 'Only archive writes are allowed'); return json({}); });
    const { run, step } = fixture(agent), location = resultFileLocation(run, step);
    const body = 'UX-1: meaningful findings.\n\n| ID | Evidence |\n|---|---|\n| UX-1 | `src/form.tsx:23` |';
    files.set(location.path, frame(location, body));
    const report = await collectStepHandoff(run, step);
    assert.equal(report.result, body); assert.equal(report.summaryStatus, 'captured');
    assert.equal(report.resultSource.kind, 'result_file'); assert.equal(report.resultSource.path, location.path);
    assert.equal(files.get(location.path), frame(location, body), 'Archiving must not overwrite the transport envelope');
    const prompt = handoffInstruction(run, step, step.prompt);
    assert.ok(prompt.includes(JSON.stringify(location.path))); assert.match(prompt, /rename it/);
    assert.doesNotMatch(prompt, /Put your task result.*inside.*final reply|Do not create a separate file/);
  }
});

test('missing, empty, partial and wrong-attempt files never become successful results', async () => {
  const { run, step } = fixture(), location = resultFileLocation(run, step);
  for (const value of [null, '', `HERDR_HANDOFF_BEGIN_${location.tag}\nPartial`, frame({ tag: 'old-attempt' }, 'Old result')]) {
    reset(async command => { assert.equal(command, 'sh'); return json({}); });
    if (value !== null) files.set(location.path, value);
    const report = await collectStepHandoff(run, step);
    assert.equal(report.summaryStatus, 'unavailable'); assert.equal(report.result, '');
    assert.match(report.warnings.join('\n'), /Following steps remain blocked/);
    assert.equal(report.terminalExcerpt, '', 'No visible terminal text may substitute for the required file');
  }
  assert.notEqual(resultFileLocation(run, { ...step, attempt: 1 }).path, location.path);
  assert.notEqual(resultFileLocation(run, { ...step, attempt: 1 }).tag, location.tag);
});

test('completion before atomic file promotion is retried without another task or terminal read', async () => {
  reset(async command => { assert.equal(command, 'sh'); return json({}); });
  const { run, step } = fixture(), location = resultFileLocation(run, step), pauses = []; let reads = 0;
  setFileReader(async path => {
    assert.equal(path, location.path);
    return ++reads < 3 ? '' : frame(location, 'Durably saved result with its final acceptance check.');
  });
  const report = await collectStepHandoff(run, step, () => true, async ms => pauses.push(ms));
  assert.equal(reads, 3); assert.deepEqual(pauses, [200]); assert.equal(report.summaryStatus, 'captured');
});

test('a valid file does not bypass Core turn completion; an unwritable destination fails before any agent starts', async () => {
  const runner = new Runner(), work = { id: 'workflow', name: 'Test', steps: [{ id: 'a', name: 'A', prompt: 'Analyze', agent: 'custom-cli', upstream: [], timeout: 10 }] };
  const tasks = [], cx = { notify() {}, spawn(fn) { tasks.push(fn(cx)); } };
  reset(async command => { assert.equal(command, 'sh', 'Do not start an agent when the result destination cannot be prepared'); return { code: 1, stdout: '', stderr: 'permission denied' }; });
  const run = runner.start(work, [{ key: 'custom-cli', installed: true, run: ['custom-cli'] }]);
  assert.equal(run.resultProtocol, FILE_RESULT_PROTOCOL);
  runner.tick(cx); while (tasks.length) await Promise.all(tasks.splice(0));
  assert.equal(runner.get(run.id).steps[0].status, 'failed');
  assert.match(runner.get(run.id).steps[0].detail, /permission denied/);
  const r = fixture(), location = resultFileLocation(r.run, r.step); files.set(location.path, frame(location, 'Available early'));
  r.step.status = 'running'; r.step.submittedTurn = 1; r.step.launched = Date.now(); r.step.timeout = 10;
  r.run.owner = runner.owner; r.run.created = Date.now(); state.set('herdr-workflows.runs.v1', [r.run]);
  runner.accept(r.run.id, r.step.id, { ended: true, reason: 'status', status: 'done', turn: 1 }, 1, cx);
  assert.equal(runner.get(r.run.id).steps[0].status, 'running'); assert.equal(tasks.length, 0);
});

test('remote results and local reports retain separate destinations and cleanup ownership', async () => {
  reset(async () => json({}));
  const { run, step } = fixture('custom-cli', 'remote');
  assert.deepEqual(await resolveResultStore(run), run.resultStore);
  const location = resultFileLocation(run, step); let observed;
  setFileReader(async (path, options) => { observed = { path, options }; return frame(location, 'Remote result'); });
  assert.equal((await readResultFile(location)).text, 'Remote result');
  assert.deepEqual(observed, { path: location.path, options: { on: 'remote' } });
  rememberArtifacts(run);
  const owned = state.get(OWNERSHIP)[run.workflow], roots = artifactLocations([], owned);
  assert.equal(roots.length, 2);
  assert.ok(roots.some(root => root.machine === null && root.folder === '/desktop/custom-app'));
  assert.ok(roots.some(root => root.machine === 'remote' && root.folder === '/remote/state/herdr-app'));
  assert.deepEqual(artifactLocations(roots, owned), roots);
});

test('remote directory discovery uses the remote host and local custom app homes stay local', async () => {
  const { run } = fixture('custom-cli', 'remote'); delete run.resultStore;
  reset(async (command, args, options) => {
    assert.equal(command, 'sh'); assert.equal(options.on, 'remote');
    return { code: 0, stdout: '/home/agent/.local/state/herdr-app', stderr: '' };
  });
  assert.deepEqual(await resolveResultStore(run), { kind: 'appdata', folder: '/home/agent/.local/state/herdr-app', machine: 'remote', namespace: 'herdr-workflows' });
  run.machine = null;
  assert.equal((await resolveResultStore(run)).folder, '/desktop/custom-app');
});

test('timeout handoffs use the same durable contract with their own phase tag', async () => {
  reset(async command => { assert.equal(command, 'sh', 'Timeout notes must not scrape a terminal'); return json({}); });
  const { run, step } = fixture(), checkpoint = newCheckpoint(run, step);
  assert.ok(checkpoint.resultFile); assert.match(handoffPrompt(checkpoint), /Result file:/);
  assert.notEqual(checkpoint.resultFile.path, resultFileLocation(run, step).path);
  files.set(checkpoint.resultFile.path, frame(resultFileLocation(run, step), 'Wrong phase'));
  assert.equal((await readHandoff(run, step, checkpoint)).notes, '');
  files.set(checkpoint.resultFile.path, frame(checkpoint.resultFile, 'Completed discovery. Next: verify focus.'));
  const report = await readHandoff(run, step, checkpoint);
  assert.match(report.notes, /Next: verify focus/); assert.equal(report.resultSource.kind, 'result_file');
});

test('oversized result envelopes fail explicitly rather than accepting an incomplete prefix', async () => {
  reset(); const { run, step } = fixture(), location = resultFileLocation(run, step);
  files.set(location.path, frame(location, 'x'.repeat(1024 * 1024)));
  await assert.rejects(readResultFile(location), /too large/);
});

test('bounded downstream summaries point to the complete durable result instead of silently losing later findings', async () => {
  reset(async () => json({}));
  const { run, step } = fixture(), location = resultFileLocation(run, step), lastFinding = 'UX-99: evidence and acceptance check near the end.';
  files.set(location.path, frame(location, 'Key findings first.\n' + 'Detailed evidence. '.repeat(500) + lastFinding));
  step.handoff = await collectStepHandoff(run, step);
  const child = { id: 'join', upstream: [step.id], upstreamContext: 'summary_files', prompt: 'Consolidate findings.' };
  const packet = withUpstreamContext({ ...run, steps: [step, child] }, child, child.prompt);
  assert.equal(step.handoff.summaryTruncated, true); assert.match(packet, /Partial parent result: read the complete result file/);
  assert.ok(packet.includes(JSON.stringify(location.path))); assert.ok(!packet.includes(lastFinding));
  assert.ok((await readResultFile(location)).text.includes(lastFinding));
});

test('a producer addresses notes by direct consumer ID, including ordering-only dependencies', async () => {
  reset(async () => json({}));
  const { run, step } = fixture(), location = resultFileLocation(run, step);
  run.recipientHandoffs = true;
  const consumer = (id, mode = 'summary_files', upstream = [step.id]) => ({
    id, name: 'Same display name', upstream, upstreamContext: mode, prompt: 'TL;DR: Inspect ' + id + '.\n\nLong task details.'
  });
  const build = consumer('build'), review = consumer('review'), wait = consumer('wait');
  const filesOnly = consumer('paths', 'files'), off = consumer('off', 'off'), later = consumer('later', 'summary_files', ['build']);
  run.steps.push(build, review, wait, filesOnly, off, later);
  const instruction = handoffInstruction(run, step, step.prompt);
  const previews = JSON.parse(/^Handoff recipients: (.+)$/m.exec(instruction)[1]);
  assert.deepEqual(Object.keys(previews), ['build', 'review', 'wait']);
  assert.match(previews.review, /Inspect review/); assert.doesNotMatch(instruction, /Long task details/);
  const notes = { build: 'Fix parser.ts at line 6.', review: 'Reproduce case E23.', wait: null, paths: 'WRONG', off: 'WRONG', later: 'WRONG' };
  files.set(location.path, frame(location, 'FULL DELIVERABLE') + '\nHERDR_CHANGED_FILES_' + location.tag + ' []\nHERDR_RECIPIENT_NOTES_' + location.tag + ' ' + JSON.stringify(notes));
  step.handoff = await collectStepHandoff(run, step);
  assert.equal(step.handoff.result, 'FULL DELIVERABLE');
  assert.deepEqual(step.handoff.recipientNotes, { build: notes.build, review: notes.review, wait: null });
  assert.deepEqual((await readResultFile(location)).changedPaths, []);
  const packet = child => withUpstreamContext(run, child, child.prompt);
  assert.match(packet(build), /Fix parser\.ts/); assert.doesNotMatch(packet(build), /case E23|FULL DELIVERABLE|WRONG/);
  assert.match(packet(review), /case E23/); assert.doesNotMatch(packet(review), /parser\.ts|FULL DELIVERABLE/);
  assert.equal(packet(wait), wait.prompt); assert.equal(packet(off), off.prompt);
  assert.doesNotMatch(packet(filesOnly), /case E23|parser\.ts|FULL DELIVERABLE|WRONG|Complete parent result file/);
  assert.doesNotMatch(packet(later), /case E23|parser\.ts|FULL DELIVERABLE|WRONG/);
});

test('missing, invalid or stale notes fall back to the result path and a long note stays bounded', async () => {
  reset(async () => json({}));
  const { run, step } = fixture(), location = resultFileLocation(run, step);
  run.recipientHandoffs = true;
  const child = { id: 'review', upstream: [step.id], upstreamContext: 'summary_files' };
  run.steps.push(child);
  const marker = 'HERDR_RECIPIENT_NOTES_' + location.tag;
  for (const trailer of ['', marker + ' invalid', marker + ' {"review":false}', marker + ' {"review":" "}', marker + ' {"other":"wrong recipient"}', 'HERDR_RECIPIENT_NOTES_old {"review":"stale text"}']) {
    files.set(location.path, frame(location, 'General report body') + '\n' + trailer);
    step.handoff = await collectStepHandoff(run, step);
    const prompt = withUpstreamContext(run, child, 'Review');
    assert.ok(prompt.includes(location.path)); assert.match(prompt, /No targeted note/);
    assert.doesNotMatch(prompt, /General report body|wrong recipient|stale text/);
  }
  files.set(location.path, frame(location, 'General report body') + '\n' + marker + ' ' + JSON.stringify({ review: 'x'.repeat(2000) }));
  step.handoff = await collectStepHandoff(run, step);
  assert.equal(step.handoff.recipientNotes.review.length, 1800);
  assert.match(withUpstreamContext(run, child, 'Review'), /truncated/);
});

test('a join requests evidence from one parent, waits for another and inherits files from a third', async () => {
  reset(async () => json({}));
  const { run, step: audit } = fixture();
  const build = { ...audit, id: 'build', name: 'Build' }, edits = { ...audit, id: 'edits', name: 'Edits' };
  const question = 'Which tests failed after rollback?';
  const join = { id: 'release', name: 'Release', prompt: 'Decide whether to ship.', upstream: [audit.id, build.id, edits.id],
    upstreamContext: 'files', upstreamRequests: { [audit.id]: question, build: null } };
  run.recipientHandoffs = true;
  run.steps.push(build, edits, join);
  const packet = () => withUpstreamContext(run, join, join.prompt);
  const recipients = handoffInstruction(run, audit, audit.prompt).match(/^Handoff recipients: (.+)$/m);
  assert.deepEqual(JSON.parse(recipients[1]), { release: { requestedEvidence: question } });
  for (const other of [build, edits]) assert.doesNotMatch(handoffInstruction(run, other, other.prompt), /Handoff recipients:|Which tests failed/);
  const loc = resultFileLocation(run, audit);
  build.handoff = { summary: 'BUILD_OUTPUT', files: [{ change: 'added', path: 'build.log' }] };
  edits.handoff = { summary: 'EDITS_OUTPUT', files: [{ change: 'added', path: 'src/rollback.js' }] };
  for (const note of ['rollback.test.js failed on case R2.', null]) {
    files.set(loc.path, frame(loc, 'COMPLETE_AUDIT') + '\nHERDR_RECIPIENT_NOTES_' + loc.tag + ' ' + JSON.stringify({ release: note }));
    audit.handoff = await collectStepHandoff(run, audit);
    for (const mode of ['files', 'off']) {
      join.upstreamContext = mode;
      const delivered = packet();
      assert.ok(delivered.includes(loc.path) && delivered.includes(question));
      assert.match(delivered, note ? /failed on case R2/ : /No targeted note/);
      assert.doesNotMatch(delivered, /build\.log|### Build|BUILD_OUTPUT|EDITS_OUTPUT|COMPLETE_AUDIT/);
      assert.equal(delivered.includes('src/rollback.js'), mode === 'files');
    }
  }
});

test('child signals and incomplete helper groups cannot advance a parent or publish an early result', async () => {
  const { run, step } = fixture('custom-cli', 'remote'), runner = new Runner(), pending = [];
  const cx = { spawn(fn) { pending.push(fn(cx)); }, notify() {} };
  Object.assign(run, { owner: runner.owner, stepDelegation: true });
  Object.assign(step, { terminal: 'remote/root', status: 'running', submittedTurn: 1, launched: Date.now(), timeout: 20 });
  const done = { terminal: 'root', ended: true, reason: 'status', status: 'done', turn: 2 };
  const group = { terminal: 'root', ended: true, reason: 'children', children: [] };
  let latest = done, groupReads = 0;
  reset(async (cmd, args) => {
    if (cmd === 'sh') return json({});
    assert.equal(cmd, 'hc'); assert.equal(args[1], 'remote/root');
    if (args.includes('--children')) { groupReads++; return json(group); }
    return json(latest);
  }, { coreChildWait: true });
  state.set('herdr-workflows.runs.v1', [run]);
  const location = resultFileLocation(run, step);
  files.set(location.path, frame(location, 'Early result'));
  for (const terminal of ['child', 'other/root']) {
    await runner.accept(run.id, step.id, { ...done, terminal }, 1, cx);
  }
  assert.equal(groupReads, 0);
  // The helper was removed before the first group snapshot, and the parent
  // is already integrating its reply. Its earlier result must stay private.
  latest = { terminal: 'root', ended: false, reason: 'timeout', status: 'working', turn: 2 };
  await runner.accept(run.id, step.id, done, 1, cx);
  assert.equal(runner.get(run.id).steps[0].status, 'running');
  assert.equal(pending.length, 0);
  for (const status of ['blocked', 'error']) {
    group.children = [{ terminal: 'child', ended: true, reason: 'status', status }];
    await runner.accept(run.id, step.id, done, 1, cx);
    assert.equal(runner.get(run.id).steps[0].status, 'running');
    assert.equal(pending.length, 0);
  }
  group.children = [{ terminal: 'child', ended: true, reason: 'exit' }];
  latest = { ...done, turn: 3 };
  await runner.accept(run.id, step.id, done, 1, cx);
  assert.equal(pending.length, 0, 'A new parent turn needs a fresh helper check');
  files.set(location.path, frame(location, 'Parent verified the delegated evidence.'));
  await runner.accept(run.id, step.id, latest, 1, cx);
  await Promise.all(pending);
  assert.equal(runner.get(run.id).steps[0].handoff.result, 'Parent verified the delegated evidence.');
});

test('an outstanding helper wait cannot finish a cancelled or replaced attempt', async () => {
  for (const change of ['cancel', 'retry', 'owner']) {
    const runner = new Runner(), { run, step } = fixture();
    let release;
    reset(() => new Promise(resolve => { release = resolve; }), { coreChildWait: true });
    Object.assign(run, { owner: runner.owner, stepDelegation: true });
    Object.assign(step, { status: 'running', submittedTurn: 0, launched: Date.now(), timeout: 10 });
    state.set('herdr-workflows.runs.v1', [run]);
    const waiting = runner.accept(run.id, step.id, { terminal: step.terminal, ended: true, reason: 'status', status: 'done', turn: 1 }, 0,
      { spawn() { assert.fail('Stale wait must not start result collection'); } });
    if (change === 'retry') runner.update(run.id, step.id, { attempt: 1 });
    else runner.update(run.id, null, change === 'cancel' ? { cancelled: true } : { owner: 'other' });
    release(json({ terminal: step.terminal, ended: true, reason: 'children', children: [] }));
    await waiting;
    assert.equal(runner.get(run.id).steps[0].status, 'running');
  }
});
