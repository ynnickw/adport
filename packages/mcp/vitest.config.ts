import { defineConfig } from 'vitest/config';

// The card tests load the whole tool catalog and open real card pages. On a
// busy machine that can pass the default limit of 5 seconds without a fault.
export default defineConfig({ test: { testTimeout: 20_000 } });
