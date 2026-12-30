'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { PiCheckBold, PiCopy } from 'react-icons/pi';
import { Button } from './controls';
import { useToast } from './toast';

export function CopyButton({ value, label, caption = label, className = '', inline = false, primary = false, trailingIcon = false, onCopyFailure, onCopySuccess }: {
  value: string | (() => string); label: string; caption?: ReactNode; className?: string; inline?: boolean; primary?: boolean;
  trailingIcon?: boolean; onCopyFailure?: () => void; onCopySuccess?: () => void;
}) {
  const [result, setResult] = useState<{ copied: boolean }>();
  const failed = result?.copied === false;
  const toast = useToast();
  useEffect(() => {
    if (!result?.copied) return;
    const timer = window.setTimeout(() => setResult(undefined), 1500);
    return () => window.clearTimeout(timer);
  }, [result]);

  async function copy() {
    try {
      const text = typeof value === 'function' ? value() : value;
      await navigator.clipboard.writeText(text);
    } catch {
      setResult({ copied: false });
      if (!inline) toast('Could not copy. Select the text and copy it manually.', 'info');
      onCopyFailure?.();
      return;
    }
    setResult({ copied: true });
    onCopySuccess?.();
  }
  return <Button type="button" className={`button ${primary ? '' : 'secondary small'} ${className}`} onClick={() => void copy()} aria-label={label} title={failed ? 'Select the text and copy it manually' : undefined}>
    {trailingIcon ? <span>{caption}{result?.copied ? <PiCheckBold aria-hidden /> : <PiCopy aria-hidden />}</span> :
      <span className="button-face" aria-hidden>
        <span style={{ visibility: result?.copied ? 'hidden' : undefined }}>{caption}</span>
        {result?.copied && <span><PiCheckBold /></span>}
      </span>}
    <span className="sr-only" aria-live="polite">{failed ? 'Copy failed. Select the text to copy.' : result?.copied ? 'Copied!' : ''}</span>
  </Button>;
}
