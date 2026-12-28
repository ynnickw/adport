'use client';

import { useState, type FormEvent } from 'react';
import { PiBuildings, PiCaretRight, PiCheck, PiCopy, PiShieldCheck } from 'react-icons/pi';
import { SiOkta } from 'react-icons/si';
import { MicrosoftIcon } from '@/components/auth/microsoft-icon';
import { GoogleIcon } from '@/components/auth/google-icon';
import { Button, Input } from '@/components/ui/controls';
import { CopyButton } from '@/components/ui/copy-button';
import { Dialog } from '@/components/ui/dialog';

const providers = [
  { name: 'Microsoft Entra ID', icon: <MicrosoftIcon />,
    guide: 'In Enterprise applications, create a non-gallery app for Adport. Choose Single sign-on, then SAML.', entity: 'Identifier (Entity ID)', acs: 'Reply URL (ACS)' },
  { name: 'Okta', icon: <SiOkta color="#00297a" aria-hidden />,
    guide: 'In Applications, create an app integration for Adport and choose SAML 2.0.', entity: 'Audience URI (SP Entity ID)', acs: 'Single sign-on URL' },
  { name: 'Google Workspace', icon: <GoogleIcon />,
    guide: 'In the Admin console, open Apps → Web and mobile apps. Add a custom SAML app for Adport and download the IdP metadata.', entity: 'Entity ID', acs: 'ACS URL' },
  { name: 'Other SAML provider', icon: <PiBuildings aria-hidden />,
    guide: 'Create a SAML 2.0 application for Adport in your identity provider.', entity: 'Entity ID', acs: 'Assertion consumer service URL' },
];

function CopyValue({ label, value }: { label: string; value: string }) {
  return <div className="saml-value">
    <span>{label}</span>
    <div><code>{value}</code><CopyButton value={value} label={'Copy ' + label} caption={<PiCopy aria-hidden />} /></div>
  </div>;
}

export function SamlSetup({ domains, serviceUrl, organization }: { domains: string[]; serviceUrl: string; organization: string }) {
  const [open, setOpen] = useState(false);
  const [provider, select] = useState<typeof providers[number]>();
  const [domain, setDomain] = useState('');
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState('');
  const [delayed, setDelayed] = useState(false);
  const [error, setError] = useState('');
  function close() { setOpen(false); select(undefined); setError(''); }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!provider || pending) return;
    const host = domain.trim().toLowerCase();
    if (host.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) {
      setError('Enter your company domain, such as example.com.'); return;
    }
    if (domains.includes(host)) { setError('This domain is already connected.'); return; }
    setPending(true); setError('');
    try {
      const result = await fetch('/api/support', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'support', subject: 'SAML setup request', pagePath: '/dashboard/organization',
          message: ['Please verify this domain and arrange SAML setup.', organization, provider.name, host].join('\n') }),
      });
      if (result.status !== 201) throw new Error();
      setDelayed((await result.json() as { notificationDelayed: boolean }).notificationDelayed);
      setSent(host);
    } catch { setError('Couldn’t send your request. Please try again in a few minutes.'); }
    finally { setPending(false); }
  }
  return <section className="settings-section saml-settings" aria-labelledby="saml-heading">
    <div className="saml-summary">
      <span className="saml-shield"><PiShieldCheck aria-hidden /></span>
      <div><div className="saml-title"><h2 id="saml-heading">Single sign-on</h2><span className="status neutral">SAML 2.0</span></div>
        <p className="settings-note">{domains.length ? 'Team members can sign in with their work email.' : 'Let your team sign in through your company’s identity provider.'}</p>
      </div>
      <Button className="button secondary" onClick={() => { setSent(''); setDomain(''); setOpen(true); }} disabled={pending}>{domains.length ? 'Add domain' : 'Set up SAML'}</Button>
    </div>
    {domains.map(host => <div className="saml-domain" key={host}><strong>{host}</strong><span><PiCheck aria-hidden /> Connected</span></div>)}
    {sent && <p className="settings-note" role="status">Setup requested for {sent}. We’ll follow up by email.</p>}
    {open && <Dialog title={sent ? 'Request sent' : provider ? provider.name : 'Set up single sign-on'} onClose={close} className="saml-dialog" portal>
      {sent ? <div className="saml-steps"><p>We’ll email you to verify <strong>{sent}</strong> and collect your provider’s metadata. Sign-in stays unchanged until setup is complete.</p>
        {delayed && <p>Your request is saved, but the email about it is delayed. If you do not hear from us, write to <a href="mailto:yannick@adport.dev?subject=SAML%20setup">yannick@adport.dev</a>.</p>}
        <Button className="button" onClick={close}>Done</Button></div>
        : !provider ? <div className="saml-steps"><p>Choose your identity provider.</p>
          <div className="saml-picker">{providers.map(item => <Button key={item.name} onClick={() => select(item)}><span>{item.icon}</span>{item.name}<PiCaretRight aria-hidden /></Button>)}</div>
        </div> : <form className="saml-steps" onSubmit={submit}>
          <p>{provider.guide}</p>
          <CopyValue label={provider.entity} value={serviceUrl + '/metadata'} />
          <CopyValue label={provider.acs} value={serviceUrl + '/acs'} />
          <label className="field">Company domain<Input required maxLength={253} placeholder="example.com" autoCapitalize="none" autoComplete="off" value={domain} onChange={e => setDomain(e.target.value)} /></label>
          <p>Adport will email you to verify your domain and finish setup.</p>
          {error && <div className="error-callout" role="alert">{error}</div>}
          <div className="saml-actions"><Button type="button" disabled={pending} className="button secondary" onClick={() => { select(undefined); setError(''); }}>Back</Button>
            <Button type="submit" className="button" pending={pending} pendingLabel="Sending…">Request setup</Button></div>
        </form>}
    </Dialog>}
  </section>;
}
