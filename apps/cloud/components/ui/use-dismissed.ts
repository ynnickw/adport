import { useLayoutEffect, useState } from 'react';

/** Remembers a dismissal in this browser. Reports dismissed until storage is read, so dismissed content never flashes. */
export function useDismissed(key: string): [dismissed: boolean, dismiss: () => void] {
  const [dismissed, setDismissed] = useState(true);
  useLayoutEffect(() => {
    try { setDismissed(localStorage.getItem(key) === '1'); }
    catch { setDismissed(false); }
  }, [key]);
  return [dismissed, () => {
    try { localStorage.setItem(key, '1'); } catch { /* Dismiss for this session if storage is unavailable. */ }
    setDismissed(true);
  }];
}
