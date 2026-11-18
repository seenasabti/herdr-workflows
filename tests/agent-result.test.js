import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, next) {
  return specifier === 'herdr' ? { url: new URL('./herdr-stub.js', import.meta.url).href, shortCircuit: true } : next(specifier, context);
} });
const { reset } = await import('./herdr-stub.js');
const { READ_CODEX_RESULT, readAgentResult } = await import('../mods/herdr-workflows/agent-result.js');
const { collectStepHandoff, handoffLocation } = await import('../mods/herdr-workflows/context.js');

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'workflow-completion-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const request = { folder: '/selected/project', prompt: 'EXACT delivered task with its attempt tag', launched: Date.now() - 1000, tag: 'test' };
  const date = new Date(request.launched).toISOString().slice(0, 10).replaceAll('-', '/');
  const directory = join(home, 'sessions', date); mkdirSync(directory, { recursive: true });
  const response = 'HERDR_HANDOFF_BEGIN_test\nSETUP-1: preserve `project = HELP AND priority = High`.\n\n| ID | Evidence |\n|---|---|\n| ACCESS-3 | [focus](src/form.tsx:32) |\nHERDR_HANDOFF_END_test';
  const message = (role, text, phase) => ({ type: 'response_item', payload: { type: 'message', role, phase, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } });
  const rows = (options = {}) => [
    { type: 'session_meta', payload: { cwd: options.folder ?? request.folder } },
    message('assistant', response, 'final_answer'), // A preceding turn is never the requested result.
    message('user', options.prompt ?? request.prompt),
    message('assistant', 'Commentary is not a result.', 'commentary'),
    message('assistant', response, 'final_answer'),
    ...(options.pending ? [] : [{ type: 'event_msg', payload: { type: 'task_complete', last_agent_message: options.completed ?? response } }])
  ];
  const write = (name = 'rollout.jsonl', options = {}) => {
    const path = join(directory, name); writeFileSync(path, (options.rows ?? rows(options)).map(x => JSON.stringify(x)).join('\n') + '\n' + (options.tail ?? '')); return path;
  };
  const execute = (command = 'python3', args = ['-c', READ_CODEX_RESULT, JSON.stringify(request)]) => {
    const r = spawnSync(command, args, { env: { ...process.env, CODEX_HOME: home }, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 });
    assert.equal(r.status, 0, r.stderr); return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  return { request, response, rows, message, write, execute, read: () => JSON.parse(execute().stdout) };
}

test('completed records preserve the full Markdown reply despite missing or scrolled terminal output', t => {
  const f = fixture(t), path = f.write('rollout.jsonl', { tail: '{"an incomplete append' });
  assert.deepEqual(f.read(), { state: 'captured', text: f.response, path });
});

test('a matching prompt needs its own final answer and matching completion, never commentary or an older turn', t => {
  const f = fixture(t);
  f.write('rollout.jsonl', { pending: true }); assert.equal(f.read().state, 'pending');
  f.write('rollout.jsonl', { completed: 'Another turn finished' }); assert.equal(f.read().state, 'pending');
});

test('clarification can finish a blocked task, while later unrelated turns cannot replace its tagged completion', t => {
  const f = fixture(t), rows = f.rows({ pending: true }).slice(0, -1);
  const done = text => ({ type: 'event_msg', payload: { type: 'task_complete', last_agent_message: text } });
  const question = 'Should I use HERDR_HANDOFF_BEGIN_test and HERDR_HANDOFF_END_test for this project?';
  rows.push(f.message('assistant', question, 'final_answer'), done(question),
    f.message('user', 'Use the selected project.'), f.message('assistant', f.response, 'final_answer'), done(f.response),
    f.message('user', 'Now an unrelated question.'), f.message('assistant', 'Unrelated result', 'final_answer'), done('Unrelated result'));
  f.write('rollout.jsonl', { rows }); assert.equal(f.read().text, f.response);
});

test('other worktrees, quoted prompts and ambiguous duplicate sessions cannot certify a result', t => {
  const f = fixture(t);
  f.write('wrong-folder.jsonl', { folder: '/other/project' });
  f.write('quoted.jsonl', { prompt: 'Review this quoted task: ' + f.request.prompt });
  assert.equal(f.read().state, 'missing');
  f.write('one.jsonl'); f.write('two.jsonl'); assert.equal(f.read().state, 'ambiguous');
});

test('result collection prefers durable records, uses the agent machine and retains original file-change evidence on recapture', async t => {
  const f = fixture(t), path = f.write();
  const step = { id: 'setup', name: 'Setup', upstream: [], attempt: 0, agent: 'codex', submittedPrompt: f.request.prompt, launched: f.request.launched, terminal: 'remote/t1' };
  const child = { id: 'synth', upstream: ['setup'], upstreamContext: 'summary_files' };
  const run = { id: 'run', workflow: 'workflow', folder: f.request.folder, machine: 'remote', captureResults: true,
    artifactStore: { kind: 'appdata', folder: '/app', namespace: 'herdr-workflows' }, steps: [step, child] };
  const tag = handoffLocation(run, step).handoffTag;
  reset(async (command, args, options) => {
    if (command === 'python3') {
      assert.equal(options.on, 'remote');
      const output = JSON.parse(f.execute(command, args).stdout);
      output.text = output.text.replaceAll('_test', '_' + tag);
      return { code: 0, stdout: JSON.stringify(output), stderr: '' };
    }
    if (command === 'sh') return { code: 0, stdout: '', stderr: '' };
    assert.fail('Do not read a rendered terminal, rerun an agent, or rescan Git: ' + command);
  });
  const originalFiles = [{ path: 'src/old.ts', change: 'modified' }];
  const report = await collectStepHandoff(run, step, () => true, async () => {}, { root: '/original/root', files: originalFiles, warnings: [] });
  assert.equal(report.result, f.response.split('\n').slice(1, -1).join('\n'));
  assert.deepEqual(report.files, originalFiles); assert.equal(report.root, '/original/root');
  assert.deepEqual(report.resultSource, { kind: 'codex_session', path });
  assert.equal(report.summaryStatus, 'captured'); assert.equal(report.notesFileSaved, true);
});

test('a durable record with wrong delimiters is rejected even if a terminal could claim success', async () => {
  reset(async (command) => {
    assert.equal(command, 'python3');
    return { code: 0, stdout: JSON.stringify({ state: 'captured', text: 'HERDR_HANDOFF_BEGIN_other\nWrong attempt\nHERDR_HANDOFF_END_other', path: '/record' }), stderr: '' };
  });
  const result = await readAgentResult({ folder: '/project' }, { agent: 'codex', submittedPrompt: 'task', launched: 1 }, 'test');
  assert.equal(result.state, 'invalid'); assert.equal(result.text, null);
});
