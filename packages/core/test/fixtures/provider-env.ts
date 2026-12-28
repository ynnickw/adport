import { TOOL_PROVIDERS } from '@adport/core';

/** Remove the developer's own provider credentials, so a test never reaches a real account. */
export function clearProviderEnv(): void {
  const prefixes = TOOL_PROVIDERS.map((provider) => `${provider.toUpperCase()}_`);
  for (const key of Object.keys(process.env)) {
    if (prefixes.some((prefix) => key.startsWith(prefix))) delete process.env[key];
  }
}
