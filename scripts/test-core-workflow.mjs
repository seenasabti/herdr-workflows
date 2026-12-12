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
  `import {files, spaces as stubSpaces} from ${JSON.stringify(stubURL)};`,
  `import {readFile} from 'node:fs/promises';`,
  `export const readTextFile = async path => files.has(path) ? files.get(path) : readFile(path,'utf8').catch(error => { if(error.code==='ENOENT') return null; throw error; });`,
  `export const appHome = () => ${JSON.stringify(join(root, 'app'))};`,
  `export const focused = () => ({space:'test-space',cwd:${JSON.stringify(project)}});`,
  `export const spaces = () => [{...stubSpaces()[0],id:'test-space',name:'Isolated Core test',folder:${JSON.stringify(project)}}];`
].join('\n'));
registerHooks({ resolve(specifier, context, next) {
  return specifier === 'herdr' ? { url: pathToFileURL(adapter).href, shortCircuit: true } : next(specifier, context);
} });
const { reset, state, files, setFileWriter, setTabs, uiActions } = await import(stubURL);
const { consumeCreationRequest, creationPaths } = await import('../mods/herdr-workflows/creation.js');
const { Runner, LIBRARY } = await import('../mods/herdr-workflows/runner.js');
const created = [], tabs = [], logs = new Map(), submitted = new Map(), terminalReads = [], helperWaits = [], startupRefusals = [];
const core = async args => JSON.parse((await execute('hc', args, { timeout: 15000 })).stdout);

