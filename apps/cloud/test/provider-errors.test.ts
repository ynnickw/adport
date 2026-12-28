import { describe, expect, it } from 'vitest';
import { AdportError } from '@adport/core';
import { describeProviderError } from '@/lib/connections/provider-errors';

describe('browser-safe provider errors', () => {
  it.each(['Google Ads', 'Snapchat', 'Spotify', 'Pinterest', 'LinkedIn', 'X'])('does not mislabel a %s permission failure as an expired grant', name => {
    const text = describeProviderError(new AdportError('PROVIDER_ERROR', `${name}: HTTP 403. secret-token invalid permissions`));
    expect(text).toContain('Check API application approval');
    expect(text).not.toContain('invalid, expired, or revoked');
    expect(text).not.toContain('secret-token');
  });
  it('never echoes tokens or CLI instructions', () => {
    const raw = new AdportError('PROVIDER_ERROR', 'Meta Marketing API error (HTTP 401, code 190): Malformed access token EAAB-secret-token The access token is invalid or expired. Run `adport connect meta`.');
    const text = describeProviderError(raw);
    expect(text).not.toContain('EAAB-secret-token');
    expect(text).not.toContain('adport connect');
    expect(text).toContain('Meta Ads');
    expect(text).toContain('HTTP 401');
    expect(text).toContain('re-authorize');
  });

  it.each([
    ['Apple Ads OAuth failed (HTTP 400, invalid_client). Check the client identity.', 'Apple Ads'],
    ['spotify: OAuth refresh_token failed (HTTP 400)', 'Spotify Ads'],
    ['pinterest: OAuth refresh_token failed (HTTP 400)', 'Pinterest Ads'],
  ])('asks for a new sign-in when a stored one is refused: %s', (raw, label) => {
    expect(describeProviderError(new Error(raw))).toBe(`${label} rejected the stored grant (HTTP 400). It is invalid, expired, or revoked. Open Connections and re-authorize ${label}.`);
  });

  it('keeps a temporary sign-in outage retryable', () => {
    expect(describeProviderError(new Error('Apple Ads OAuth failed (HTTP 503). Check the client identity.'))).toContain('Retry in a moment');
  });

  it('keeps generic provider failures generic', () => {
    expect(describeProviderError(new AdportError('PROVIDER_ERROR', 'TikTok API error 50000: internal'), 'tiktok')).toMatch(/TikTok Ads request failed/);
    expect(describeProviderError(new Error('No ad providers are connected.'))).toBe('No ad platform is connected yet.');
  });

  it('does not mislabel Google customer permissions as an expired OAuth grant', () => {
    const text = describeProviderError(new AdportError(
      'PROVIDER_ERROR',
      "Google Ads API error (HTTP 403): The caller does not have permission. User doesn't have permission to access customer; set login-customer-id.",
    ), 'google');
    expect(text).toContain('account access failed (HTTP 403)');
    expect(text).toContain('manager account');
    expect(text).not.toContain('invalid, expired, or revoked');
  });
});

it.each([['OAuth refresh failed (HTTP 400)', 'authorization'], ['HTTP 403', 'permission'],
  ['HTTP 429 token expired', 'rate_limit'], ['HTTP 503 invalid_grant', 'temporary'], ['unknown', 'unknown']])
('returns a stable failure class in CLI and MCP JSON for %s', (message, kind) => {
  expect(new AdportError('PROVIDER_ERROR', message).toJSON()).toMatchObject({ provider_failure: kind });
  expect(new AdportError('POLICY_VIOLATION', message).toJSON()).not.toHaveProperty('provider_failure');
});
