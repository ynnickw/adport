'use client';

import { useEffect, useId, useState, type FormEvent } from 'react';
import { PiEnvelopeSimple } from 'react-icons/pi';
import { ProviderLogo, providerLabel } from '@/components/connections/logos';
import { Button, Checkbox, Disclosure, Input } from '@/components/ui/controls';
import { Notice } from '@/components/ui/feedback';

export interface ProjectAccount { provider: string; accountId: string; name: string; currency: string | null }
/** Returns an error to show next to the action, or nothing after success. */
export type Mutate = (body: Record<string, unknown>) => Promise<string | undefined>;

export const accountKey = (provider: string, id: string) => JSON.stringify([provider, id]);
export function accountBrand(provider: string) {
  return { icon: <span className="provider-logo"><ProviderLogo name={provider} /></span>, description: providerLabel(provider) };
}
export function accountOptions(accounts: ProjectAccount[]) {
  const counts = new Map<string, number>();
  for (const { name } of accounts) counts.set(name, (counts.get(name) ?? 0) + 1);
  return accounts.map(({ provider, name, accountId }) => ({
    value: accountKey(provider, accountId),
    label: counts.get(name) === 1 ? name : `${name} (${accountId})`,
    ...accountBrand(provider),
  }));
}

export function TimeZoneInput({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  const list = useId();
  // Browser and server time zone lists can use different aliases on an email deep link.
  const [zones, setZones] = useState(['UTC']);
  useEffect(() => {
    if (typeof Intl.supportedValuesOf === 'function') setZones(['UTC', ...Intl.supportedValuesOf('timeZone').filter(zone => zone !== 'UTC')]);
  }, []);
  return <><Input id={id} list={list} value={value} required autoComplete="off" spellCheck={false} onChange={event => onChange(event.target.value)} />
    <datalist id={list}>{zones.map(zone => <option key={zone} value={zone} />)}</datalist></>;
}

/** The limit of the alert, report and budget schemas. */
const MAX_RECIPIENTS = 20;

export function Recipients({ members, value, onChange, label = 'Send to', empty = 'Choose at least one recipient' }: { members: string[]; value: string[]; onChange: (value: string[]) => void; label?: string; empty?: string }) {
  const summary = value.length === 0 ? empty : value.length === 1 ? value[0] : `${value.length} recipients`;
  return <Disclosure className="monitoring-recipients" label={<><PiEnvelopeSimple aria-hidden="true" /> {label} <strong>{summary}</strong></>}>
    <fieldset><legend className="sr-only">Project members</legend>
      {members.map(email => <label key={email}><Checkbox checked={value.includes(email)} disabled={value.length >= MAX_RECIPIENTS && !value.includes(email)} onChange={event => onChange(event.target.checked ? [...value, email] : value.filter(item => item !== email))} /><span>{email}</span></label>)}
    </fieldset>
    <p className="field-hint">{members.length > MAX_RECIPIENTS ? `Choose up to ${MAX_RECIPIENTS} recipients. ` : ''}Only current project members can receive emails.</p>
  </Disclosure>;
}

export function useSubmit(mutate: Mutate, onClose: () => void) {
  const [error, setError] = useState<string>(), [saving, setSaving] = useState(false);
  return { error, saving, async submit(event: FormEvent, body: Record<string, unknown>) {
    event.preventDefault();
    setSaving(true); setError(undefined);
    const failure = await mutate(body);
    setSaving(false);
    if (failure) setError(failure); else onClose();
  } };
}

export function FormActions({ error, saving, disabled, label, onClose }: { error?: string; saving: boolean; disabled: boolean; label: string; onClose: () => void }) {
  return <footer>{error ? <Notice tone="error">{error}</Notice> : null}
    <div className="modal-actions"><Button type="button" className="button secondary" onClick={onClose}>Cancel</Button><Button type="submit" className="button" pending={saving} pendingLabel="Saving…" disabled={disabled}>{label}</Button></div></footer>;
}
