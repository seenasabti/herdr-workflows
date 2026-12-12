import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const stub = new URL('./herdr-stub.js', import.meta.url).href;
const modules = ['herdr-workflows-agents', 'herdr-workflows-pane', 'herdr-workflows-tabs'].map(name => new URL(`../mods/${name}/colors.js`, import.meta.url).href);
const { state, reset } = await import('./herdr-stub.js');
const copies = await Promise.all(modules.map(url => import(url)));
const key = 'herdr-workflows.agent-color-slots.v1';
const legacy = 'herdr-workflows.agent-colors.catppuccin.v1';
const dark = { chrome: '#21252b', foreground: '#abb2bf', muted: '#767676',
  ansi1: '#e06c75', ansi2: '#98c379', ansi3: '#e5c07b', ansi4: '#61afef', ansi5: '#c678dd', ansi6: '#56b6c2' };
const light = { chrome: '#f7f8fa', foreground: '#171a21', muted: '#666666',
  ansi1: '#c40000', ansi2: '#007100', ansi3: '#975600', ansi4: '#0000bb', ansi5: '#aa00aa', ansi6: '#008787' };

// A subprocess deadline interrupts synchronous loops, unlike a test timeout.
function boundedAllocation(body) {
  const script = `import assert from 'node:assert/strict';
    import { registerHooks } from 'node:module';
    registerHooks({ resolve(s, c, next) { return s === 'herdr' ? { url: ${JSON.stringify(stub)}, shortCircuit: true } : next(s, c); } });
    const { state, reset } = await import(${JSON.stringify(stub)});
    const copies = await Promise.all(${JSON.stringify(modules)}.map(url => import(url)));
    const key = ${JSON.stringify(key)}, dark = ${JSON.stringify(dark)};
    ${body}`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.error, undefined, `Color allocation must terminate: ${result.error?.message}`);
  assert.equal(result.status, 0, result.stderr || result.stdout);
}

test('the three mods share an allocator and take six distinct initial hues from the active theme', () => {
  reset();
  const sources = modules.map(url => readFileSync(new URL(url), 'utf8'));
  const hint = 'Edit mods/herdr-workflows-agents/colors.js, then run npm run sync:colors.';
  assert.equal(sources[1], sources[0], hint); assert.equal(sources[2], sources[0], hint);
  const styles = theme => Array.from({ length: 6 }, (_, i) => copies[i % copies.length].agentPastel({ agent: true }, `t${i}`, theme, true));
  const before = styles(dark), slots = state.get(key);
  assert.equal(new Set(before.map(s => s.border)).size, 6);
  assert.deepEqual(Object.values(slots), [0, 1, 2, 3, 4, 5]);
  const after = styles({ ...dark, ansi4: '#ff0088' });
  assert.notEqual(before[0].background, after[0].background);
  assert.deepEqual(before.slice(1), after.slice(1));
  assert.deepEqual(styles(dark), before);
  assert.equal(state.get(key), slots, 'theme switches must not write shared state');
  assert.equal(state.has(legacy), false);
});

test('legacy colors migrate once to slots without pinning agents to the old palette', () => {
  reset();
  const old = { a: '#b4befe', b: '#fab387', 'remote/a': '#B4BEFE', invalid: 'bogus' };
  state.set(legacy, old);
  const style = copies[0].agentPastel({ agent: true }, 'remote/a', dark);
  assert.deepEqual(state.get(key), { a: 0, b: 1, 'remote/a': 0 });
  assert.deepEqual(copies[1].agentPastel({ agent: true }, 'a', dark), style);
  assert.notDeepEqual(copies[2].agentPastel({ agent: true }, 'a', { ...dark, ansi4: '#ffaaff' }), style);
  copies[1].agentPastel({ agent: true }, 'new', light);
  assert.equal(state.get(key).new, 2);
  assert.deepEqual(state.get(legacy), old);
});

