import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, next) {
  return specifier === 'herdr' ? { url: new URL('./herdr-stub.js', import.meta.url).href, shortCircuit: true } : next(specifier, context);
} });
const { reset, state } = await import('./herdr-stub.js');
const { migrateLegacyState } = await import('../mods/herdr-workflows/migration.js');
const { labelKeys, workflowLabel } = await import('../mods/herdr-workflows/identity.js');
const { newArtifactStore, artifactLocations, stepDirectory, artifactPath } = await import('../mods/herdr-workflows/artifacts.js');
const { agentPastel } = await import('../mods/herdr-workflows-tabs/colors.js');

test('renaming copies saved definitions, drafts, run history and preferences without losing the rollback data', () => {
  reset();
  const legacy = {
    library: [{ id: 'saved', name: 'Saved', steps: [] }], draft: { id: 'draft', steps: [] },
    runs: [{ id: 'run', workflow: 'saved', steps: [] }], ownership: { saved: [{ id: 'run', folder: '/project' }] },
    deletions: { old: { state: 'complete' } }, presentation: 'list', 'section-height': 220
  };
  for (const [key, value] of Object.entries(legacy)) state.set(`workflows.${key}.v1`, structuredClone(value));
  state.set('workflows.panel-host.v1', { overlay: 'obsolete-window' });
  migrateLegacyState();
  for (const [key, value] of Object.entries(legacy)) {
    assert.deepEqual(state.get(`herdr-workflows.${key}.v1`), value);
    assert.deepEqual(state.get(`workflows.${key}.v1`), value);
  }
  assert.equal(state.has('herdr-workflows.panel-host.v1'), false, 'an obsolete graph window is never adopted');
});

test('migration preserves existing new data and never resurrects an intentionally cleared draft', () => {
  reset(); state.set('workflows.library.v1', [{ id: 'old' }]); state.set('workflows.draft.v1', { id: 'old-draft' });
  state.set('herdr-workflows.library.v1', [{ id: 'new' }]);
  migrateLegacyState();
  assert.deepEqual(state.get('herdr-workflows.library.v1'), [{ id: 'new' }]);
  state.set('herdr-workflows.draft.v1', null); state.set('herdr-workflows.library.v1', []);
  migrateLegacyState();
  assert.equal(state.get('herdr-workflows.draft.v1'), null);
  assert.deepEqual(state.get('herdr-workflows.library.v1'), []);
});

test('legacy ownership labels remain readable while new labels use the package name', () => {
  assert.deepEqual(labelKeys('run'), ['herdr-workflows.run', 'workflows.run']);
  assert.equal(workflowLabel({ 'workflows.run': 'old' }, 'run'), 'old');
  assert.equal(workflowLabel({ 'herdr-workflows.run': 'new', 'workflows.run': 'old' }, 'run'), 'new');
  assert.equal(workflowLabel(null, 'run'), undefined);
});

test('new reports use the package folder while historical report and cleanup paths retain their namespace', () => {
  reset(); const step = { id: 'step' };
  const fresh = { id: 'fresh', folder: '/project', artifactStore: newArtifactStore() };
  const prior = { id: 'prior', folder: '/project', artifactStore: { kind: 'appdata', folder: '/app/herdr', machine: null } };
  assert.match(stepDirectory(fresh, step), /^data\/herdr-workflows\//);
  assert.match(stepDirectory(prior, step), /^data\/workflows\//);
  assert.match(artifactPath(prior, stepDirectory(prior, step) + '/attempt-1.md'), /^\/app\/herdr\/data\/workflows\//);
  const roots = artifactLocations([], [fresh, prior]);
  assert.deepEqual(roots.map(root => root.namespace), ['herdr-workflows', 'workflows']);
  assert.throws(() => artifactPath(fresh, stepDirectory(prior, step) + '/attempt-1.md'), /outside/);
});

test('saved pastel assignments migrate without changing any agent color', () => {
  reset(); const previous = { 'machine/t1': '#fab387' };
  state.set('pastel.agent-colors.catppuccin.v1', previous);
  agentPastel({ agent: true }, 'machine/t1', { chrome: '#171a21', foreground: '#ffffff', muted: '#aaaaaa' });
  assert.deepEqual(state.get('herdr-workflows.agent-colors.catppuccin.v1'), previous);
});
