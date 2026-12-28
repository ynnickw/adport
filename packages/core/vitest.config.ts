import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@adport/core': fileURLToPath(new URL('./src/index.ts', import.meta.url)) } },
  // Files and child processes can take longer than the default 5 seconds on a busy machine.
  test: { testTimeout: 20_000 },
});
