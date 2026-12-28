import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { onTestFinished, vi } from 'vitest';

/** Point ADPORT_HOME at an empty folder until the current test ends. */
export function useTempHome(): string {
  const home = mkdtempSync(path.join(os.tmpdir(), 'adport-test-'));
  vi.stubEnv('ADPORT_HOME', home);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });
  return home;
}