test('stored colors remain stable across mods and module reloads with valid light and dark styles', async () => {
  reset();
  const before = copies[0].agentPastel({ agent: true }, 'remote/t1', dark, true);
  const stored = state.get(key)['remote/t1'];
  for (const copy of copies) {
    assert.deepEqual(copy.agentPastel({ agent: true }, 'remote/t1', dark, true), before);
    for (const theme of [dark, light]) for (const active of [false, true]) {
      const style = copy.agentPastel({ agent: true }, 'remote/t1', theme, active);
      for (const value of Object.values(style)) assert.match(value, /^#[a-f\d]{6}$/i);
      assert.equal(style.foreground, theme.foreground);
    }
  }
  const reloaded = await import(modules[0] + '?reload=colors');
  assert.deepEqual(reloaded.agentPastel({ agent: true }, 'remote/t1', dark, true), before);
  assert.deepEqual(state.get(key), { 'remote/t1': stored });
});

test('agent labels remain readable on light and dark tints, including hover and selection', () => {
  reset();
  function luminance(hex) {
    const channels = hex.slice(1).match(/../g).map(c => parseInt(c, 16) / 255);
    return channels.reduce((sum, c, i) => sum + [0.2126, 0.7152, 0.0722][i]
      * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4), 0);
  }
  for (const theme of [dark, light]) for (const active of [false, true]) {
    for (let slot = 0; slot < 384; slot++) {
      state.set(key, { address: slot });
      const style = copies[0].agentPastel({ agent: true }, 'address', theme, active);
      const checks = [[style.foreground, 4.5], [style.muted, 4.5]];
      if (active) checks.push([style.border, 3]);
      for (const [color, minimum] of checks) for (const fill of [style.background, style.hover]) {
        const a = luminance(color), b = luminance(fill);
        assert.ok((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= minimum, `${color} on ${fill} in slot ${slot}`);
      }
    }
  }
});

test('incomplete themes use bright ANSI colors or the active accent', () => {
  reset();
  const style = t => copies[0].agentPastel({ agent: true }, 'agent', t, true);
  const sparse = { chrome: dark.chrome, foreground: dark.foreground };
  assert.equal(style({ ...sparse, ansi12: dark.ansi4 }).border, style(dark).border);
  assert.equal(style({ ...sparse, accent: dark.ansi4 }).border, style(dark).border);
  assert.equal(style({}), null);
});

test('nonagents and missing addresses do not allocate or change saved colors', () => {
  reset();
  for (const copy of copies) {
    assert.equal(copy.agentPastel({ shell: true }, 't1', dark), null);
    assert.equal(copy.agentPastel(null, 't1', dark), null);
    assert.equal(copy.agentPastel({ agent: true }, '', dark), null);
  }
  assert.equal(state.has(key), false);
});

test('a saturated slot map terminates and deterministically reuses a slot without reassigning history', () => {
  boundedAllocation(`
    const values = Array.from({ length: 384 }, (_, i) => i);
    const history = Object.fromEntries(values.map((value, i) => ['old-' + i, value]));
    const chosen = [];
    for (const copy of copies) {
      reset(); state.set(key, history);
      copy.agentPastel({ agent: true }, 'new-agent', dark);
      const saved = state.get(key); chosen.push(saved['new-agent']);
      assert.ok(values.includes(saved['new-agent']));
      delete saved['new-agent']; assert.deepEqual(saved, history);
    }
    assert.ok(chosen.every(color => color === chosen[0]));
  `);
});

test('allocating many sequential agents remains bounded after the finite palette is consumed', () => {
  boundedAllocation(`
    reset();
    for (let i = 0; i < 1200; i++) copies[i % copies.length].agentPastel({ agent: true }, 'agent-' + i, dark);
    const saved = state.get(key);
    assert.equal(Object.keys(saved).length, 1200);
    assert.equal(new Set(Object.values(saved).slice(0, 384)).size, 384);
    assert.ok(Object.values(saved).every(slot => Number.isInteger(slot) && slot >= 0 && slot < 384));
    const before = structuredClone(saved);
    for (const copy of copies) for (const address of ['agent-0', 'agent-371', 'agent-1199']) copy.agentPastel({ agent: true }, address, dark);
    assert.deepEqual(state.get(key), before);
  `);
});
