import postgres from 'postgres';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AdportError } from '@adport/core';
import { apiError, HttpError, parseInput } from '@/lib/http';

const log = vi.spyOn(console, 'error');
beforeEach(() => { log.mockReset(); });
afterEach(() => { log.mockReset(); });

// The driver fills errors from the fields of the server response.
const statement = (fields: object) => Object.assign(Object.create(postgres.PostgresError.prototype) as Error, fields);
const schema = z.object({ name: z.string() });

it.each([
  ['an expired session', new HttpError('Authentication required.', 401), 401, 'Authentication required.'],
  ['a platform failure', new AdportError('PROVIDER_ERROR', 'Reddit did not answer.'), 502, 'Reddit did not answer.'],
  ['text that a database rule raises for users', statement({ code: '23514', routine: 'exec_stmt_raise', message: 'The default project cannot be archived.' }), 403, 'The default project cannot be archived.'],
  ['a database that does not answer', Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), { code: 'ECONNREFUSED' }), 503, 'Adport is temporarily unavailable. Try again in a minute.'],
  ['a failed statement', statement({ code: '42703', routine: 'errorMissingColumn', message: 'column "secret" does not exist' }), 500, 'Internal server error.'],
  ['stored data that does not fit', schema.safeParse({}).error, 500, 'Internal server error.'],
])('answers %s with its own status', async (_name, error, status, text) => {
  const response = apiError(error);
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error: text });
  expect(log).toHaveBeenCalledTimes(status >= 500 ? 1 : 0);
});

it('names the field of an input that does not fit', () => {
  expect(() => parseInput(schema, {})).toThrow(new HttpError('name: Invalid input: expected string, received undefined', 400));
  expect(() => parseInput(schema, {}, 'Enter a name.')).toThrow(new HttpError('Enter a name.', 400));
});
