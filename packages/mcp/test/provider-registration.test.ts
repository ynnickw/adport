import { TOOL_PROVIDERS } from '@adport/core';
import { expect, it } from 'vitest';
import { providerFactories } from '../src/providers.js';

it('registers a distinct local factory for every provider in the catalog', () => {
  expect(Object.keys(providerFactories).sort()).toEqual([...TOOL_PROVIDERS].sort());
  expect(new Set(Object.values(providerFactories)).size).toBe(TOOL_PROVIDERS.length);
});
