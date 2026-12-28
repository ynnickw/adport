import { defineConfig } from 'vitest/config';

// The connect tests write files and open loopback servers. On a busy machine
// that can take longer than the default 5 seconds.
export default defineConfig({ test: { testTimeout: 20_000 } });
