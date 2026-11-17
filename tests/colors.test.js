import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const stub = new URL('./herdr-stub.js', import.meta.url).href;
const modules = ['herdr-workflows-agents', 'herdr-workflows-pane', 'herdr-workflows-tabs'].map(name => new URL(`../mods/${name}/colors.js`, import.meta.url).href);
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'herdr') return { url: stub, shortCircuit: true };
  return next(specifier, context);
} });
const { state, reset } = await import('./herdr-stub.js');
const copies = await Promise.all(modules.map(url => import(url)));
const key = 'herdr-workflows.agent-colors.catppuccin.v1';
const base = ['#b4befe', '#fab387', '#a6e3a1', '#89b4fa', '#f9e2af', '#f38ba8'];
const dark = { chrome: '#171a21', foreground: '#ffffff', muted: '#aaaaaa' };
const light = { chrome: '#f7f8fa', foreground: '#171a21', muted: '#666666' };

// A subprocess deadline interrupts synchronous loops, unlike a test timeout.
function boundedAllocation(body) {
  const script = `import assert from 'node:assert/strict';
    import { registerHooks } from 'node:module';
    registerHooks({ resolve(s, c, next) { return s === 'herdr' ? { url: ${JSON.stringify(stub)}, shortCircuit: true } : next(s, c); } });
    const { state, reset } = await import(${JSON.stringify(stub)});
    const copies = await Promise.all(${JSON.stringify(modules)}.map(url => import(url)));
    const key = ${JSON.stringify(key)}, base = ${JSON.stringify(base)}, dark = ${JSON.stringify(dark)};
    ${body}`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.error, undefined, `Color allocation must terminate: ${result.error?.message}`);
  assert.equal(result.status, 0, result.stderr || result.stdout);
}

test('all three mods keep identical pastel allocation code and the six initial Catppuccin colors', () => {
  reset();
  const sources = modules.map(url => readFileSync(new URL(url), 'utf8'));
  assert.equal(sources[0], sources[1]); assert.equal(sources[1], sources[2]);
  for (let i = 0; i < base.length; i++) copies[i % copies.length].agentPastel({ agent: true }, `t${i}`, dark);
  assert.deepEqual(Object.values(state.get(key)), base);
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

test('nonagents and missing addresses do not allocate or change saved colors', () => {
  reset();
  for (const copy of copies) {
    assert.equal(copy.agentPastel({ shell: true }, 't1', dark), null);
    assert.equal(copy.agentPastel(null, 't1', dark), null);
    assert.equal(copy.agentPastel({ agent: true }, '', dark), null);
  }
  assert.equal(state.has(key), false);
});

test('a saturated historic palette terminates and deterministically reuses a color without reassigning history', () => {
  boundedAllocation(`
    function oldColor(index) {
      const hue = ((index * 137.507764 + 17) % 360) / 60;
      const chroma = .24, x = chroma * (1 - Math.abs(hue % 2 - 1));
      const channels = hue < 1 ? [chroma,x,0] : hue < 2 ? [x,chroma,0] : hue < 3 ? [0,chroma,x] : hue < 4 ? [0,x,chroma] : hue < 5 ? [x,0,chroma] : [chroma,0,x];
      return '#' + channels.map(v => Math.round((v + .67) * 255).toString(16).padStart(2, '0')).join('');
    }
    const values = [...new Set([...base, ...Array.from({ length: 10000 }, (_, i) => oldColor(i))])];
    assert.equal(values.length, 372);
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
    assert.deepEqual(Object.values(saved).slice(0, 6), base);
    assert.ok(Object.values(saved).every(color => /^#[a-f\\d]{6}$/i.test(color)));
    const before = structuredClone(saved);
    for (const copy of copies) for (const address of ['agent-0', 'agent-371', 'agent-1199']) copy.agentPastel({ agent: true }, address, dark);
    assert.deepEqual(state.get(key), before);
  `);
});
