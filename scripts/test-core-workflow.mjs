// Exercises the real installed Core transport with temporary simulated agents.
// The native window and model providers are not used.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile), repo = dirname(dirname(fileURLToPath(import.meta.url)));
const root = await mkdtemp(join(tmpdir(), 'herdr-workflows-core-'));
const project = join(root, 'project');
await mkdir(project);
const fixture = join(repo, 'scripts/fixtures/workflow-agent.py');
const stubURL = pathToFileURL(join(repo, 'tests/herdr-stub.js')).href;
const adapter = join(root, 'adapter.mjs');
await writeFile(adapter, [
  `export * from ${JSON.stringify(stubURL)};`,
  `export const appHome = () => ${JSON.stringify(join(root, 'app'))};`,
  `export const focused = () => ({space:'test-space',cwd:${JSON.stringify(project)}});`,
  `export const spaces = () => [{id:'test-space',name:'Isolated Core test',folder:${JSON.stringify(project)},machine:null,active:true,tabs:[]}];`
].join('\n'));
registerHooks({ resolve(specifier, context, next) {
  return specifier === 'herdr' ? { url: pathToFileURL(adapter).href, shortCircuit: true } : next(specifier, context);
} });
const { reset, state, files, setFileWriter } = await import(stubURL);
const { consumeCreationRequest, creationPaths } = await import('../mods/herdr-workflows/creation.js');
const { Runner, LIBRARY } = await import('../mods/herdr-workflows/runner.js');
const created = [], logs = [], submitted = [];
const core = async args => JSON.parse((await execute('hc', args, { timeout: 15000 })).stdout);

await execute('git', ['init', '--quiet', project]);
await writeFile(join(project, 'README.md'), '# Isolated workflow protocol fixture\n');
const initialStatus = (await execute('git', ['status', '--porcelain'], { cwd: project })).stdout;
reset(async (command, args, options = {}) => {
  if (command === 'herdr-app') {
    const spec = JSON.parse(args[2]), log = join(root, `agent-${created.length}.json`);
    assert.equal(spec.folder, project);
    const terminal = await core(['run', '--bg', '--json', '--no-parent', '--no-notify', '--cwd', project, '--', 'python3', fixture, log]);
    created.push(terminal.address); logs.push(log);
    return { code: 0, stdout: JSON.stringify({ terminal: terminal.address, tab: 'test-' + created.length }), stderr: '' };
  }
  if (command === 'hc' && args[0] === 'send') submitted.push(args.at(-1));
  try {
    const result = await execute(command, args, { cwd: options.cwd, timeout: options.timeout ?? 15000, maxBuffer: 2 * 1024 * 1024 });
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    return { code: typeof error.code === 'number' ? error.code : 1, stdout: error.stdout ?? '', stderr: error.stderr ?? String(error) };
  }
});
setFileWriter(null);
try {
  const steps = [
    ['map', []], ['audit', ['map']], ['report', ['map', 'audit']]
  ].map(([id, upstream]) => ({ id, name: id, agent: 'fixture', upstream, timeout: 1,
    prompt: `TASK_ID=${id}\nAnalyze usability evidence for this isolated fixture. Do not change project files.` }));
  const request = { schemaVersion: 1, requestId: 'core-lifecycle', workflow: { name: 'Isolated usability workflow', steps } };
  files.set(creationPaths(join(root, 'app'), request.requestId).request, JSON.stringify(request));
  assert.equal((await consumeCreationRequest(request.requestId, 'first')).status, 'created');
  assert.equal((await consumeCreationRequest(request.requestId, 'retry')).status, 'created');
  assert.equal(state.get(LIBRARY).length, 1);
  const runner = new Runner(), run = runner.start(state.get(LIBRARY)[0], [{ key: 'fixture', installed: true, run: ['python3', fixture] }]);
  const pending = [], cx = { notify() {}, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)), spawn(fn) { pending.push(fn(cx)); } };
  for (let tick = 0; tick < 30 && runner.get(run.id).steps.some(step => step.status !== 'complete'); tick++) {
    runner.tick(cx);
    while (pending.length) await Promise.all(pending.splice(0));
  }
  const result = runner.get(run.id);
  assert.ok(result.steps.every(step => step.status === 'complete'), JSON.stringify(result.steps.map(step => [step.id, step.status, step.detail])));
  assert.equal(created.length, 3); assert.equal(submitted.length, 3);
  const received = await Promise.all(logs.map(async path => JSON.parse(await readFile(path, 'utf8')).prompt));
  for (let i = 0; i < received.length; i++) {
    assert.equal(received[i].replaceAll('\r', ''), submitted[i].replaceAll('\r', ''));
    assert.match(result.steps[i].handoff.summary, new RegExp('RESULT_' + steps[i].id));
  }
  assert.match(received[1], /RESULT_map/);
  assert.match(received[2], /RESULT_map/); assert.match(received[2], /RESULT_audit/);
  const final = result.steps.at(-1).handoff;
  assert.equal(final.fileSaved, true);
  assert.match(await readFile(final.path, 'utf8'), /END_RESULT_report/);
  assert.equal(await readFile(join(project, 'README.md'), 'utf8'), '# Isolated workflow protocol fixture\n');
  assert.equal((await execute('git', ['status', '--porcelain'], { cwd: project })).stdout, initialStatus, 'automatic workflow notes must stay outside the project');
  await writeFile(join(root, 'result.json'), JSON.stringify({ status: 'passed', steps: result.steps.map(step => ({ id: step.id, status: step.status, summaryChars: step.handoff.summary.length })), nativeCore: true, modelCalls: 0 }, null, 2));
  console.log('Passed: creation and retry, three fresh Core agents, delayed long replies, parent context, saved final report.');
  console.log('Artifacts: ' + root);
} finally {
  const cleanupErrors = [];
  for (const address of created) {
    for (const command of ['kill', 'rm']) {
      try { await core([command, address]); }
      catch (error) { cleanupErrors.push(`${command} ${address}: ${error.message}`); }
    }
  }
  if (cleanupErrors.length) throw new Error('Temporary Core cleanup failed: ' + cleanupErrors.join('; '));
}
