import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'herdr') return { url: new URL('./herdr-stub.js', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
const { reset, files, setFileReader } = await import('./herdr-stub.js');
const { collectStepHandoff, handoffInstruction, withUpstreamContext, needsFileTracking } = await import('../mods/herdr-workflows/context.js');
const { resultFileLocation } = await import('../mods/herdr-workflows/result-file.js');

const step = (id, upstream = [], upstreamContext = 'summary_files') => ({ id, name: id, prompt: `Analyze ${id}.`, upstream, upstreamContext, attempt: 0, terminal: 'terminal-' + id });
const run = steps => ({ id: 'capture-test', workflow: 'workflow', folder: '/project', machine: null, artifactStore: { folder: '/app', machine: null }, steps });
const frame = (r, s, body) => {
  const { tag } = resultFileLocation(r, s);
  return `HERDR_HANDOFF_BEGIN_${tag}\n${body}\nHERDR_HANDOFF_END_${tag}`;
};
function core() {
  const reads = [], writes = [];
  reset(async (command, args) => {
    if (command === 'sh') { writes.push(args); return { code: 0, stdout: '', stderr: '' }; }
    assert.fail('Result capture must not read a terminal, send to an agent or scan Git: ' + command + ' ' + args.join(' '));
  });
  setFileReader(async path => { reads.push(path); return files.get(path) ?? null; });
  return { reads, writes };
}
const filesReport = (paths, extra = {}) => ({ summaryStatus: 'captured', root: '/project', files: paths.map(path => ({ path, change: 'modified' })), warnings: [], ...extra });

test('a result file is saved without requiring a dependent step or scanning Git', async () => {
  const s = step('final'), r = run([s]), output = 'Outcome: checked the review form.\nUX-01: ReviewWorkspacePage.tsx:42 loses focus after validation.\nAcceptance: retain focus on the invalid field.';
  const api = core(); files.set(resultFileLocation(r, s).path, frame(r, s, output));
  const report = await collectStepHandoff(r, s);
  assert.equal(report.summaryStatus, 'captured'); assert.equal(report.result, output);
  assert.equal(report.filesRequested, false); assert.equal(report.files, null); assert.equal(report.fileSaved, true);
  assert.equal(report.resultSource.path, resultFileLocation(r, s).path);
  assert.match(report.text, /UX-01:/); assert.equal(api.writes.length, 1);
  assert.ok(api.writes.every(args => args[1].includes('/app/data/herdr-workflows/')));
  assert.match(handoffInstruction(r, s, s.prompt), /Result file:/);
});

test('a missing result is retried with bounded pauses, then stays unavailable to dependents', async () => {
  const s = step('missing'), r = run([s]), api = core(), pauses = [];
  const report = await collectStepHandoff(r, s, () => true, async ms => { pauses.push(ms); });
  assert.equal(report.summaryStatus, 'unavailable'); assert.equal(report.result, '');
  assert.match(report.text, /could not be captured/);
  assert.equal(api.reads.length, 5); assert.deepEqual(pauses, [200, 400, 800]);
  const child = step('child', ['missing']); s.handoff = report;
  const prompt = withUpstreamContext(r, child, child.prompt);
  assert.match(prompt, /Parent result unavailable/);
});

test('failed reads cannot supply a result and their error is reported', async () => {
  const s = step('failure'), r = run([s]); core();
  setFileReader(async () => { throw new Error('machine offline'); });
  const report = await collectStepHandoff(r, s);
  assert.equal(report.summaryStatus, 'unavailable');
  assert.match(report.warnings.join('\n'), /machine offline/);
});

test('cancellation during a read pause prevents subsequent reads and report writes', async () => {
  const s = step('cancel'), r = run([s]), api = core(); let current = true;
  const report = await collectStepHandoff(r, s, () => current, async () => { current = false; });
  assert.equal(report, null); assert.equal(api.reads.length, 2); assert.equal(api.writes.length, 0);
});

test('stored results have an explicit bound while every join parent remains identifiable', async () => {
  const s = step('huge'), r = run([s]); core(); files.set(resultFileLocation(r, s).path, frame(r, s, 'x'.repeat(70000)));
  const report = await collectStepHandoff(r, s);
  assert.equal(report.result.length, 64000); assert.equal(report.resultTruncated, true);
  const parents = Array.from({ length: 49 }, (_, i) => ({ ...step('parent-' + i), handoff: { ...report, recipientNotes: { join: 'n'.repeat(1800) } } }));
  const child = step('join', parents.map(p => p.id));
  const prompt = withUpstreamContext({ steps: [...parents, child] }, child, child.prompt);
  assert.ok(prompt.length < 27000);
  for (const parent of parents) { assert.ok(prompt.includes('### ' + parent.id + '\n')); }
});

test('a join reuses short parents’ unused allowance so a long file list keeps its final paths', () => {
  const long = Array.from({ length: 120 }, (_, i) => `src/features/review/component-${i}.tsx`).concat('src/forms/UX-05-Form.tsx');
  const reports = [filesReport(long), filesReport(['admin/setup.ts']), filesReport(['scope.md']), filesReport(['access/permissions.ts'])];
  const parents = reports.map((handoff, i) => ({ ...step('review-' + i), handoff }));
  const child = step('report', parents.map(parent => parent.id), 'files');
  const prompt = withUpstreamContext({ steps: [...parents, child] }, child, child.prompt);
  assert.ok(prompt.length > 6000);
  assert.match(prompt, /UX-05-Form\.tsx/);
  assert.doesNotMatch(prompt, /Context excerpt truncated/);
});

test('an oversubscribed join distributes remaining space fairly within the existing total and section limits', () => {
  const paths = i => Array.from({ length: 300 }, (_, n) => `evidence-${i}/file-${n}.txt`);
  const parents = Array.from({ length: 5 }, (_, i) => ({ ...step('parent-' + i), handoff: filesReport(i ? paths(i) : ['short-scope-summary.md']) }));
  const child = step('report', parents.map(parent => parent.id), 'files'), r = { steps: [...parents, child] };
  const prompt = withUpstreamContext(r, child, child.prompt);
  assert.equal(prompt, withUpstreamContext(r, child, child.prompt), 'Allocation is deterministic');
  const sections = [...prompt.matchAll(/### ([^\n]+)\n([\s\S]*?)(?=\n\n### |$)/g)].map(match => match[2]);
  assert.equal(sections.length, 5); assert.ok(sections.reduce((total, body) => total + body.length, 0) <= 24000);
  assert.ok(sections.every(body => body.length <= 8500));
  assert.ok(sections[0].includes('short-scope-summary.md'));
  const longSizes = sections.slice(1).map(body => body.length);
  assert.ok(Math.max(...longSizes) - Math.min(...longSizes) <= 1);
  assert.ok(longSizes.every(size => size > 4800), 'Long parents reuse the short parent’s remaining allowance');
});

test('every step saves its result, and file tracking follows what its consumers asked for', () => {
  const a = step('a'), b = step('b', ['a'], 'off'), r = run([a, b]);
  assert.equal(needsFileTracking(r, a.id), false);
  assert.match(handoffInstruction(r, a, a.prompt), /Result file:/);
  assert.doesNotMatch(handoffInstruction(r, a, a.prompt), /HERDR_CHANGED_FILES_/);
  b.upstreamContext = 'files';
  assert.equal(needsFileTracking(r, a.id), true);
  assert.match(handoffInstruction(r, a, a.prompt), /HERDR_CHANGED_FILES_/);
});
