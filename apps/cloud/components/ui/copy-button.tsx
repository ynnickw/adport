'use client';

import { useState, type ReactNode } from 'react';
import { Button } from './controls';
import { useToast } from './toast';

export function CopyButton({ value, label, caption = label, copiedMessage = 'Copied to clipboard.', className = '', inline = false, primary = false, onCopyFailure }: {
  value: string; label: string; caption?: ReactNode; copiedMessage?: string; className?: string; inline?: boolean; primary?: boolean; onCopyFailure?: () => void;
}) {
  const [result, setResult] = useState<'failed' | 'copied'>();
  const failed = result === 'failed';
  const toast = useToast();
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setResult('copied');
      if (!inline) toast(copiedMessage);
    } catch {
      setResult('failed');
      if (!inline) toast('Could not copy. Select the text and copy it manually.', 'info');
      onCopyFailure?.();
    }
  }
  return <Button type="button" className={`button ${primary ? '' : 'secondary small'} ${className}`} onClick={() => void copy()} aria-label={label} title={failed ? 'Select the text and copy it manually' : undefined}>
    <span aria-live="polite">{inline && result === 'copied' ? 'Copied!' : caption}</span><span className="sr-only" aria-live="polite">{failed ? 'Copy failed. Select the text to copy.' : ''}</span>
  </Button>;
}
