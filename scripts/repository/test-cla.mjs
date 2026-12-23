import assert from 'node:assert/strict';
import test from 'node:test';
import { missingSignatures } from './check-cla.mjs';

const user = (login, type = 'User') => ({ login, type });
const signature = { github: 'Octocat', name: 'Mona Lisa', date: '2026-12-31', version: '1.0' };

test('the owner and bots do not sign, everyone else does', () => {
  assert.deepEqual(missingSignatures([user('ynnickw'), user('dependabot[bot]', 'Bot')], []), []);
  assert.deepEqual(missingSignatures([user('octocat'), user('octocat')], []), ['octocat']);
  assert.deepEqual(missingSignatures([user('octocat')], [signature]), []);
});

test('every commit author needs a linked account and a signature', () => {
  assert.deepEqual(missingSignatures([user('octocat'), user('hubot')], [signature]), ['hubot']);
  assert.equal(missingSignatures([user('octocat'), null], [signature]).length, 1);
});

test('incomplete entries and other versions do not count', () => {
  for (const change of [{ name: ' ' }, { date: 'today' }, { version: '0.9' }]) {
    assert.deepEqual(missingSignatures([user('octocat')], [{ ...signature, ...change }]), ['octocat']);
  }
});