await execute('git', ['init', '--quiet', project]);
await writeFile(join(project, 'README.md'), '# Isolated workflow protocol fixture\n');
const initialStatus = (await execute('git', ['status', '--porcelain'], { cwd: project })).stdout;
reset(async (command, args, options = {}) => {
  if (command === 'herdr-app') {
    const spec = JSON.parse(args[2]), log = join(root, `agent-${created.length}.json`);
    assert.equal(spec.folder, project);
    const terminal = await core(['run', '--bg', '--json', '--no-parent', '--no-notify', '--cwd', project, '--', 'python3', fixture, log, ...(created.length === 0 ? ['--busy-startup'] : [])]);
    created.push(terminal.address); logs.set(terminal.address, log);
    const tab = 'test-' + created.length;
    tabs.push({ id: tab, name: spec.name }); setTabs(tabs);
    return { code: 0, stdout: JSON.stringify({ terminal: terminal.address, tab }), stderr: '' };
  }
  const sending = command === 'hc' && args[0] === 'send';
  if (command === 'hc' && args[0] === 'read') terminalReads.push(args);
  try {
    const result = await execute(command, args, { cwd: options.cwd, timeout: options.timeout ?? 15000, maxBuffer: 2 * 1024 * 1024 });
    if (sending) {
      assert.ok(!submitted.has(args.at(-2)), 'One accepted prompt per terminal');
      submitted.set(args.at(-2), args.at(-1));
    }
    if (command === 'hc' && args.includes('--children')) helperWaits.push(JSON.parse(result.stdout));
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    if (sending && args.at(-2) === created[0]) {
      const diagnostic = JSON.parse(error.stderr || error.stdout || '{}').error;
      if (diagnostic?.kind === 'unavailable' && diagnostic.message.includes('its output has not settled')) {
        startupRefusals.push(args);
        await writeFile(logs.get(created[0]) + '.settle', '');
      }
    }
    return { code: typeof error.code === 'number' ? error.code : 1, stdout: error.stdout ?? '', stderr: error.stderr ?? String(error) };
  }
}, { coreChildWait: true });
setFileWriter(null);
try {
  const steps = [
    ['map', []], ['audit', ['map']], ['keyboard', ['map']], ['report', ['map', 'audit', 'keyboard']]
  ].map(([id, upstream], i) => ({ id, name: id, agent: 'fixture-' + i, upstream, timeout: 1,
    prompt: `TASK_ID=${id}\nAnalyze usability evidence for this isolated fixture. Do not change project files.` }));
  steps[3].upstreamRequests = { map: null, audit: 'Which observation did the linked helper verify?' };
  const request = { schemaVersion: 1, requestId: 'core-lifecycle', workflow: { name: 'Isolated usability workflow', steps } };
  files.set(creationPaths(join(root, 'app'), request.requestId).request, JSON.stringify(request));
  assert.equal((await consumeCreationRequest(request.requestId, 'first')).status, 'created');
  assert.equal((await consumeCreationRequest(request.requestId, 'retry')).status, 'created');
  assert.equal(state.get(LIBRARY).length, 1);
  const runner = new Runner(), run = runner.start(state.get(LIBRARY)[0], steps.map(step => ({ key: step.agent, installed: true, run: ['python3', fixture] })));
  const pending = [], cx = { notify() {}, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)), spawn(fn) { pending.push(fn(cx)); } };
  for (let tick = 0; tick < 30 && runner.get(run.id).steps.some(step => step.status !== 'complete'); tick++) {
    runner.tick(cx);
    while (pending.length) await Promise.all(pending.splice(0));
  }
  const result = runner.get(run.id);
  assert.ok(result.steps.every(step => step.status === 'complete'), JSON.stringify(result.steps.map(step => [step.id, step.status, step.detail])));
  assert.equal(created.length, steps.length); assert.equal(submitted.size, steps.length);
  assert.ok(startupRefusals.length >= 1);
  assert.ok(startupRefusals.every(args => args.at(-2) === created[0] && args.at(-1) === submitted.get(created[0])),
    'A refused startup send must retry the same prompt in the same terminal.');
  assert.equal(terminalReads.length, 0, 'Result collection must not scrape terminal output');
  const titles = new Map(uiActions.filter(action => action.name === 'tab.rename').map(({ args }) => [args.id, args.name]));
  const reports = await Promise.all(result.steps.map(step => readFile(step.handoff.path, 'utf8')));
  const received = await Promise.all(result.steps.map(async step => JSON.parse(await readFile(logs.get(step.terminal), 'utf8')).prompt));
  for (let i = 0; i < received.length; i++) {
    assert.equal(titles.get(result.steps[i].tab), `0${i + 1} · ${steps[i].name} · ${run.name}`);
    const delivered = received[i].replaceAll('\r', '');
    const envelope = /^<hc from="[^"<>\n]+">([\s\S]*)<\/hc>$/.exec(delivered);
    assert.equal(envelope ? envelope[1] : delivered, submitted.get(result.steps[i].terminal).replaceAll('\r', ''));
    assert.match(reports[i], new RegExp('RESULT_' + steps[i].id));
    assert.equal(result.steps[i].handoff.resultSource.kind, 'result_file');
  }
  assert.match(received[1], /RESULT_map for audit/);
  assert.match(received[2], /RESULT_map for keyboard/);
  assert.doesNotMatch(received[1], /RESULT_map for keyboard|Evidence item/);
  assert.doesNotMatch(received[2], /RESULT_map for audit|Evidence item/);
  assert.doesNotMatch(received[1], /RESULT_keyboard/); assert.doesNotMatch(received[2], /RESULT_audit/);
  assert.match(received[1], /Which observation did the linked helper verify/);
  assert.doesNotMatch(received[2], /Which observation did the linked helper verify/);
  assert.doesNotMatch(received[3], /RESULT_map|### map\n/);
  for (const parent of ['audit', 'keyboard']) assert.ok(received[3].includes('RESULT_' + parent));
  assert.ok(helperWaits.some(wait => wait.terminal === result.steps[1].terminal && !wait.ended && wait.children.some(child => child.reason === 'running')),
    'The runner must keep the audit open while its linked helper is working.');
  const delegated = await readFile(logs.get(result.steps[1].terminal) + '.evidence', 'utf8');
  assert.match(reports[1], new RegExp(delegated));
  assert.ok(received[3].includes(delegated), 'The report must receive the evidence verified by the audit parent.');
  const final = result.steps.at(-1).handoff;
  assert.equal(final.fileSaved, true);
  assert.match(reports.at(-1), /END_RESULT_report/);
  assert.equal(await readFile(join(project, 'README.md'), 'utf8'), '# Isolated workflow protocol fixture\n');
  assert.equal((await execute('git', ['status', '--porcelain'], { cwd: project })).stdout, initialStatus, 'automatic workflow notes must stay outside the project');
  await writeFile(join(root, 'result.json'), JSON.stringify({ status: 'passed', steps: result.steps.map((step, i) => ({ id: step.id, status: step.status, tab: titles.get(step.tab), reportChars: reports[i].length })), nativeCore: true, modelCalls: 0 }, null, 2));
  console.log('Passed: same-terminal startup recovery, two simultaneous audit agents and a join across four steps, one real linked Core helper, verified delegated evidence, delayed durable results, zero terminal scraping, parent context, saved final report.');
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
