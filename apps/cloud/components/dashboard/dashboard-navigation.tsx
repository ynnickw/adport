'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { createContext, useContext, useEffect, useLayoutEffect, useOptimistic, useRef, useTransition, type ComponentProps, type ReactNode, type RefObject } from 'react';
import { DASHBOARD_ROUTES } from '@/lib/dashboard/pages';
import { RouteLoading } from '../ui/route-loading';

const NavigationContext = createContext<{ path: string; search: string; destination: string | null; navigate(href: string): boolean; scroller: RefObject<HTMLDivElement | null>; returnPosition(): number | undefined } | null>(null);
const currentAddress = () => window.location.pathname + window.location.search;

export function DashboardNavigation({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const [destination, setDestination] = useOptimistic<string | null>(null);
  const [, startTransition] = useTransition();
  // A chosen page starts at the top before the browser stores the position of the last one, so that position is kept here.
  const scroller = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, number>());
  const returning = useRef(false);
  useEffect(() => {
    const onReturn = () => { returning.current = true; };
    window.addEventListener('popstate', onReturn);
    return () => window.removeEventListener('popstate', onReturn);
  }, []);
  // The browser keeps the positions of all other steps.
  useLayoutEffect(() => { if (!destination) window.history.scrollRestoration = 'auto'; }, [destination, pathname, search]);
  function returnPosition() {
    const position = returning.current ? positions.current.get(currentAddress()) : undefined;
    returning.current = false;
    return position;
  }
  function navigate(href: string) {
    const target = href.split('#', 1)[0]!;
    const path = target.split('?', 1)[0]!;
    if (!Object.hasOwn(DASHBOARD_ROUTES, path) || target === currentAddress()) return false;
    returning.current = false;
    window.history.scrollRestoration = 'manual';
    positions.current.set(currentAddress(), window.scrollY || scroller.current?.scrollTop || 0);
    startTransition(() => { setDestination(target); router.push(href); });
    return true;
  }
  return <NavigationContext.Provider value={{ path: destination?.split('?', 1)[0] ?? pathname, search, destination, navigate, scroller, returnPosition }}>{children}</NavigationContext.Provider>;
}

export function useDashboardPath(fallback: string) {
  return useContext(NavigationContext)?.path ?? fallback;
}

export function DashboardLink({ href, onNavigate, ...props }: Omit<ComponentProps<typeof Link>, 'href'> & { href: string }) {
  const navigation = useContext(NavigationContext);
  return <Link {...props} href={href} onNavigate={event => {
    let prevented = false;
    onNavigate?.({ preventDefault: () => { prevented = true; event.preventDefault(); } });
    if (!prevented && navigation?.navigate(href)) event.preventDefault();
  }} />;
}

export function DashboardContent({ children }: { children: ReactNode }) {
  const navigation = useContext(NavigationContext);
  const previousPath = useRef(navigation?.path);
  useLayoutEffect(() => {
    if (!navigation) return;
    const moved = previousPath.current !== navigation.path;
    previousPath.current = navigation.path;
    const top = navigation.destination ? 0 : navigation.returnPosition();
    if (!navigation.destination && window.location.hash) return;
    // The page scrolls inside its column on large screens and with the document on phones.
    if (navigation.scroller.current && (moved || top !== undefined)) navigation.scroller.current.scrollTop = top ?? 0;
    if (top !== undefined && window.scrollY !== top) window.scrollTo({ top, behavior: 'instant' });
  }, [navigation?.path, navigation?.search, navigation?.destination]);
  const destination = navigation?.destination ? DASHBOARD_ROUTES[navigation.path] : undefined;
  return <div className="dashboard-scroll" id="content" tabIndex={-1} ref={navigation?.scroller}>
    {destination ? <RouteLoading title={destination[0]} label={`Loading ${destination[0]}`} layout={destination[1]} /> : null}
    <div hidden={Boolean(destination)}>{children}</div>
  </div>;
}
