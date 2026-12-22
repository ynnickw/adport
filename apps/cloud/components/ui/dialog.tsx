'use client';

import { PiX } from 'react-icons/pi';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Button } from './controls';
import { useToastHost } from './toast';

const subscribe = () => () => {};

export function Dialog({ title, headerAction, children, onClose, className = '', portal = false, closeLabel = `Close ${title}` }: { title: string; headerAction?: React.ReactNode; children: React.ReactNode; onClose: () => void; className?: string; portal?: boolean; closeLabel?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const toastHost = useRef<HTMLDivElement>(null);
  const registerToastHost = useToastHost();
  const titleId = useId();
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
  const ready = !portal || hydrated;
  useEffect(() => {
    if (!ready) return;
    const previous = document.activeElement as HTMLElement | null;
    const dialog = ref.current;
    dialog?.showModal();
    const unregisterToastHost = toastHost.current ? registerToastHost(toastHost.current) : undefined;
    const target = dialog?.querySelector<HTMLElement>('[data-autofocus]');
    if (target && (target.dataset.autofocus !== 'fine-pointer' || !window.matchMedia?.('(pointer: coarse)').matches)) {
      target.focus();
    }
    return () => { unregisterToastHost?.(); dialog?.close(); previous?.focus(); };
  }, [ready, registerToastHost]);
  if (!ready) return null;
  const content = <dialog ref={ref} className={`app-dialog ${className}`} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onMouseDown={event => {
      if (event.target !== event.currentTarget) return;
      const rect = event.currentTarget.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
    }}>
    <div className="dialog-heading"><h2 id={titleId}>{title}</h2>{headerAction}<Button type="button" className="icon-button" aria-label={closeLabel} onClick={onClose}><PiX aria-hidden="true" /></Button></div>
    {children}
    <div ref={toastHost} />
  </dialog>;
  return portal ? createPortal(content, document.body) : content;
}

export function DialogTrigger({ label, title, children, className = 'button secondary' }: { label: string; title: string; children: React.ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  return <><Button type="button" className={className} onClick={event => { event.currentTarget.focus({ preventScroll: true }); setOpen(true); }}>{label}</Button>{open ? <Dialog title={title} onClose={() => setOpen(false)}>{children}</Dialog> : null}</>;
}
