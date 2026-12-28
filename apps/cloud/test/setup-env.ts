const hasDatabaseEnvironment = Boolean(
  process.env.NEXT_PUBLIC_SUPABASE_URL
  && process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  && process.env.SUPABASE_SECRET_KEY
  && process.env.SUPABASE_DB_URL,
);

if (process.env.ADPORT_RUN_DATABASE_TESTS === '1') {
  if (!hasDatabaseEnvironment) throw new Error('Provide explicit disposable local database settings for integration tests.');
  for (const value of [process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_DB_URL!]) {
    if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(value).hostname)) throw new Error('Database integration tests require loopback endpoints.');
  }
}

if (process.env.ADPORT_HTTP_TEST_BASE_URL && (process.env.ADPORT_RUN_DATABASE_TESTS !== '1'
  || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(process.env.ADPORT_HTTP_TEST_BASE_URL).hostname))) {
  throw new Error('HTTP integration tests require an explicitly opted-in loopback database and server.');
}

process.env.NEXT_PUBLIC_SUPABASE_URL ??= 'https://example.supabase.co';
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??= 'test-publishable-key-000000000000';
process.env.SUPABASE_SECRET_KEY ??= 'test-secret-key-0000000000000000';
process.env.SUPABASE_DB_URL ??= 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
process.env.ADPORT_CLOUD_BASE_URL ??= 'https://app.adport.test';
process.env.ADPORT_CLOUD_ENCRYPTION_KEY ??= 'dGVzdC1lbmNyeXB0aW9uLWtleS0zMi1ieXRlcyEhISE=';
process.env.ADPORT_API_KEY_PEPPER ??= 'test-api-key-pepper-00000000000000000000000000000000';
process.env.ADPORT_MCP_OAUTH_SIGNING_KEY ??= 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=';
// Database billing fixtures stub Stripe methods; never require a real secret.
process.env.STRIPE_SECRET_KEY ??= 'sk_test_local_fixture_no_remote_access';

// jsdom does not implement showModal or close.
if (typeof HTMLDialogElement !== 'undefined') {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
}
