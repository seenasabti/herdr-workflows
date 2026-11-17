import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'herdr') return { url: new URL('./herdr-stub.js', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
const { reset } = await import('./herdr-stub.js');
const { collectStepHandoff, handoffLocation, handoffInstruction, withUpstreamContext, needsHandoff, needsSummary, needsFileTracking } = await import('../mods/herdr-workflows/context.js');

const step = (id, upstream = [], upstreamContext = 'summary_files') => ({ id, name: id, prompt: `Analyze ${id}.`, upstream, upstreamContext, attempt: 0, terminal: 'terminal-' + id });
const run = steps => ({ id: 'capture-test', workflow: 'workflow', folder: '/project', machine: null, captureResults: true,
  artifactStore: { kind: 'appdata', folder: '/app', namespace: 'herdr-workflows' }, steps });
const frame = (r, s, body) => {
  const tag = handoffLocation(r, s).handoffTag;
  return `HERDR_HANDOFF_BEGIN_${tag}\n${body}\nHERDR_HANDOFF_END_${tag}`;
};
function core(outputs) {
  const reads = [], writes = [];
  reset(async (command, args) => {
    if (command === 'hc' && args[0] === 'read') {
      reads.push(args);
      const output = outputs[Math.min(reads.length - 1, outputs.length - 1)];
      return typeof output === 'string' ? { code: 0, stdout: output, stderr: '' } : output;
    }
    if (command === 'sh') { writes.push(args); return { code: 0, stdout: '', stderr: '' }; }
    assert.fail('Result-only capture must not send to an agent or scan Git: ' + command + ' ' + args.join(' '));
  });
  return { reads, writes };
}

test('a terminal result is saved without requiring a dependent step or scanning Git', async () => {
  const s = step('final'), r = run([s]), output = 'Outcome: checked the review form.\nUX-01: ReviewWorkspacePage.tsx:42 loses focus after validation.\nAcceptance: retain focus on the invalid field.';
  const api = core([frame(r, s, output)]), report = await collectStepHandoff(r, s);
  assert.equal(report.summaryStatus, 'captured'); assert.equal(report.result, output);
  assert.equal(report.filesRequested, false); assert.equal(report.files, null); assert.equal(report.fileSaved, true);
  assert.match(report.text, /UX-01:/); assert.equal(api.writes.length, 2);
  assert.ok(api.writes.every(args => args[1].includes('/app/data/herdr-workflows/')));
  assert.match(handoffInstruction(r, s, s.prompt), /requested deliverable/);
});

test('completion status arriving before terminal rendering triggers bounded reads, never another task send', async () => {
  const s = step('brief'), r = run([s]), tag = handoffLocation(r, s).handoffTag;
  const body = 'Brief: QA admins configure programs; assigned reviewers complete scorecards.\nEvidence: AppShell.tsx:38.\nLimits: source inspection only.';
  const api = core(['A table viewport still being painted', `HERDR_HANDOFF_BEGIN_${tag}\npartial output`,
    `• HERDR_HANDOFF_BEGIN_\n ${tag}\n${body}\nHERDR_HANDOFF_END_\n ${tag}`]);
  const pauses = [], report = await collectStepHandoff(r, s, () => true, async ms => { pauses.push(ms); });
  assert.equal(report.result, body); assert.equal(report.summaryStatus, 'captured'); assert.deepEqual(pauses, [200]);
  assert.deepEqual(api.reads.map(args => args[2]), ['120', '4000', '4000']);
});

test('a result longer than the first scrollback window is recovered and full evidence remains in Activity', async () => {
  const s = step('long'), r = run([s]), body = 'Brief and key decisions.\n' + 'Observed evidence with source reference.\n'.repeat(400) + 'Final acceptance criterion: keyboard focus returns to opener.';
  const output = frame(r, s, body), api = core([output.split('\n').slice(-120).join('\n'), output]);
  const report = await collectStepHandoff(r, s);
  assert.equal(api.reads.length, 2); assert.equal(report.result, body); assert.equal(report.summaryTruncated, true);
  assert.ok(report.summary.length <= 7000); assert.match(report.text, /Final acceptance criterion/);
  const child = step('join', ['long']); s.handoff = report;
  const prompt = withUpstreamContext(r, child, child.prompt);
  assert.match(prompt, /Partial parent result/); assert.doesNotMatch(prompt, /see the full handoff file|notes needed for this step are included/);
});

test('missing or mismatched delimiters leave an unavailable result; screen claims stay diagnostic', async () => {
  const s = step('missing'), r = run([s]), screen = inlineEcho(r, s) + '\nAll checks passed.\nA final table row without the brief.';
  const api = core([screen]), pauses = [], report = await collectStepHandoff(r, s, () => true, async ms => { pauses.push(ms); });
  assert.equal(report.summaryStatus, 'unavailable'); assert.equal(report.result, ''); assert.doesNotMatch(report.summary, /All checks passed/);
  assert.match(report.terminalExcerpt, /All checks passed/); assert.match(report.text, /Unverified terminal excerpt/);
  assert.equal(api.reads.length, 5); assert.deepEqual(pauses, [200, 400, 800]);
  const child = step('child', ['missing']); s.handoff = report;
  const prompt = withUpstreamContext(r, child, child.prompt);
  assert.match(prompt, /Parent result unavailable/); assert.doesNotMatch(prompt, /All checks passed|A final table row/);
});
function inlineEcho(r, s) {
  return handoffInstruction(r, s, s.prompt) + '\nHERDR_HANDOFF_BEGIN_wrong-attempt\nDo not accept another attempt.\nHERDR_HANDOFF_END_wrong-attempt';
}

test('failed reads cannot supply a result even when their stdout contains matching delimiters', async () => {
  const s = step('failure'), r = run([s]); core([{ code: 1, stdout: frame(r, s, 'False success'), stderr: 'machine offline' }]);
  const report = await collectStepHandoff(r, s);
  assert.equal(report.summaryStatus, 'unavailable'); assert.doesNotMatch(report.summary, /False success/);
  assert.match(report.warnings.join('\n'), /machine offline/);
});

test('cancellation during rendering wait prevents subsequent reads and report writes', async () => {
  const s = step('cancel'), r = run([s]), api = core(['still painting']); let current = true;
  const report = await collectStepHandoff(r, s, () => current, async () => { current = false; });
  assert.equal(report, null); assert.equal(api.reads.length, 2); assert.equal(api.writes.length, 0);
});

test('result and downstream excerpts have explicit bounds while every join parent remains identifiable', async () => {
  const s = step('huge'), r = run([s]); core([frame(r, s, 'x'.repeat(70000))]);
  const report = await collectStepHandoff(r, s);
  assert.equal(report.result.length, 64000); assert.equal(report.summary.length, 7000);
  assert.equal(report.resultTruncated, true); assert.equal(report.summaryTruncated, true);
  const parents = Array.from({ length: 49 }, (_, i) => ({ ...step('parent-' + i), handoff: report }));
  const child = step('join', parents.map(p => p.id));
  const prompt = withUpstreamContext({ steps: [...parents, child] }, child, child.prompt);
  assert.ok(prompt.length < 27000);
  for (const parent of parents) { assert.ok(prompt.includes('### ' + parent.id + '\n')); }
  assert.doesNotMatch(prompt, /see the full handoff file/);
});

test('a join reuses short parents’ unused allowance so a 6,500-character review keeps its final evidence', () => {
  const summaries = ['Review findings.\n' + 'Source-supported evidence. '.repeat(245) + '\nUX-05: Form.tsx:94 requires keyboard instructions. Acceptance: expose an accessible hint.',
    'Admin: guided setup is discoverable; no new issue.', 'Scope: reviewers complete scorecards; QA admins configure programs.', 'Access: permission loss remains a hosted verification gap.'];
  assert.ok(summaries[0].length > 6000 && summaries[0].length < 7000);
  const parents = summaries.map((summary, i) => ({ ...step('review-' + i), handoff: { summary, summaryStatus: 'captured', root: '/project', files: [], warnings: [] } }));
  const child = step('report', parents.map(parent => parent.id));
  const prompt = withUpstreamContext({ steps: [...parents, child] }, child, child.prompt);
  for (const summary of summaries) assert.ok(prompt.includes(summary));
  assert.match(prompt, /UX-05: Form\.tsx:94 requires keyboard instructions/);
  assert.doesNotMatch(prompt, /Context excerpt truncated/);
});

test('an oversubscribed join distributes remaining space fairly within the existing total and section limits', () => {
  const parents = Array.from({ length: 5 }, (_, i) => ({ ...step('parent-' + i), handoff: {
    summary: i ? ('Evidence-' + i + ': ') + 'x'.repeat(12000) : 'Short scope summary with required outcome.',
    summaryStatus: 'captured', root: '/project', files: [], warnings: []
  } }));
  const child = step('report', parents.map(parent => parent.id)), r = { steps: [...parents, child] };
  const prompt = withUpstreamContext(r, child, child.prompt);
  assert.equal(prompt, withUpstreamContext(r, child, child.prompt), 'Allocation is deterministic');
  const sections = [...prompt.matchAll(/### ([^\n]+)\n([\s\S]*?)(?=\n\n### |$)/g)].map(match => match[2]);
  assert.equal(sections.length, 5); assert.ok(sections.reduce((total, body) => total + body.length, 0) <= 24000);
  assert.ok(sections.every(body => body.length <= 8500));
  assert.ok(sections[0].includes('Short scope summary with required outcome.'));
  const longSizes = sections.slice(1).map(body => body.length);
  assert.ok(Math.max(...longSizes) - Math.min(...longSizes) <= 1);
  assert.ok(longSizes.every(size => size > 4800), 'Long parents reuse the short parent’s remaining allowance');
});

test('new result capture is independent of inbound preferences and does not rewrite legacy run behavior', () => {
  const a = step('a'), b = step('b', ['a'], 'off'), current = run([a, b]), legacy = { ...current, captureResults: undefined };
  assert.equal(needsHandoff(current, a.id), true); assert.equal(needsSummary(current, b.id), true);
  assert.equal(needsFileTracking(current, a.id), false); assert.equal(needsHandoff(legacy, a.id), false);
  assert.equal(handoffInstruction(legacy, a, a.prompt), a.prompt);
  b.upstreamContext = 'files';
  assert.equal(needsHandoff(legacy, a.id), true); assert.equal(needsSummary(legacy, a.id), false); assert.equal(needsFileTracking(legacy, a.id), true);
});

test('retrying old runs omits legacy terminal fallbacks while retaining genuine legacy handoffs and history', () => {
  const parent = step('scope'), child = step('admin', ['scope']), r = run([parent, child]);
  const fallbacks = [
    { summary: 'Recent completion output:\nTABLE VIEWPORT: Review queue', warnings: ['Agent-written handoff unavailable; the completion output below is a fallback.'] },
    { summary: 'Recent completion output:\nTABLE VIEWPORT: Dashboard', warnings: [] },
    { summary: 'A detailed handoff could not be collected. Inspect the shared worktree before continuing.', warnings: ['Handoff collection reached its time limit.'] },
    { summary: 'Unverified historical screen claims all checks passed.', warnings: ['Detailed handoff unavailable.'] }
  ];
  for (const fallback of fallbacks) {
    parent.handoff = { ...fallback, files: [], root: '/project' };
    const before = structuredClone(parent.handoff), prompt = withUpstreamContext(r, child, child.prompt);
    assert.match(prompt, /Parent result unavailable/); assert.doesNotMatch(prompt, /TABLE VIEWPORT|all checks passed|Captured parent notes follow|completion output below/);
    assert.deepEqual(parent.handoff, before, 'Historical report remains intact');
  }
  parent.handoff = { summary: 'QA_ADMIN publishes rubrics at /rubrics; source: RubricsRoutes.tsx:38. No browser verification.', warnings: ['File tracking is unavailable.'], files: null, root: '/project' };
  const genuine = withUpstreamContext(r, child, child.prompt);
  assert.match(genuine, /Captured parent notes follow/); assert.match(genuine, /QA_ADMIN publishes rubrics/); assert.match(genuine, /No browser verification/);
});
