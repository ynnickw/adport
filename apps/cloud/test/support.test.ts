import { SESv2Client, type SendEmailCommandInput } from '@aws-sdk/client-sesv2';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { notifySupportMessage, notifyWebsiteSupportMessage } from '@/lib/support/support';
import { resetEnvForTests } from '@/lib/env';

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
