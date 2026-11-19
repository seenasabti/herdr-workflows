import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'herdr') return { url: new URL('./ui-herdr-stub.js', import.meta.url).href, shortCircuit: true };
  if (specifier === 'gpui-kit' || specifier === 'gpui-base') return { url: new URL('./gpui-stub.js', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
const { div, PathBuilder, pathTo } = await import('./gpui-stub.js');
const { default: Workflows } = await import('../mods/herdr-workflows/main.js');
const { nodeView } = await import('../mods/herdr-workflows/node-view.js');
PathBuilder.stroke = PathBuilder.fill = div;
globalThis.window = { paint_path: div };

test('graph and list hovers show the current authored TL;DR or a step-specific legacy sentence', () => {
  const brief = 'Work in the selected project. Deliver the release.';
  const instructions = 'Read the full plan and record each check.';
  const steps = [
    { id: 'plan', prompt: 'TL;DR: Write the release plan.\r\n\r\n' + instructions },
    { id: 'build', prompt: brief + '\n\nImplement the export. ' + instructions },
    { id: 'check', prompt: brief + '\n\nVerify the export on Windows. ' + instructions },
    { id: 'new', prompt: '  ' }
  ].map(s => ({ ...s, name: s.id, agent: 'codex', upstream: [] }));
  const view = Object.assign(Object.create(Workflows.prototype), { w: { steps }, agents: [], width: 500 });
  const expected = ['TL;DR · Write the release plan.', 'TL;DR · Implement the export.',
    'TL;DR · Verify the export on Windows.', 'No prompt available'];
  for (const [tree, prefix] of [[nodeView(view, null, 400), 'wf-node-'], [view.linearView(null), 'wf-step-']]) {
    for (const [index, step] of steps.entries()) {
      const hover = pathTo(tree, el => el.id === prefix + step.id).at(-1).values.tooltip;
      assert.ok(hover.split('\n').includes(expected[index]));
      assert.ok(!hover.includes(instructions));
    }
  }
  steps[0].prompt = 'TL;DR: Check the revised plan.\n\n' + instructions;
  const hover = pathTo(nodeView(view, null, 400), el => el.id === 'wf-node-plan').at(-1).values.tooltip;
  assert.ok(hover.includes('TL;DR · Check the revised plan.'));
  assert.ok(hover.includes('Run order: 1 of 4'));
});
