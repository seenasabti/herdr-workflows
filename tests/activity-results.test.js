import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'herdr') return { url: new URL('./ui-herdr-stub.js', import.meta.url).href, shortCircuit: true };
  if (specifier === 'gpui-kit' || specifier === 'gpui-base') return { url: new URL('./gpui-stub.js', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
const { reset, state, setFileReader } = await import('./herdr-stub.js');
const { pathTo, v_flex, scrollWheel } = await import('./gpui-stub.js');
const { default: Workflows } = await import('../mods/herdr-workflows/main.js');
const { Runner, RUNS } = await import('../mods/herdr-workflows/runner.js');
const longText = Array.from({ length: 160 }, (_, i) => `Evidence line ${i + 1}: inspect the complete workflow and preserve the full captured output.`).join('\n');
function fixture(id = 'run') {
  const saved = text => ({ text, path: '/app/report.md', relative: 'data/herdr-workflows/report.md', storageKind: 'appdata', fileSaved: true, errors: [] });
  return { id, workflow: 'workflow', name: 'Accord analysis', space: 'space', spaceName: 'Accord', folder: '/worktree', created: 1,
    steps: [{ id: 'map', name: 'Map journeys', status: 'complete', upstream: [], handoff: saved(longText), checkpoint: saved('Progress report\n' + longText) }] };
}
function setup(runs = [fixture()]) {
  reset(); state.set(RUNS, structuredClone(runs));
  const expandedReports = Object.fromEntries(runs.flatMap(r => [[r.id + '/map', true], [r.id + '/map/handoff', true]]));
  return Object.assign(Object.create(Workflows.prototype), { runner: new Runner(), expanded: Object.fromEntries(runs.map(r => [r.id, true])), expandedReports, reportTexts: new Map() });
}
const find = (tree, id) => pathTo(tree, node => node.id === id)?.at(-1);
function strings(node) { return typeof node === 'string' ? node : (node?.nodes ?? []).map(strings).join(''); }

test('expanded Activity previews the saved run prompts alongside step status', () => {
  const run = fixture(), step = run.steps[0];
  step.prompt = 'TL;DR: Map the review journey.\n\nRead every screen and inspect the tests.';
  const longWord = '🔍'.repeat(200);
  run.steps.push({ id: 'verify', name: 'Verify', prompt: longWord, upstream: ['map'], status: 'queued' });
  const view = setup([run]);
  view.w = { steps: [{ ...step, prompt: 'TL;DR: An edited draft.' }] };
  const preview = strings(view.runCard(run));
  assert.ok(preview.includes('TL;DR · Map the review journey.'));
  assert.ok(preview.includes('TL;DR · ' + '🔍'.repeat(179) + '…'));
  assert.ok(preview.includes('Queued to start'));
  for (const absent of [longWord, 'Read every screen', 'An edited draft.']) {
    assert.ok(!preview.includes(absent));
  }
  view.expanded[run.id] = false;
  assert.ok(!strings(view.runCard(run)).includes('TL;DR'));
});

test('Activity can pause and resume queued work while keeping step failures visible', () => {
  const run = fixture(), view = setup([run]), cx = { notify() {} };
  assert.equal(find(view.runCard(run), 'wf-pause-run'), undefined);
  run.steps[0].status = 'failed';
  run.steps.push({ id: 'review', name: 'Review', status: 'queued', upstream: ['map'] });
  view.runner.save(run);
  const card = () => view.runCard(view.runner.get(run.id));
  find(card(), 'wf-pause-run').handlers.click[0]({}, cx);
  const paused = card();
  for (const label of ['Paused', 'Failed', 'Waiting for Resume']) assert.ok(strings(paused).includes(label));
  find(paused, 'wf-resume-run').handlers.click[0]({}, cx);
  assert.equal(view.runner.get(run.id).paused, false);
  assert.ok(strings(card()).includes('Waiting for Map journeys'));
});

test('expanded Activity groups run actions in a wrapping row with one labeled workflow delete', () => {
  const run = fixture();
  run.steps[0].status = 'queued';
  const view = setup([run]), card = view.runCard(run);
  const row = pathTo(card, node => node.id === 'wf-cancel-run').at(-2);
  assert.equal(row.kind, 'h_flex');
  assert.ok(Object.hasOwn(row.values, 'flex_wrap'));
  assert.deepEqual(row.nodes.map(node => node.id), ['wf-pause-run', 'wf-cancel-run', 'wf-delete-workflow-run-run']);
  assert.equal(strings(row.nodes[2]), 'Delete workflow');
  assert.equal(find(card, 'wf-delete-activity-run'), undefined);

  view.expanded[run.id] = false;
  const collapsed = view.runCard(run);
  assert.ok(find(collapsed, 'wf-delete-activity-run'));
  assert.equal(find(collapsed, 'wf-delete-workflow-run-run'), undefined);
});

test('long Result and Report bodies have bounded native viewports around unshrunk complete text', () => {
  const run = fixture(), view = setup([run]), card = view.runCard(run);
  for (const [id, text] of [
    ['wf-handoff-content-run-map', run.steps[0].handoff.text],
    ['wf-report-content-run-map', run.steps[0].checkpoint.text]
  ]) {
    const viewport = find(card, id);
    assert.ok(viewport);
    assert.ok(viewport.values.h > 0 && viewport.values.h <= 230, 'a definite viewport must bound long text');
    assert.ok(Object.hasOwn(viewport.values, 'overflow_y_scrollbar'));
    assert.equal(viewport.values.mode, 'always');
    assert.ok(Object.hasOwn(viewport.values, 'flex_none'));
    assert.ok(viewport.values.pr >= 14, 'text stays clear of the overlaid scrollbar');
    const content = viewport.nodes.find(node => node && typeof node === 'object');
    assert.ok(content, 'text needs a separately measured scrolling child');
    assert.ok(Object.hasOwn(content.values, 'flex_none'));
    assert.equal(content.values.h, undefined, 'content must grow beyond the viewport without a fixed height');
    assert.equal(strings(content), text, 'do not shorten, truncate or rewrite captured output');
  }
});

test('report identity remains independent per run and per step across rerenders', () => {
  const first = fixture('first'), second = fixture('second'), view = setup([first, second]);
  const a = find(view.runCard(first), 'wf-handoff-content-first-map');
  const b = find(view.runCard(second), 'wf-handoff-content-second-map');
  assert.ok(a); assert.ok(b); assert.notEqual(a.id, b.id);
  assert.equal(find(view.runCard(first), a.id).id, a.id);
  assert.deepEqual(state.get(RUNS), [first, second]);
});

test('Copy buttons stay outside scrolling bodies and copy complete captured text', () => {
  const run = fixture(), view = setup([run]), card = view.runCard(run), copied = [];
  for (const [buttonId, bodyId] of [
    ['wf-copy-handoff-run-map', 'wf-handoff-content-run-map'],
    ['wf-copy-report-run-map', 'wf-report-content-run-map']
  ]) {
    const buttonPath = pathTo(card, node => node.id === buttonId);
    assert.ok(buttonPath);
    assert.ok(!buttonPath.some(node => node.id === bodyId));
    for (const handler of buttonPath.at(-1).handlers.click) handler({}, { notify() {}, write_to_clipboard(value) { copied.push(value); } });
  }
  assert.deepEqual(copied, [run.steps[0].handoff.text, run.steps[0].checkpoint.text]);
});

test('Activity cards keep their natural height so the outer Activity area can scroll past expanded results', () => {
  const run = fixture(), view = setup([run]);
  assert.ok(Object.hasOwn(view.runs().values, 'flex_none'));
  assert.ok(Object.hasOwn(view.runCard(run).values, 'flex_none'));
});

test('missing results expose recapture without task retry; only completed final steps expose rerun', () => {
  const run = fixture(), view = setup([run]), calls = [];
  run.steps[0].status = 'result_missing'; run.steps[0].detail = 'Result missing; following steps wait.';
  view.runner.recapture = (...args) => calls.push(['recapture', ...args]);
  const missing = view.runCard(run), action = find(missing, 'wf-recapture-run-map');
  assert.ok(action); assert.ok(strings(missing).includes('Result missing'));
  assert.equal(find(missing, 'wf-retry-run-map'), undefined);
  assert.equal(find(missing, 'wf-rerun-run-map'), undefined);
  const cx = { notify() {} }; action.handlers.click[0]({}, cx);
  assert.deepEqual(calls, [['recapture', 'run', 'map', cx]]);
  run.steps[0].status = 'complete'; run.steps[0].handoff.summaryStatus = 'unavailable';
  assert.ok(find(view.runCard(run), 'wf-recapture-run-map'), 'legacy completed missing results remain recoverable');
  run.steps[0].handoff.summaryStatus = 'captured';
  assert.ok(find(view.runCard(run), 'wf-rerun-run-map'));
  run.steps.push({ id: 'join', name: 'Join', status: 'queued', upstream: ['map'] });
  assert.equal(find(view.runCard(run), 'wf-rerun-run-map'), undefined);
});


test('wheel scrolling inside Results and Reports moves only the inner native scroller', () => {
  const run = fixture(), view = setup([run]);
  for (const bodyId of ['wf-handoff-content-run-map', 'wf-report-content-run-map']) {
    for (const [offset, minimum, delta, expected] of [
      [0, -1000, -40, -40],
      [-1000, -1000, -40, -1000],
      [0, -1000, 40, 0],
      [0, 0, -40, 0]
    ]) {
      const activity = v_flex().id('activity').overflow_y_scrollbar().child(view.runCard(run));
      const body = find(activity, bodyId), text = body.nodes[0];
      const inner = { offset, minimum }, outer = { offset: -200, minimum: -2000 };
      scrollWheel(activity, text, { x: 0, y: delta }, new Map([[bodyId, inner], ['activity', outer]]));
      assert.equal(inner.offset, expected, 'allow native text scrolling before stopping bubbling');
      assert.equal(outer.offset, -200, 'keep the Activity viewport fixed, including at text boundaries');
    }
  }
});

test('wheel scrolling outside the text body still moves the Activity panel', () => {
  const run = fixture(), view = setup([run]);
  const activity = v_flex().id('activity').overflow_y_scrollbar().child(view.runCard(run));
  const copy = find(activity, 'wf-copy-handoff-run-map');
  const outer = { offset: -200, minimum: -2000 };
  scrollWheel(activity, copy, { x: 0, y: -40 }, new Map([['activity', outer]]));
  assert.equal(outer.offset, -240);
});

test('an archived result is read from its file once when shown, and an unarchived one is rebuilt from Activity', async () => {
  const run = fixture(), step = run.steps[0];
  step.handoff = { path: '/app/data/herdr-workflows/run/map/attempt-1-completed.md', relative: 'data/herdr-workflows/run/map/attempt-1-completed.md',
    created: 7, fileSaved: true, summaryStatus: 'captured', root: '/worktree', files: [], warnings: [], errors: [] };
  const view = setup([run]), reads = [], pending = [];
  setFileReader(async path => { reads.push(path); return 'Archived result: UX-7 keyboard trap.'; });
  const cx = { notify() {}, spawn(fn) { pending.push(fn(cx)); } };
  assert.match(strings(view.runCard(run, [run], cx)), /Loading the saved result/);
  await Promise.all(pending.splice(0));
  assert.match(strings(view.runCard(run, [run], cx)), /Archived result: UX-7 keyboard trap\./);
  assert.deepEqual(reads, [step.handoff.path]);
  const unarchived = { ...step.handoff, fileSaved: false, result: 'Kept in Activity: REVIEW-2.' };
  run.steps[0] = { ...step, handoff: unarchived };
  assert.match(strings(view.runCard(run, [run], cx)), /Kept in Activity: REVIEW-2\./);
  assert.equal(pending.length, 0);
});
