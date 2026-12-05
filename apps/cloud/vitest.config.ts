import { resolve } from 'node:path';
import { config } from 'dotenv';
import { defineConfig } from 'vitest/config';

if (!process.env.ADPORT_CI_INTEGRATION) config({ path: resolve(import.meta.dirname, '.env.local'), quiet: true });

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  resolve: {
    alias: {
      '@': import.meta.dirname,
      'server-only': resolve(import.meta.dirname, 'test/server-only.ts'),
    },
  },
  test: {
    environment: 'node',
    setupFiles: ['./test/setup-env.ts'],
    testTimeout: 20_000,
    hookTimeout: 20_000,
    // Each database worker owns a pool of up to ten connections.
    maxWorkers: 4,
    sequence: { concurrent: false },
  },
});
