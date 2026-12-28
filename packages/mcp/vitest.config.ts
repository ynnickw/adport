import { defineConfig } from 'vitest/config';

// The card tests load the whole tool catalog and open real card pages. On a
// busy machine that can pass the default limit of 5 seconds without a fault.
// Files share loaded modules: loading the catalog again for each one took half
// of the run. A test here must not use vi.mock and must restore what it stubs.
export default defineConfig({ test: { testTimeout: 20_000, isolate: false } });
