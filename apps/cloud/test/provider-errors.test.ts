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
    ['Apple Ads OAuth refresh_token failed (HTTP 400, invalid_grant).', 'Apple Ads'],
    ['Spotify OAuth refresh_token failed (HTTP 400).', 'Spotify Ads'],
    ['Pinterest OAuth refresh_token failed (HTTP 400).', 'Pinterest Ads'],
  ])('asks for a new sign-in when a stored one is refused: %s', (raw, label) => {
    expect(describeProviderError(new AdportError('PROVIDER_ERROR', raw, { http_status: 400, sign_in_ended: true }))).toBe(`${label} rejected the stored grant (HTTP 400). It is invalid, expired, or revoked. Open Connections and re-authorize ${label}.`);
  });

  it('does not ask for a new sign-in when the app secret is wrong', () => {
    const error = new AdportError('PROVIDER_ERROR', 'Spotify OAuth refresh_token failed (HTTP 401, invalid_client).', { http_status: 401, sign_in_ended: false });
    expect(describeProviderError(error, 'spotify')).toMatch(/^Spotify Ads request failed \(HTTP 401\)\./);
  });

  it.each([
    ['apple', 'Apple Ads OAuth failed (HTTP 503). Check the client identity.'],
    ['google', 'Google OAuth token refresh failed (503). Re-run `adport connect google` if the refresh token was revoked.'],
    ['microsoft', 'Microsoft OAuth refresh failed (503). Public-client refresh tokens expire after ~90 days.'],
    ['reddit', 'Reddit OAuth refresh failed (HTTP 503); re-authorize if the existing grant was revoked or expired'],
    ['snapchat', 'snapchat: OAuth refresh failed (HTTP 503); re-authorize if the grant was revoked or expired'],
    ['linkedin', 'linkedin: OAuth refresh_token failed (HTTP 503); reauthorize your own app if the grant expired'],
  ])('keeps a temporary sign-in outage retryable: %s', (provider, raw) => {
    expect(describeProviderError(new Error(raw), provider)).toContain('is temporarily unavailable. Retry in a moment.');
    expect(describeProviderError(new Error(raw.replace('503', '400')), provider)).toContain('rejected the stored grant (HTTP 400)');
  });

  it.each([['ga4', 'Google Analytics 4'], ['gsc', 'Google Search Console'], ['gtm', 'Google Tag Manager']])('names the connected product, not another one from the text: %s', (provider, label) => {
    expect(describeProviderError(new AdportError('PROVIDER_ERROR', 'Google API error (HTTP 403)'), provider)).toContain(`${label} denied this request (HTTP 403)`);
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

it.each<[string, string, Record<string, unknown>?]>([['OAuth refresh failed (HTTP 400)', 'authorization'], ['HTTP 403', 'permission'],
  ['HTTP 429 token expired', 'rate_limit'], ['HTTP 503 invalid_grant', 'temporary'], ['unknown', 'unknown'],
  // Numbers next to a known status are IDs.
  ['Ad group 429 not found', 'unknown', { status: 404 }], ['Campaign 503 is archived', 'unknown', { http_status: 400 }],
  ['Campaign 429 failed (HTTP 403)', 'permission'], ['Account 401 is busy', 'rate_limit', { status: 429 }], ['Ad 403 failed', 'temporary', { http_status: 502 }],
  ['Account 503 rejected the token', 'authorization', { http_status: 401 }]])
('returns a stable failure class in CLI and MCP JSON for %s', (message, kind, details) => {
  expect(new AdportError('PROVIDER_ERROR', message, details).toJSON()).toMatchObject({ provider_failure: kind });
  expect(new AdportError('POLICY_VIOLATION', message).toJSON()).not.toHaveProperty('provider_failure');
});
