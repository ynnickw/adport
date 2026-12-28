// Optional browser leg of the isolated Cloud integration run. No provider credentials.
import assert from 'node:assert/strict';
import { randomUUID, createHmac, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
const requireCloud = createRequire(new URL('../../apps/cloud/package.json', import.meta.url));
const { createClient } = requireCloud('@supabase/supabase-js');
const { createServerClient } = requireCloud('@supabase/ssr');
const { default: postgres } = requireCloud('postgres');
const { env } = process;
const { chromium, webkit } = requireCloud(env.ADPORT_PLAYWRIGHT_PATH || 'playwright');
const base = env.ADPORT_CLOUD_BASE_URL, url = env.NEXT_PUBLIC_SUPABASE_URL;
assert.equal(env.ADPORT_CI_INTEGRATION, '1');
assert.equal(env.ADPORT_RUN_DATABASE_TESTS, '1');
for (const target of [base, url, env.SUPABASE_DB_URL]) assert.equal(new URL(target).hostname, '127.0.0.1');
const sql = postgres(env.SUPABASE_DB_URL, { prepare: false });
const admin = createClient(url, env.SUPABASE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const email = 'studio-' + randomUUID().slice(0, 5) + '@example.test', password = randomUUID() + '!bA3';
const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
if (error) throw error;
const user = data.user.id;
const cookies = [];
const client = createServerClient(url, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
  cookies: { getAll: () => [], setAll: entries => cookies.push(...entries.map(({ name, value }) => ({ name, value, url: base }))) },
});
const { error: signInError } = await client.auth.signInWithPassword({ email, password });
if (signInError) throw signInError;
const [{ organization_id: project }] = await sql`select organization_id from private.project_memberships where user_id = ${user}`;
await sql`update public.organizations set name = 'Studio Atlas' where id = ${project}`;
await sql`update public.organization_subscriptions set plan = 'growth', status = 'active' where organization_id = ${project}`;
const [{ id }] = await sql`insert into public.connections (organization_id,provider,connected_by) values (${project},'google',${user}) returning id`;
await sql`insert into public.organization_ad_accounts (organization_id,connection_id,provider,account_id,name,currency,enabled)
  values (${project},${id},'google','1111111111','Atlas mobile','EUR',true)`;
const key = 'adp_' + randomBytes(32).toString('base64url');
await sql`insert into public.api_keys (organization_id, name, key_prefix, secret_hash, scopes, created_by)
  values (${project},'Atlas research assistant',${key.slice(0,12)},${createHmac('sha256', env.ADPORT_API_KEY_PEPPER).update(key).digest('hex')},array['tools:read'],${user})`;
const engine = env.ADPORT_BROWSER === 'webkit' ? webkit : chromium;
const browser = await engine.launch({ executablePath: env.ADPORT_BROWSER_PATH });
const page = await browser.newPage({ viewport: { width: 1366, height: 960 }, reducedMotion: 'reduce' });
await page.context().addCookies(cookies);
await page.route(url => url.origin !== base, route => route.abort());
page.on('requestfailed', request => {
  if (request.url().startsWith(base + '/api/dashboard/brief')) errors.push(request.failure()?.errorText);
});
const button = name => page.getByRole('button', { name, exact: true });
const shot = async name => {
  if (!env.ADPORT_QA_DIR) return;
  mkdirSync(env.ADPORT_QA_DIR, { recursive: true });
  await page.screenshot({ path: resolve(env.ADPORT_QA_DIR, name + '.png') });
};
const errors = [];
const accessibility = async (stage, selector) => {
  if (!env.ADPORT_AXE_PATH) return;
  await page.evaluate(requireCloud(env.ADPORT_AXE_PATH).source);
  const violations = await page.evaluate(async target => {
    const result = await window.axe.run(document.querySelector(target), { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] });
    return result.violations.map(issue => [issue.id, issue.nodes.map(node => [node.target, node.failureSummary])]);
  }, selector);
  console.log(stage, JSON.stringify(violations));
  errors.push(...violations);
};
page.on('pageerror', err => { console.error('Browser error on', new URL(page.url()).pathname, err.message); errors.push(err.message); });
page.setDefaultTimeout(30000);
try {
  await page.goto(base + '/onboarding?step=agent');
  const checkSetup = async stage => {
    for (const width of [320, 390, 430, 820, 1366]) {
      await page.setViewportSize({ width, height: width > 600 ? 960 : 844 });
      await page.evaluate(() => document.fonts.ready);
      await page.evaluate(() => { window.scrollTo(0, 0); document.querySelector('.setup-scroll').scrollTop = 0; });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
        [...document.querySelectorAll('.setup-scroll, .setup-connect, .first-answer-topics')].every(el => el.scrollWidth <= el.clientWidth + 1)),
      'Setup overflow at ' + width);
      if (width <= 430) {
        assert.ok(await page.locator('.setup-assistant-tabs button, .first-answer-topics button, .setup-progress button').evaluateAll(
          nodes => nodes.every(node => node.getBoundingClientRect().height >= 40)), 'Small setup target at ' + width);
        assert.ok(await page.locator('.setup-connect-body').evaluate(el => el.getBoundingClientRect().top < 450));
      }
      if ([390, 1366].includes(width)) await shot(stage + '-' + width);
    }
  };
  await button('Generate my brief').waitFor();
  assert.equal(await page.locator('.onboarding-title button, .onboarding-title a').count(), 0);
  await checkSetup('connect');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: /Switch organization or project/ }).click();
  await button('Edit workspace names').click();
  await page.getByLabel('First project name').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1366, height: 960 });
  await button('Generate my brief').click();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await button('Generate my brief').focus();
  await page.keyboard.press('Enter');
  await page.getByLabel('Client material (optional)').fill('Atlas helps indie developers market mobile apps. Focus on first-time purchasers.');
  await button('Create draft').click();
  await page.getByLabel('What counts as success?').fill('First purchase from a new customer');
  await page.getByLabel('Measurement source (optional)').fill('Stripe');
  await page.getByLabel(/Current priorities/).fill('Validate first-purchase tracking\nReview screenshot and competitor campaigns');
  await button('Resume later').click();
  await page.waitForLoadState('networkidle');
  await page.reload();
  await button('Resume draft').click();
  assert.equal(await page.getByLabel('Measurement source (optional)').inputValue(), 'Stripe');
  await button('Review changes').click();
  await page.getByText('Only these brief fields', { exact: false }).waitFor();
  await shot('review');
  await accessibility('review', 'dialog');
  await button('Save brief').click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.locator('.setup-draft').waitFor({ state: 'detached' });
  assert.equal(await button('Generate my brief').count(), 0);
  assert.equal(await button('Edit brief').count(), 0);
  await shot('onboarding');
  // Only the external assistant sign-in status is simulated. The saved brief is read from the test database.
  await page.route(base + '/api/onboarding?organization_id=' + project + '&agent=*', route => route.fulfill({ json: {
    authorized: true, verified: false, hasAccounts: true, providers: ['google'], clientName: 'ChatGPT',
  } }));
  await page.getByRole('tab', { name: 'Codex', exact: true }).click();
  await page.getByRole('tab', { name: 'ChatGPT', exact: true }).click();
  await button('Copy prompt').waitFor();
  await checkSetup('prompt');
  await page.getByText('View prompt', { exact: true }).click();
  const prompt = await page.getByLabel('Prompt to copy manually').inputValue();
  assert.ok(prompt.includes(project) && prompt.includes('brief_get') && prompt.includes('new paying customers'));
  assert.ok(prompt.includes('Do not make any ad changes or save anything') && !prompt.includes('Stripe') && !prompt.includes('Atlas helps'));
  await page.unroute(base + '/api/onboarding?organization_id=' + project + '&agent=*');
  await button('Skip assistant setup').or(button('Continue to dashboard')).click();
  await page.waitForURL(/\/dashboard/);
  await page.setViewportSize({ width: 390, height: 844 });
  const rail = page.locator('.area-rail');
  await rail.getByRole('link', { name: 'Results', exact: true }).waitFor();
  assert.ok(await rail.evaluate(el => el.scrollWidth <= innerWidth && el.getBoundingClientRect().bottom <= innerHeight));
  const tabs = page.locator('.area-pages:visible');
  assert.ok(await tabs.evaluate(el => el.scrollWidth <= el.clientWidth), 'Results tabs must fit on a phone');
  await rail.getByRole('link', { name: 'Assistants', exact: true }).click();
  await page.getByRole('link', { name: 'Project brief', exact: true }).click();
  await page.waitForURL(/\/dashboard\/brief/);
  await tabs.locator('a[href="/dashboard/brief"][aria-current="page"]').waitFor();
  await page.setViewportSize({ width: 1366, height: 960 });
  await page.getByText('New paying customers', { exact: true }).waitFor();
  await button('Add note').click();
  const kind = page.getByRole('combobox', { name: 'Note type' });
  await kind.click();
  assert.ok(await kind.evaluate(e => e === document.activeElement));
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.getByRole('combobox', { name: 'Note type: Decision', exact: true }).waitFor();
  await page.getByRole('listbox').waitFor({ state: 'hidden' });
  await page.getByLabel('New note').fill('Review holiday spend. Daily observations of €6 and €3 do not authorize restoring spend.');
  await page.getByText('Evidence, campaign and follow-up').click();
  await page.getByLabel('Review on').fill('2027-01-02');
  await button('Add note').click();
  await page.getByLabel('New note').waitFor({ state: 'hidden' });
  await page.getByText('2 Jan 2027', { exact: false }).first().waitFor();
  await button('Add note').click();
  await page.getByRole('combobox', { name: 'Note type' }).click();
  await page.getByRole('option', { name: 'Experiment' }).click();
  await page.getByLabel('New note').fill('Review the acquisition pilot against first purchases.');
  await page.getByText('Evidence, campaign and follow-up').click();
  await page.getByLabel('Review on').fill('2027-01-17');
  await button('Add note').click();
  await page.getByText('17 Jan 2027', { exact: false }).first().waitFor();
  const result = await fetch(base + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + key,
    'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'brief_get', arguments: {} } }) });
  assert.equal(result.status, 200);
  const response = await result.text();
  assert.ok(response.includes('First purchase from a new customer'));
  assert.ok(response.includes('2027-01-02') && response.includes('2027-01-17'));
  assert.ok(!response.includes('"isError":true'));
  await page.waitForLoadState('networkidle');
  await page.reload();
  // Scope to the active dashboard. A streamed Next response can also hold a hidden copy until hydration.
  await page.getByRole('main').getByText(/Last assistant read · Atlas research assistant/).waitFor();
  await page.getByRole('main').getByText('Assistant access and reads').click();
  await button('Preview what your assistant sees').click();
  await page.getByRole('dialog').getByText(/"access": "read"/).waitFor();
  await page.keyboard.press('Escape');
  await button('Manage access').click();
  await page.getByRole('combobox', { name: 'Ad changes' }).click();
  await page.getByRole('option', { name: 'Delegate a campaign pause' }).click();
  await page.getByRole('combobox', { name: 'Account: Select an enabled account', exact: true }).click();
  await page.getByRole('option', { name: /Atlas mobile/ }).click();
  await page.getByLabel('Exact campaign ID').fill('123');
  await page.getByLabel(/Expires within/).fill(new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 16));
  await button('Review access').click();
  await page.getByText(/Pause campaign 123 on Atlas mobile.*1 attempt across all assistants/).waitFor();
  await shot('grant');
  await accessibility('grant', 'dialog');
  await button('Confirm access').click();
  await page.getByText(/0 of 1 shared attempts/).waitFor();
  await button('Revoke pause').click();
  await button('Revoke pause').waitFor({ state: 'hidden' });
  await page.getByText('Preview only', { exact: true }).waitFor();
  await page.getByRole('main').getByText('Assistant access and reads').click();
  await page.getByText('Assistant authority updated.', { exact: true }).first().waitFor({ state: 'hidden' });
  for (const width of [1366, 820, 430, 390, 320]) {
    await page.setViewportSize({ width, height: width > 600 ? 960 : 860 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.evaluate(() => document.fonts.ready);
    assert.ok(await page.evaluate(w => document.documentElement.scrollWidth <= w && Array.from(document.querySelectorAll('main .brief-card')).every(e => e.getBoundingClientRect().right <= w + 1), width), 'Overflow at ' + width);
    await shot('brief-' + width);
    if ([1366, 390].includes(width)) await accessibility('brief-' + width, 'main');
  }
  const experiment = page.locator('#notes li').filter({ hasText: 'acquisition pilot' });
  await experiment.getByText('Review note').click();
  await experiment.getByRole('combobox', { name: /Note status/ }).click();
  await page.getByRole('option', { name: 'Resolved' }).click();
  await experiment.getByRole('button', { name: 'Save status' }).click();
  await button('Review suggestion').click();
  await page.getByLabel('New note').fill('The acquisition pilot needs a larger sample before we decide.');
  await page.getByLabel('Evidence', { exact: true }).fill('Pilot review, Jan 17');
  await button('Save suggestion').click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.locator('#notes').getByText('The acquisition pilot needs a larger sample before we decide.', { exact: true }).waitFor();
  assert.equal(await button('Review suggestion').count(), 0);
  await button('Edit objective').click();
  await page.getByLabel('What counts as success?').fill('Revised definition');
  await button('Review changes').click();
  await button('Save brief').click();
  await page.getByText('Revised definition', { exact: true }).waitFor();
  await page.getByText(/Changed since read/).first().waitFor();
  await page.getByText(/Revision history/).click();
  await button('Compare').first().click();
  await page.getByRole('dialog').getByText(/First purchase from a new customer/).waitFor();
  await page.getByRole('dialog').getByText(/Revised definition/).waitFor();
  await button('Restore revision').click();
  await page.getByText('First purchase from a new customer', { exact: true }).waitFor();
  const [saved] = await sql`select revision, objective from private.project_briefs where organization_id = ${project}`;
  assert.equal(saved.revision, 3);
  assert.equal(saved.objective.source, 'Stripe');
  const [access] = await sql`select mode, revision from private.brief_authority where organization_id = ${project}`;
  assert.equal(access.mode, 'preview');
  assert.equal(access.revision, 2);
  assert.equal((await sql`select * from private.project_budgets where organization_id = ${project}`).length, 0);
  assert.equal((await sql`select * from private.brief_notes where organization_id = ${project}`).length, 3);
  assert.deepEqual(errors, []);
  console.log('Brief browser journey passed on ' + engine.name());
} catch (error) {
  await shot('failure');
  console.error(page.url().split('?')[0], (await page.locator('body').innerText()).slice(-1400), errors);
  throw error;
} finally {
  await browser.close();
  await sql.end();
}
