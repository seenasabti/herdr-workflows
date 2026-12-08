import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const { category, sessionStats, runSessions, runReport, formatReport, transcriptFolder, chooseRun } = await import('../scripts/context-report.mjs');
const { stepDirectory } = await import('../mods/herdr-workflows/paths.js');

const run = { id: 'run-1', name: 'Release', folder: '/work/app', created: 2, steps: [
  { id: 'plan', name: 'Plan', attempt: 0, status: 'complete', argv: ['claude'], upstream: [] },
  { id: 'build', name: 'Build', attempt: 1, status: 'complete', argv: ['claude'], upstream: ['plan'] },
  { id: 'docs', name: 'Docs', attempt: 0, status: 'queued', argv: ['claude'], upstream: ['build'] }
] };
const prompt = (step, attempt, extra = '') => [
  '## Workflow execution context', `Workflow: "${run.name}"`, `Your step: "${step.id}" ("${step.name}"); attempt ${attempt}.`,
  extra, '## Your task', '', `Write the result to /app/${stepDirectory(run, step)}/attempt-${attempt}-result.md`
].join('\n');
const user = (content, more = {}) => ({ type: 'user', message: { role: 'user', content }, ...more });
const assistant = (id, total, tools = [], more = {}) => ({ type: 'assistant', message: { id, usage: { input_tokens: 10, cache_creation_input_tokens: total - 110, cache_read_input_tokens: 100 }, content: tools }, ...more });
const call = (id, name, input) => ({ type: 'tool_use', id, name, input });
const result = (id, size) => ({ type: 'tool_result', tool_use_id: id, content: 'x'.repeat(size) });
const jsonl = lines => lines.map(line => JSON.stringify(line)).join('\n') + '\n';

test('tool output is grouped by the kind of reading that produced it', () => {
  assert.equal(category('Read', { file_path: '/work/app/docs/plan.md' }), 'docs');
  assert.equal(category('Read', { file_path: '/work/app/src/a.ts' }), 'source');
  assert.equal(category('Bash', { command: "sed -n '1,400p' docs/plan.md" }), 'docs');
  assert.equal(category('Bash', { command: 'grep -rn renderEmail apps/api/src' }), 'source');
  assert.equal(category('Bash', { command: 'cd apps/api && npx vitest run a.test.ts' }), 'builds and tests');
  assert.equal(category('Bash', { command: 'git diff 172027b..HEAD' }), 'git');
  assert.equal(category('Read', { file_path: '/home/.config/herdr-app/data/herdr-workflows/run/plan/attempt-1-result.md' }), 'workflow results');
  assert.equal(category('Read', { file_path: '/home/.claude/projects/-work-app/session.jsonl' }), 'own transcript');
  assert.equal(category('Read', { file_path: '/home/.claude/projects/-work-app/abc/tool-results/b1.txt' }), 'oversized output');
  assert.equal(category('Agent', { prompt: 'Map the send path' }), 'subagent replies');
});

test('a session reports its first and peak context, its compactions and what filled it before the first one', () => {
  const stats = sessionStats([
    user(prompt(run.steps[0], 1)),
    assistant('m1', 50000, [call('t1', 'Read', { file_path: '/work/app/docs/plan.md' })]),
    assistant('m1', 50000),                                   // the same message, logged again
    user([result('t1', 40000)]),
    assistant('m2', 61000, [call('t2', 'Bash', { command: 'cat src/a.ts' })]),
    user([result('t2', 8000)]),
    assistant('s1', 999999, [], { isSidechain: true }),        // a subagent's own context
    { type: 'system', subtype: 'compact_boundary' },
    assistant('m3', 30000, [call('t3', 'Read', { file_path: '/work/app/docs/plan.md' })]),
    user([result('t3', 40000)]),
    { type: 'system', subtype: 'compact_boundary' }
  ]);
  assert.deepEqual({ start: stats.start, peak: stats.peak, compactions: stats.compactions, turns: stats.turns }, { start: 50000, peak: 61000, compactions: 2, turns: 3 });
  assert.deepEqual(stats.sources, { docs: 40000, source: 8000 }, 'reading after a compaction is not counted');
  assert.deepEqual(stats.files['/work/app/docs/plan.md'], { chars: 40000, reads: 1 });
});

test('sessions are matched by the step and attempt they ran, not by result paths they mention', async () => {
  const home = await mkdtemp(join(tmpdir(), 'context-report-')), folder = transcriptFolder(run.folder, home);
  await mkdir(folder, { recursive: true });
  const [plan, build] = run.steps;
  const parentPath = `Complete parent result file: /app/${stepDirectory(run, plan)}/attempt-1-result.md`;
  await writeFile(join(folder, 'a.jsonl'), jsonl([user(prompt(plan, 1)), assistant('p', 52000)]));
  await writeFile(join(folder, 'b.jsonl'), jsonl([user(prompt(build, 1, parentPath)), assistant('b1', 60000), { type: 'system', subtype: 'compact_boundary' }]));
  await writeFile(join(folder, 'c.jsonl'), jsonl([user(prompt(build, 2, parentPath)), assistant('b2', 58000)]));
  await writeFile(join(folder, 'other.jsonl'), jsonl([user('An unrelated session that mentions ' + parentPath), assistant('x', 1)]));
  assert.equal(folder, join(home, 'projects', '-work-app'));
  const rows = runReport(run, runSessions(run, folder));
  assert.deepEqual(rows.map(row => [row.step, row.attempt, row.start ?? row.missing]), [['plan', 1, 52000], ['build', 1, 60000], ['build', 2, 58000]]);
  const text = formatReport(run, rows);
  assert.match(text, /3 sessions · median start 58K · 1 compacted/);
});

test('a missing transcript is reported, and a queued step is skipped', () => {
  const rows = runReport({ ...run, steps: [{ ...run.steps[0], argv: ['codex'] }, run.steps[2]] }, new Map());
  assert.deepEqual(rows.map(row => row.missing), ['codex sessions are not measured']);
  assert.equal(chooseRun([{ ...run, id: 'b', name: 'Other' }, run], 'release').id, 'run-1');
  assert.equal(chooseRun([{ ...run, id: 'b' }, run], 'run-1').id, 'run-1');
});
