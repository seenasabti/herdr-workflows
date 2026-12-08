// Loaded before every test file: npm test runs node --import ./tests/setup.js.
// Herdr supplies these modules at runtime. Tests resolve them to stubs, and
// the UI stub re-exports the core stub, so every test shares one Herdr state.
import { registerHooks } from 'node:module';

const stubs = {
  herdr: new URL('./ui-herdr-stub.js', import.meta.url).href,
  'gpui-kit': new URL('./gpui-stub.js', import.meta.url).href,
  'gpui-base': new URL('./gpui-stub.js', import.meta.url).href
};
registerHooks({ resolve(specifier, context, next) {
  return Object.hasOwn(stubs, specifier) ? { url: stubs[specifier], shortCircuit: true } : next(specifier, context);
} });
