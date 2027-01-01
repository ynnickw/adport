import { TOOL_PROVIDERS } from '@adport/core';
import { expect, it } from 'vitest';
import { connectors } from '../src/connectors.js';

it('has one lazy connection wizard per public provider', () => {
  expect(Object.keys(connectors).sort()).toEqual([...TOOL_PROVIDERS].sort());
});
