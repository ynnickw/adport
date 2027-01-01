'use client';

import { PiCheckBold, PiInfoBold } from 'react-icons/pi';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { toast, Toaster } from 'sonner';

type ToastTone = 'success' | 'info';
const ToastContext = createContext<(message: string, tone?: ToastTone) => void>(() => {});
const ToastHostContext = createContext<(element: HTMLElement) => () => void>(() => () => {});
export const useToast = () => useContext(ToastContext);
export const useToastHost = () => useContext(ToastHostContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  // Moving the same portal keeps Sonner mounted across native modal transitions.
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  // The first client render must match the server, which has no notification portal.
  useLayoutEffect(() => {
    setContainer(document.createElement('div'));
  }, []);
  const [hosts, setHosts] = useState<HTMLElement[]>([]);
  const show = useCallback((message: string, tone: ToastTone = 'success') => {
    toast[tone](message, { id: message });
  }, []);
  const registerHost = useCallback((element: HTMLElement) => {
    setHosts(current => [...current, element]);
    return () => setHosts(current => current.filter(host => host !== element));
  }, []);
  const activeHost = hosts.at(-1);
  useLayoutEffect(() => {
    if (!container) return;
    (activeHost ?? document.body).appendChild(container);
    return () => container.remove();
  }, [activeHost, container]);

  const bottom = 'var(--toast-bottom, calc(4.2rem + env(safe-area-inset-bottom)))';
  return <ToastContext.Provider value={show}><ToastHostContext.Provider value={registerHost}>
    {container && createPortal(<Toaster customAriaLabel="Notifications" duration={6500} closeButton
      offset={{ bottom, right: 'max(1rem, env(safe-area-inset-right))' }} mobileOffset={{ bottom }}
      icons={{ success: <PiCheckBold aria-hidden />, info: <PiInfoBold aria-hidden /> }}
      toastOptions={{ closeButtonAriaLabel: 'Dismiss notification', className: 'toast-item' }} />, container)}
    {children}
  </ToastHostContext.Provider></ToastContext.Provider>;
}

function ToastMessage({ message, tone }: { message?: string; tone: ToastTone }) {
  const show = useToast();
  const last = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (message && message !== last.current) show(message, tone);
    last.current = message;
  }, [message, show, tone]);
  return null;
}

export function SuccessToast({ message }: { message?: string }) {
  return <ToastMessage message={message} tone="success" />;
}

export function InfoToast({ message }: { message?: string }) {
  return <ToastMessage message={message} tone="info" />;
}
