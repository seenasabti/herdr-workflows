import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
const { installCursorHook, HOOK_EVENTS } = await import('../scripts/install-cursor-hook.mjs');
const { cursorStatusHook } = await import('../mods/herdr-workflows/discovery.js');
const run = promisify(execFile);
const SCRIPT = new URL('../scripts/cursor-herdr-status.sh', import.meta.url).pathname;

test('the installer adds the status hook beside existing hooks, once, and Workflows recognizes it', async t => {
  const home = await mkdtemp(join(tmpdir(), "cursor home '"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, '.cursor'));
  const mine = { command: './hooks/format.sh' };
  const before = JSON.stringify({ version: 1, hooks: { stop: [mine], afterFileEdit: [mine] } });
  await writeFile(join(home, '.cursor', 'hooks.json'), before);

  const first = await installCursorHook({ home });
  assert.equal(first.changed, true);
  assert.equal(await readFile(first.backup, 'utf8'), before, 'the previous file is kept');
  const config = JSON.parse(await readFile(first.file, 'utf8'));
  assert.deepEqual(config.hooks.afterFileEdit, [mine]);
  assert.deepEqual(config.hooks.stop[0], mine, 'other hooks on the same event stay first');
  // Cursor runs each command through a shell: the quoted path must survive the space and quote in this home.
  const env = { ...process.env }; delete env.HC_TERMINAL_ID;
  for (const [event, state] of Object.entries(HOOK_EVENTS)) {
    const command = config.hooks[event].at(-1).command;
    assert.ok(command.endsWith(` ${state}`));
    const { stdout } = await new Promise((resolve, reject) => {
      const child = execFile('sh', ['-c', command], { env }, (error, stdout) => error ? reject(error) : resolve({ stdout }));
      child.stdin.end('{}');
    });
    assert.equal(stdout, state === 'working' ? '{"continue":true}\n' : '{}\n');
  }
  assert.ok((await stat(first.script)).mode & 0o100, 'the script is executable');
  assert.equal(cursorStatusHook(JSON.stringify(config)), true);

  const again = await installCursorHook({ home });
  assert.equal(again.changed, false, 'running it again changes nothing');
  assert.equal(JSON.parse(await readFile(again.file, 'utf8')).hooks.stop.length, 2);
});

test('the installer creates the hooks file and refuses to rewrite one it cannot read', async t => {
  const home = await mkdtemp(join(tmpdir(), 'cursor-home-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const fresh = await installCursorHook({ home });
  assert.equal(fresh.backup, null);
  assert.equal(JSON.parse(await readFile(fresh.file, 'utf8')).version, 1);
  await writeFile(fresh.file, '{ not json');
  await assert.rejects(installCursorHook({ home }), /not valid JSON/);
  assert.equal(await readFile(fresh.file, 'utf8'), '{ not json');
});

test('outside Herdr the hook only answers Cursor, and a submitted prompt may continue', async () => {
  const env = { ...process.env }; delete env.HC_TERMINAL_ID;
  const hook = (state, input) => new Promise((resolve, reject) => {
    const child = execFile('sh', [SCRIPT, state], { env }, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin.end(input);
  });
  assert.equal(await hook('working', '{"prompt":"hi"}'), '{"continue":true}\n');
  assert.equal(await hook('idle', '{"status":"error"}'), '{}\n');
  await run('sh', ['-n', SCRIPT]);
});
