'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';

// Stripe sessions can be reused by different admins. Keep the pointer in the
// initiating tab. The server checks the user, project and expiry on every load.
const key = 'adport:billing-selection';
export function markSelectionReturn(projectId: string, id: string) {
  try { sessionStorage.setItem(key, JSON.stringify({ projectId, id, at: Date.now() })); }
  catch { /* The encrypted draft is still available from Accounts. */ }
}

interface ReturnState { projectId: string; pending: boolean; checkout?: string }

export function resumeSelection({ projectId, pending, checkout }: ReturnState, navigate: (path: string) => void) {
  try {
    const pointer = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (!pointer || pointer.projectId !== projectId || typeof pointer.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(pointer.id)) return '';
    if (Date.now() - pointer.at > 30 * 60_000) { sessionStorage.removeItem(key); return ''; }
    const destination = '/account-selection?selection_id=' + pointer.id;
    if (pending || !['complete', 'canceled', 'review'].includes(checkout ?? '')) return destination;
    sessionStorage.removeItem(key);
    navigate(destination);
  } catch { /* Storage can be disabled. */ }
  return '';
}

export function SelectionReturn({ projectId, pending, checkout }: ReturnState) {
  const [href, setHref] = useState('');
  useEffect(() => {
    setHref(resumeSelection({ projectId, pending, checkout }, path => window.location.replace(path)));
  }, [projectId, pending, checkout]);
  return href ? <Link className="button secondary" href={href} onClick={() => sessionStorage.removeItem(key)}>Return to selected accounts</Link> : null;
}
