import { readFileSync, writeFileSync } from 'node:fs';
import { renderEmail } from '../../apps/cloud/lib/email/layout.ts';
import { pendingInvitationRedirectUrl } from '../../apps/cloud/lib/organizations/invitations.ts';

const configPath = new URL('../../supabase/config.toml', import.meta.url);
const config = readFileSync(configPath, 'utf8');
const sampleOrigin = 'https://example.test';
const invitationPathPrefix = pendingInvitationRedirectUrl(sampleOrigin, '').slice(sampleOrigin.length);
const isInvite = `{{ $prefix := print .SiteURL ${JSON.stringify(invitationPathPrefix)} }}{{ $redirect := or .RedirectTo "" }}{{ $isInvite := and (ge (len $redirect) (len $prefix)) (eq (slice $redirect 0 (len $prefix)) $prefix) }}`;
const magicLinkCopy = (invite, signIn) => `{{ if $isInvite }}${invite}{{ else }}${signIn}{{ end }}`;
const unrequested = 'If you didn’t request this, you can ignore this email.';
const unusedInvite = 'If you weren’t expecting an invitation, you can ignore this email.';
const contact = '<a href="mailto:yannick@adport.dev" style="color:#a43b00;text-decoration:underline">contact Adport support</a>';
const security = `If you didn’t make this change, ${contact}.`;
const redeem = (label) => ({ label, href: '{{ .ConfirmationURL }}' });

const emails = {
  confirmation: {
    preheader: 'Confirm your email address to finish setting up your Adport account.',
    heading: 'Confirm your email address',
    body: 'Verify this email address to finish setting up your Adport account.',
    action: redeem('Confirm email address'),
    detail: unrequested,
  },
  invite: {
    preheader: 'Accept your invitation to join an Adport workspace.',
    heading: 'You’re invited to Adport',
    body: 'You’ve been invited to join a workspace on Adport. Accept the invitation to get started.',
    action: redeem('Accept invitation'),
    detail: unusedInvite,
  },
  magic_link: {
    preheader: magicLinkCopy('Accept your invitation to join an Adport workspace.', 'Use this one-time link to sign in to Adport.'),
    heading: magicLinkCopy('You’re invited to Adport', 'Sign in to Adport'),
    body: magicLinkCopy(
      'You’ve been invited to join a workspace on Adport. Use the link below to sign in and accept your invitation.',
      'Use the button below to sign in to your Adport account. This link expires and can only be used once.',
    ),
    action: redeem(magicLinkCopy('Accept invitation', 'Sign in to Adport')),
    detail: magicLinkCopy(unusedInvite, unrequested),
  },
  recovery: {
    preheader: 'Choose a new password for your Adport account.',
    heading: 'Reset your Adport password',
    body: 'Use the button below to choose a new password for your Adport account.',
    action: redeem('Reset password'),
    detail: 'If you didn’t request a reset, you can ignore this email. Your password will stay the same.',
  },
  email_change: {
    preheader: 'Approve the email address change on your Adport account.',
    heading: 'Confirm your email change',
    body: 'You requested to change the email address on your Adport account to <strong>{{ .NewEmail }}</strong>. Confirm the change below.',
    action: redeem('Confirm email change'),
    detail: `If you didn’t request this change, leave the link unused and ${contact}.`,
  },
  reauthentication: {
    preheader: 'Use your one-time code to continue in Adport.',
    heading: 'Your Adport verification code',
    body: `Enter this one-time code in Adport to continue.
      <p class="email-code" style="margin:20px 0 0;padding:14px 16px;border-radius:7px;background-color:#fff1e7;color:#292925;font-family:Consolas,monospace;font-size:26px;line-height:32px;font-weight:700;letter-spacing:4px">{{ .Token }}</p>`,
    detail: 'Keep this code private. If you didn’t request it, you can ignore this email.',
  },
  password_changed_notification: {
    heading: 'Your Adport password changed',
    body: 'The password for your Adport account was changed.',
  },
  email_changed_notification: {
    heading: 'Your Adport email address changed',
    body: 'The email address for your Adport account changed from <strong>{{ .OldEmail }}</strong> to <strong>{{ .Email }}</strong>.',
  },
  phone_changed_notification: {
    heading: 'Your Adport phone number changed',
    body: 'The phone number on your Adport account changed from <strong>{{ .OldPhone }}</strong> to <strong>{{ .Phone }}</strong>.',
  },
  identity_linked_notification: {
    heading: 'Sign-in method added',
    body: 'A sign-in method (<strong>{{ .Provider }}</strong>) was added to the Adport account for <strong>{{ .Email }}</strong>.',
  },
  identity_unlinked_notification: {
    heading: 'Sign-in method removed',
    body: 'A sign-in method (<strong>{{ .Provider }}</strong>) was removed from the Adport account for <strong>{{ .Email }}</strong>.',
  },
  mfa_factor_enrolled_notification: {
    heading: 'Verification method added',
    body: 'A verification method (<strong>{{ .FactorType }}</strong>) was added to your Adport account.',
  },
  mfa_factor_unenrolled_notification: {
    heading: 'Verification method removed',
    body: 'A verification method (<strong>{{ .FactorType }}</strong>) was removed from your Adport account.',
  },
};

const payload = {};
for (const [name, email] of Object.entries(emails)) {
  const notification = name.endsWith('_notification');
  const section = notification
    ? `auth.email.notification.${name.replace(/_notification$/, '')}`
    : `auth.email.template.${name}`;
  const relativePath = `./supabase/templates/${name}.html`;
  const file = new URL(`../../${relativePath}`, import.meta.url);
  const sectionStart = config.indexOf(`\n[${section}]\n`);
  const sectionEnd = config.indexOf('\n[', sectionStart + 1);
  const settings = config.slice(sectionStart, sectionEnd === -1 ? undefined : sectionEnd);
  const subject = settings.match(/^subject = (["'])(.*)\1$/m)?.[2];
  if (sectionStart < 0 || !subject || !settings.includes(`content_path = "${relativePath}"`)) {
    throw new Error(`Missing subject or template path in supabase/config.toml for ${section}`);
  }

  // Existing members receive a magic link when invited. Match the callback
  // produced by pendingInvitationRedirectUrl without changing its auth flow.
  const prefix = name === 'magic_link' ? isInvite : '';
  if (prefix && !subject.startsWith(prefix)) throw new Error('Invitation matching differs between the magic-link subject and body.');
  const html = prefix + renderEmail({
    preheader: email.heading,
    ...(notification ? { detail: security } : {}),
    ...email,
  });

  if (process.argv.includes('--check') || process.argv.includes('--payload')) {
    if (readFileSync(file, 'utf8') !== html) throw new Error(`Outdated email template: ${relativePath}`);
  } else {
    writeFileSync(file, html);
  }
  payload[`mailer_subjects_${name}`] = subject;
  payload[`mailer_templates_${name}_content`] = html;
}

if (process.argv.includes('--payload')) process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
