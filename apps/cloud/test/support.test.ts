import { SESv2Client, type SendEmailCommandInput } from '@aws-sdk/client-sesv2';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { notifySupportMessage, notifyWebsiteSupportMessage, retrySupportMessages } from '@/lib/support/support';
import { resetEnvForTests } from '@/lib/env';

const query = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({ db: () => query }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetEnvForTests();
});

function configure() {
  for (const [name, value] of Object.entries({ SES_REGION: 'us-east-1', SES_ACCESS_KEY_ID: 'fixture-access-key', SES_SECRET_ACCESS_KEY: 'fixture-secret-key',
    EMAIL_FROM: 'Adport <notifications@example.test>', SUPPORT_NOTIFICATION_EMAIL: 'owner@example.test' })) vi.stubEnv(name, value);
  resetEnvForTests();
}
const respond = (reply: () => object) => vi.spyOn(SESv2Client.prototype, 'send').mockImplementation(async () => reply());
function payload(send: ReturnType<typeof respond>) {
  const input = send.mock.calls[0]![0].input as SendEmailCommandInput, simple = input.Content!.Simple!;
  return { from: input.FromEmailAddress, to: input.Destination!.ToAddresses, replyTo: input.ReplyToAddresses, subject: simple.Subject!.Data!, html: simple.Body!.Html!.Data!, text: simple.Body!.Text!.Data! };
}

describe('support notification', () => {
  it('sends a message again whose email failed and records each result', async () => {
    const row = { kind: 'support', subject: 'SAML setup request', message: 'Please verify this domain.', pagePath: null, createdAt: new Date(),
      organizationName: 'Example', senderName: 'A User', senderEmail: 'user@example.test' };
    const updates: unknown[][] = [];
    query.mockImplementation(async (parts: TemplateStringsArray, ...values: unknown[]) => {
      if (parts.join('?').includes('update public.feedback')) { updates.push(values); return []; }
      return [{ ...row, id: 'first' }, { ...row, id: 'second' }];
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await retrySupportMessages();
    expect(query).not.toHaveBeenCalled();

    configure();
    const replies = [() => ({ MessageId: 'email_test' }), () => { throw new Error('offline'); }];
    const send = respond(() => replies.shift()!());
    await retrySupportMessages();
    expect(payload(send)).toMatchObject({ to: ['owner@example.test'], replyTo: ['user@example.test'], subject: '[Adport support] SAML setup request' });
    expect(updates).toContainEqual(['email_test', 'first']);
    expect(updates).toContainEqual(['The email service could not be reached.', 'second']);
    expect(log).toHaveBeenCalledOnce();
  });

  it('sends public questions only to the configured inbox with an escaped body and reply address', async () => {
    configure();
    const send = respond(() => ({}));
    await notifyWebsiteSupportMessage({ email: 'visitor@example.test', kind: 'support', message: 'Question about <script>accounts</script>\nwith details', pagePath: '/pricing' });
    const mail = payload(send);
    expect(mail.to).toEqual(['owner@example.test']);
    expect(mail.replyTo).toEqual(['visitor@example.test']);
    expect(mail.subject).not.toContain('\n');
    expect(mail.html).toContain('&lt;script&gt;accounts&lt;/script&gt;<br>with details');
    expect(mail.html).not.toContain('<script>');
    expect(mail.html).toContain('/pricing');
    expect(mail.text).toContain('Question about <script>accounts</script>\nwith details');
  });

  it('does not claim success when public support email delivery fails', async () => {
    configure();
    respond(() => { throw new Error('offline'); });
    await expect(notifyWebsiteSupportMessage({ email: 'visitor@example.test', kind: 'bug', message: 'A useful issue description.' })).rejects.toThrow('Support email delivery failed.');
  });

  it('escapes user content and sends from the configured sender', async () => {
    configure();
    const send = respond(() => ({ MessageId: 'email_test' }));
    await expect(notifySupportMessage({
      feedback: { id: 'feedback-id', kind: 'bug', subject: '<script>subject</script>', message: 'Broken <button>', pagePath: '/dashboard' , createdAt: new Date() },
      organizationName: 'Example & Co', senderName: 'A User', senderEmail: 'user@example.test',
    })).resolves.toBe('email_test');
    const body = payload(send);
    expect(body.from).toBe('Adport <notifications@example.test>');
    expect(body.to).toEqual(['owner@example.test']);
    expect(body.html).toContain('&lt;script&gt;subject&lt;/script&gt;');
    expect(body.html).toContain('Example &amp; Co');
    expect(body.html).not.toContain('<script>');
    expect(body.text).toContain('Feedback ID: feedback-id');
  });
});
