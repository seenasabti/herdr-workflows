import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'herdr') return { url: new URL('./herdr-stub.js', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
const { reset, state, setAppHome } = await import('./herdr-stub.js');
const { Runner, RUNS, LIBRARY } = await import('../mods/herdr-workflows/runner.js');
const { saveCheckpoint } = await import('../mods/herdr-workflows/checkpoint.js');
const { runDirectory, stepDirectory, artifactPath, removeArtifactNotes, removeCreationRequests, artifactLocations, withArtifactWrite, ARTIFACT_WRITES, OWNERSHIP } = await import('../mods/herdr-workflows/artifacts.js');
const execute = promisify(execFile), result = value => ({ code: 0, stdout: JSON.stringify(value), stderr: '' });
const exists = async path => { try { await lstat(path); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
async function realExec(cmd, args, options) {
  try { const r = await execute(cmd, args, { cwd: options?.cwd, encoding: 'utf8' }); return { code: 0, stdout: r.stdout, stderr: r.stderr }; }
  catch (e) { return { code: e.code, stdout: e.stdout ?? '', stderr: e.stderr ?? String(e) }; }
}
async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), "workflow notes ' $()-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const run = { id: 'owned-run', workflow: 'owned-workflow', folder, machine: null };
  const step = { id: 'step' }, dir = join(folder, stepDirectory(run, step));
  await mkdir(dir, { recursive: true });
  return { folder, run, dir, location: { run: run.id, folder, machine: null } };
}
function context() {
  const pending = [], cx = { notify() {}, spawn(fn) { pending.push(fn(cx)); } };
  return { cx, async flush() { while (pending.length) await Promise.all(pending.splice(0)); } };
}
const agents = [{ key: 'codex', installed: true, name: 'Codex', run: ['codex'] }];
const workflow = { id: 'owned-workflow', name: 'Owned', steps: [{ id: 'a', name: 'A', prompt: 'Task', agent: 'codex', model: '', upstream: [], upstreamContext: 'off', timeout: 30 }] };

test('cleanup removes the whole run directory, including files agents wrote, preserving project files and other workflows', async t => {
  const { folder, run, dir, location } = await fixture(t); reset(realExec);
  const names = ['attempt-1.md', 'attempt-1-agent.md', 'attempt-2.md', 'attempt-2-agent.md', 'attempt-2-handoff.md', 'attempt-2-completed.md'];
  for (const name of names) await writeFile(join(dir, name), 'owned note');
  await writeFile(join(folder, 'project.txt'), 'project work'); await writeFile(join(dir, 'manual.md'), 'user notes');
  await writeFile(join(dir, 'attempt-draft.md'), 'user draft');
  const sibling = join(folder, runDirectory('other-run'), 'other-step'); await mkdir(sibling, { recursive: true });
  await writeFile(join(sibling, 'attempt-1.md'), 'other workflow');
  const outside = join(folder, 'outside.md'); await writeFile(outside, 'outside target'); await symlink(outside, join(dir, 'attempt-3.md'));
  await mkdir(join(dir, 'attempt-1-evidence/deep'), { recursive: true }); await writeFile(join(dir, 'attempt-1-evidence/deep/log.txt'), 'agent evidence');
  const cleanup = await removeArtifactNotes({ ...location, relative: '../../project.txt' });
  assert.equal(cleanup.removed, 10);
  assert.equal(await exists(join(folder, runDirectory(run.id))), false);
  assert.equal(await readFile(join(folder, 'project.txt'), 'utf8'), 'project work');
  assert.equal(await readFile(join(sibling, 'attempt-1.md'), 'utf8'), 'other workflow');
  assert.equal(await readFile(outside, 'utf8'), 'outside target');
});

test('cleanup can retain directories used by another agent while removing every file in them', async t => {
  const { folder, run, dir, location } = await fixture(t); reset(realExec);
  await writeFile(join(dir, 'attempt-1.md'), 'note'); await writeFile(join(dir, 'script.py'), 'agent file');
  assert.deepEqual(await removeArtifactNotes(location, true), { removed: 2 });
  assert.equal(await exists(dir), true); assert.equal(await exists(join(dir, 'attempt-1.md')), false); assert.equal(await exists(join(dir, 'script.py')), false);
  await writeFile(join(folder, 'data/user-settings.json'), '{}');
  await removeArtifactNotes(location);
  assert.equal(await exists(join(folder, runDirectory(run.id))), false);
  assert.equal(await exists(join(folder, 'data/user-settings.json')), true);
  assert.deepEqual(await removeArtifactNotes(location), { removed: 0 });
});

test('cleanup refuses symlinked data, workflow and run directories and unlinks a symlinked step, never deleting targets', async t => {
  for (const kind of ['data', 'herdr-workflows', 'run', 'step']) {
    const { folder, run, dir, location } = await fixture(t); reset(realExec);
    const external = await mkdtemp(join(tmpdir(), 'workflow-outside-')); t.after(() => rm(external, { recursive: true, force: true }));
    let replaced;
    if (kind === 'data') replaced = join(folder, 'data');
    if (kind === 'herdr-workflows') replaced = join(folder, 'data/herdr-workflows');
    if (kind === 'run') replaced = join(folder, runDirectory(run.id));
    if (kind === 'step') replaced = dir;
    await rm(replaced, { recursive: true }); await symlink(external, replaced);
    const note = join(external, 'attempt-1.md'); await writeFile(note, 'must survive');
    if (kind === 'step') { await removeArtifactNotes(location); assert.equal(await exists(replaced), false); }
    else await assert.rejects(removeArtifactNotes(location), /symlink/);
    assert.equal(await readFile(note, 'utf8'), 'must survive');
  }
});

test('artifact locations derive the owned directory instead of trusting saved report paths', () => {
  const roots = artifactLocations([], [{ id: '../bad/run', folder: '/worktree', machine: 'vps', relative: '/project' }]);
  assert.equal(roots.length, 1); assert.match(roots[0].relative, /^data\/herdr-workflows\/[a-zA-Z0-9_-]+$/);
  assert.deepEqual(roots[0], { run: '../bad/run', machine: null, folder: '/app/herdr', relative: roots[0].relative });
  assert.deepEqual(artifactLocations(roots, roots), roots);
  const cleaned = [{ ...roots[0], cleaned: true, removed: 3 }];
  assert.deepEqual(artifactLocations(cleaned, [{ id: '../bad/run' }]), cleaned);
});

test('cleanup removes result envelopes, partial writes and other files without following symlinks', async t => {
  const { folder, run, dir } = await fixture(t);
  const names = ['attempt-1-result.md', 'attempt-2-result.md.tmp', 'attempt-3-timeout-result.md', 'attempt-4-timeout-result.md.tmp'];
  for (const name of names) await writeFile(join(dir, name), 'owned result');
  const drafts = ['attempt-1.md.tmp', 'attempt-2-handoff.md.tmp', 'attempt-3-agent.md.tmp', 'attempt-4-completed.md.tmp'];
  for (const name of drafts) await writeFile(join(dir, name), 'user draft');
  await writeFile(join(dir, 'attempt-manual-result.md'), 'user note');
  const outside = join(folder, 'outside.txt'); await writeFile(outside, 'preserve');
  await symlink(outside, join(dir, 'attempt-5-result.md'));
  reset(realExec);
  const result = await removeArtifactNotes({ run: run.id, folder, machine: null });
  assert.equal(result.removed, 10);
  assert.equal(await exists(join(folder, runDirectory(run.id))), false);
  assert.equal(await readFile(outside, 'utf8'), 'preserve');
});

test('remote app-data results are written and cleaned on their owning host', async () => {
  const calls = [];
  reset(async (command, args, options) => { calls.push({ command, args, options }); return result({ removed: 1 }); });
  const remote = { id: 'remote-owned-run', workflow: 'remote-workflow', folder: '/project', machine: 'remote', artifactStore: { folder: '/desktop/app', machine: null },
    resultStore: { folder: '/remote/state/app', machine: 'remote' } };
  const relative = runDirectory(remote.id, 'appdata') + '/step-abc/attempt-1-result.md';
  await saveCheckpoint(remote, { relative, text: '' }, remote.resultStore);
  assert.match(calls[0].args[1], /'--on' 'remote'/);
  assert.match(calls[0].args[1], /\/remote\/state\/app\//);
  const roots = artifactLocations([], [remote]);
  await removeArtifactNotes(roots.find(root => root.machine === 'remote'));
  assert.equal(calls.at(-1).options.on, 'remote');
});

test('deletion removes notes for pruned runs and retries cleanup failures without forgetting their worktrees', async () => {
  let fail = true;
  const cleanups = [];
  reset(async (cmd, args, options) => {
    if (cmd === 'hc' && args[0] === 'ls') return result({ terminals: [] });
    if (cmd === 'sh') { cleanups.push({ args, options }); return fail ? { code: 1, stdout: '', stderr: 'permission denied removing notes' } : result({ removed: 4 }); }
    assert.fail('Unexpected command');
  });
  state.set(LIBRARY, [workflow]);
  const r = new Runner(), ctx = context(), run = r.start(workflow, agents);
  assert.equal(state.get(OWNERSHIP)[workflow.id][0].folder, '/worktree');
  state.set(RUNS, []); r.deleteWorkflow(workflow.id, ctx.cx); await ctx.flush();
  assert.equal(r.deletion(workflow.id).state, 'failed'); assert.match(r.deletion(workflow.id).error, /permission denied/);
  assert.equal(state.get(LIBRARY).length, 1); assert.equal(state.get(OWNERSHIP)[workflow.id].length, 1);
  fail = false; r.deleteWorkflow(workflow.id, ctx.cx); await ctx.flush();
  assert.deepEqual(Object.keys(r.deletion(workflow.id)).sort(), ['detail', 'finished', 'id', 'name', 'state', 'updated']);
  assert.equal(r.deletion(workflow.id).state, 'complete');
  assert.deepEqual(state.get(LIBRARY), []); assert.equal(state.get(OWNERSHIP)[workflow.id], undefined);
  assert.equal(cleanups.at(-1).args[3], '/app/herdr'); assert.equal(cleanups.at(-1).args[4], runDirectory(run.id, 'appdata', 'herdr-workflows'));
});

test('deletion waits for an in-flight write and tombstones prevent notes being recreated afterward', async () => {
  let release, cleanups = 0;
  reset(async (cmd, args) => {
    if (cmd === 'hc' && args[0] === 'ls') return result({ terminals: [] });
    if (cmd === 'sh') { cleanups++; return result({ removed: 1 }); }
    assert.fail('Unexpected command');
  });
  state.set(LIBRARY, [workflow]);
  const r = new Runner(), ctx = context(), run = r.start(workflow, agents);
  const write = withArtifactWrite(run, () => new Promise(resolve => { release = resolve; }));
  r.deleteWorkflow(workflow.id, ctx.cx); await ctx.flush();
  assert.equal(r.deletion(workflow.id).state, 'queued'); assert.equal(cleanups, 0); assert.equal(state.get(LIBRARY).length, 1);
  await assert.rejects(saveCheckpoint(run, { relative: 'ignored', text: 'late' }), /deletion has started/);
  release(); await write; r.tick(ctx.cx); await ctx.flush();
  assert.equal(r.deletion(workflow.id).state, 'complete'); assert.equal(cleanups, 1);
  await assert.rejects(saveCheckpoint(run, { relative: 'ignored', text: 'late' }), /deletion has started/);
  assert.equal(cleanups, 1); assert.deepEqual(state.get(ARTIFACT_WRITES), {});
});

test('a reloaded writer lease can expire safely before note cleanup resumes', async () => {
  reset(async (cmd, args) => cmd === 'sh' ? result({ removed: 0 }) : result({ terminals: [] }));
  state.set(LIBRARY, [workflow]);
  const r = new Runner(), ctx = context(); r.start(workflow, agents);
  state.set(ARTIFACT_WRITES, { abandoned: { workflow: workflow.id, expires: Date.now() - 1 } });
  r.deleteWorkflow(workflow.id, ctx.cx); await ctx.flush();
  assert.equal(r.deletion(workflow.id).state, 'complete'); assert.deepEqual(state.get(ARTIFACT_WRITES), {});
});

test('a run that history no longer lists is found from its labeled agent and its notes are removed', async () => {
  const cleaned = [];
  reset(async (cmd, args) => {
    if (cmd === 'sh') { cleaned.push(args.slice(3, 5)); return result({ removed: 2 }); }
    if (args[0] === 'ls') return result({ terminals: args.at(-1) === `herdr-workflows.workflow=${workflow.id}` ? [{ address: 'pruned' }] : [] });
    if (args[0] === 'get') return result({ address: 'pruned', state: 'finished', cwd: '/worktree', labels: { 'herdr-workflows.workflow': workflow.id, 'herdr-workflows.run': 'pruned-run' } });
    if (args[0] === 'rm') return result(null);
    assert.fail('Unexpected command');
  });
  state.set(LIBRARY, [workflow]);
  const r = new Runner(), ctx = context(); r.deleteWorkflow(workflow.id, ctx.cx); await ctx.flush();
  assert.equal(r.deletion(workflow.id).state, 'complete'); assert.deepEqual(cleaned, [['/app/herdr', runDirectory('pruned-run')]]);
});

test('new app-data notes stay outside the project and deletion preserves other Herdr data', async t => {
  const { folder, run, dir } = await fixture(t); reset(realExec);
  const app = join(folder, 'Herdr app data'), external = { ...run, machine: 'remote', artifactStore: { folder: app, machine: null } };
  const step = { id: 'step' }, report = artifactPath(external, stepDirectory(external, step) + '/attempt-1.md');
  await mkdir(join(app, stepDirectory(external, step)), { recursive: true });
  await writeFile(report, 'external note'); await writeFile(join(dir, 'attempt-1.md'), 'note in another app home');
  await writeFile(join(app, 'data/unrelated.json'), '{}');
  const location = artifactLocations([], [external])[0];
  assert.equal(location.machine, null); assert.equal(location.folder, app);
  await removeArtifactNotes(location);
  assert.equal(await exists(report), false); assert.equal(await exists(join(dir, 'attempt-1.md')), true);
  assert.equal(await exists(join(app, 'data/unrelated.json')), true); assert.equal(await exists(join(app, 'data')), true);
});

test('app-data writers stay local for remote workflows and reject paths outside the owned run', async () => {
  const writes = [];
  reset(async (cmd, args) => { writes.push([cmd, ...args]); return result({}); });
  const r = new Runner(), run = r.start(workflow, agents); run.machine = 'remote';
  const relative = stepDirectory(run, { id: 'a' }) + '/attempt-1.md';
  await saveCheckpoint(run, { relative, text: 'handoff' });
  assert.match(writes[0][2], /\/app\/herdr\/data\/herdr-workflows\//); assert.doesNotMatch(writes[0][2], /'--on'/);
  await assert.rejects(saveCheckpoint(run, { relative: runDirectory(run.id, 'appdata') + '/../project.md', text: 'unsafe' }), /outside this run/);
  assert.equal(writes.length, 1);
});

test('deletion removes the creation request, receipt and replies only when the receipt names the workflow', async t => {
  const app = await mkdtemp(join(tmpdir(), 'workflow-app-')); t.after(() => rm(app, { recursive: true, force: true }));
  reset(realExec); setAppHome(app);
  const requests = join(app, 'data/herdr-workflows/requests'); await mkdir(requests, { recursive: true });
  const receipt = id => JSON.stringify({ requestId: id, status: 'created', workflowId: 'wf-' + id }, null, 2);
  for (const id of ['owned1', 'other2']) {
    await writeFile(join(requests, `${id}.json`), '{}'); await writeFile(join(requests, `${id}.result.json`), receipt(id));
    await writeFile(join(requests, `${id}.d1.reply.json`), '{}'); await writeFile(join(requests, `${id}.d2.reply.json`), '{}');
  }
  await writeFile(join(requests, 'mismatch3.json'), '{}');
  await writeFile(join(requests, 'mismatch3.result.json'), JSON.stringify({ workflowId: 'wf-someone-else' }, null, 2));
  assert.deepEqual(await removeCreationRequests('wf-owned1'), { removed: 4 });
  for (const name of ['owned1.json', 'owned1.result.json', 'owned1.d1.reply.json', 'owned1.d2.reply.json']) assert.equal(await exists(join(requests, name)), false);
  assert.deepEqual(await removeCreationRequests('wf-mismatch3'), { removed: 0 });
  assert.equal(await exists(join(requests, 'mismatch3.json')), true);
  assert.deepEqual(await removeCreationRequests('owned-workflow'), { removed: 0 });
  assert.deepEqual(await removeCreationRequests('wf-../other2'), { removed: 0 });
  assert.equal(await exists(join(requests, 'other2.json')), true);
});

test('deleting a created workflow also cleans its creation request', async () => {
  const calls = [];
  reset(async (cmd, args) => {
    if (cmd === 'hc' && args[0] === 'ls') return result({ terminals: [] });
    if (cmd === 'sh') { calls.push(args); return result({ removed: 1 }); }
    assert.fail('Unexpected command');
  });
  const created = { ...workflow, id: 'wf-abc123' };
  state.set(LIBRARY, [created]);
  const r = new Runner(), ctx = context(); r.start(created, agents);
  r.deleteWorkflow(created.id, ctx.cx); await ctx.flush();
  assert.equal(r.deletion(created.id).state, 'complete');
  const request = calls.find(args => args[2] === 'herdr-workflows-request-cleanup');
  assert.deepEqual(request.slice(3), ['/app/herdr/data/herdr-workflows/requests', 'abc123', 'wf-abc123']);
});

test('deletion treats a terminal Core no longer has as already removed', async () => {
  const calls = [];
  reset(async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'sh') return result({ removed: 0 });
    if (args[0] === 'ls') return result({ terminals: [{ address: 't72' }] });
    if (args[0] === 'get') return { code: 3, stdout: JSON.stringify({ error: { kind: 'not_found', message: 'no terminal "t72"', hint: 'see `hc ls --all`' } }), stderr: '' };
    assert.fail('Unexpected command');
  });
  state.set(LIBRARY, [workflow]);
  const r = new Runner(), ctx = context(); r.deleteWorkflow(workflow.id, ctx.cx); await ctx.flush();
  assert.equal(r.deletion(workflow.id).state, 'complete');
  assert.ok(!calls.some(c => c[0] === 'hc' && ['kill', 'rm'].includes(c[1])));
});

test('older finished deletion records are trimmed to their tombstone on the next tick', () => {
  reset(async () => result({ terminals: [] }));
  state.set('herdr-workflows.deletions.v1', { old: { id: 'old', name: 'Old', state: 'complete', targets: { t1: {} }, artifactRoots: [{}], runIds: ['r'], machines: [null], finished: 5 } });
  const r = new Runner(), ctx = context(); r.tick(ctx.cx);
  assert.deepEqual(r.deletion('old'), { id: 'old', name: 'Old', state: 'complete', detail: 'Workflow, runs, agents and all their data deleted', finished: 5, updated: r.deletion('old').updated });
});
