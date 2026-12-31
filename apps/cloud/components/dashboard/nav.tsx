'use client';

import { PiPuzzlePiece, PiBell, PiBriefcase, PiChartBar, PiCheckCircle, PiClipboardText, PiClockCounterClockwise, PiCreditCard, PiGear, PiImages, PiLightbulb, PiLinkSimple, PiRobot, PiShieldCheck, PiSquaresFour, PiUsers, PiSidebarSimple, PiPlugs, PiChartLineUp, PiCode, PiUser, PiBuildings, PiFolder } from 'react-icons/pi';
import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { IconType } from 'react-icons';
import { BrandMark } from '../connections/logos';
import { DASHBOARD_PAGES, type DashboardPagePath } from '@/lib/dashboard/pages';
import { ScrollRow } from '../ui/scroll-row';
import { DashboardLink, useDashboardPath } from './dashboard-navigation';

type Area = { name: string; icon: IconType; pages: [DashboardPagePath, IconType][] };
const areas: Area[] = [
  { name: 'Results', icon: PiChartBar, pages: [
    ['', PiSquaresFour], ['/reports', PiChartBar],
    ['/findings', PiLightbulb], ['/alerts', PiBell],
  ] },
  { name: 'Changes', icon: PiCheckCircle, pages: [
    ['/approvals', PiCheckCircle], ['/audit', PiClockCounterClockwise], ['/policies', PiShieldCheck],
  ] },
  { name: 'Assistants', icon: PiRobot, pages: [
    ['/agents', PiRobot], ['/brief', PiClipboardText], ['/assets', PiImages],
  ] },
  { name: 'Accounts', icon: PiPlugs, pages: [
    ['/accounts', PiBriefcase], ['/connections', PiLinkSimple], ['/analytics', PiChartLineUp],
  ] },
  { name: 'Settings', icon: PiGear, pages: [
    ['/projects', PiFolder], ['/organization', PiBuildings], ['/team', PiUsers],
    ['/billing', PiCreditCard], ['/integrations', PiPuzzlePiece], ['/developer', PiCode], ['/preferences', PiUser],
  ] },
];

// Shorten the busiest tab rows without changing the full page titles.
const phoneLabels: Partial<Record<DashboardPagePath, string>> = {
  '/reports': 'Campaigns', '/alerts': 'Alerts', '/assets': 'Creatives',
  '/analytics': 'Analytics', '/team': 'Team', '/billing': 'Billing',
};

function useSection() {
  const path = useDashboardPath(usePathname());
  const params = useSearchParams();
  const active = path === '/dashboard/briefing' ? params?.has('agency') ? '/projects' : '/audit' : path.slice('/dashboard'.length);
  const area = areas.find(a => a.pages.some(([href]) => href === active)) ?? areas[0]!;
  return { area, active };
}

export function ContextNav({ canManage = false, area: shown, onSelect }: { canManage?: boolean; area?: Area; onSelect?: () => void }) {
  const { active, area: current } = useSection();
  const area = shown ?? current;
  return <ScrollRow as="nav" className="nav area-pages" label={area.name} current={active}>
    {area.pages.map(([href, Icon]) => (href === '/developer' || href === '/integrations') && !canManage ? null :
      <DashboardLink key={href} href={'/dashboard' + href} aria-current={active === href ? 'page' : undefined} onClick={onSelect}>
        <Icon aria-hidden="true" />{phoneLabels[href] ? <>
          <span className="tab-full">{DASHBOARD_PAGES[href]}</span><span className="tab-short">{phoneLabels[href]}</span>
        </> : DASHBOARD_PAGES[href]}
      </DashboardLink>)}
  </ScrollRow>;
}

/** An area in the rail. While the sidebar is hidden, its pages open beside it on hover and keyboard focus. */
function RailItem({ area, collapsed, canManage, children }: { area: Area; collapsed: boolean; canManage: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const timer = useRef<number>(undefined);
  const show = (next: boolean, delay = 0) => {
    window.clearTimeout(timer.current);
    if (delay) timer.current = window.setTimeout(() => setOpen(next), delay);
    else setOpen(next);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => { if (!collapsed) show(false); }, [collapsed]);
  // The delays let the pointer cross the rail, or cut a corner to the pages, without opening the area next to it.
  return <div className="rail-item"
    onPointerEnter={event => { if (collapsed && event.pointerType === 'mouse') show(true, 80); }}
    onPointerLeave={event => { if (event.pointerType === 'mouse') show(false, 160); }}
    onFocus={() => { if (collapsed) show(true); }}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) show(false); }}
    onKeyDown={event => {
      if (event.key !== 'Escape' || !open) return;
      event.currentTarget.querySelector('a')?.focus();
      show(false);
    }}>
    {children}
    {collapsed && open && <div className="rail-pages"><ContextNav area={area} canManage={canManage} onSelect={() => {
      show(false);
      // The chosen link goes away, so keyboard use continues in the page it opened.
      document.getElementById('content')?.focus({ preventScroll: true });
    }} /></div>}
  </div>;
}

export function SidebarFrame({ workspace, avatar, userName, children, usage, budget, support, pending, canManage, admin }: {
  workspace: ReactNode; avatar: ReactNode; userName: string; children: ReactNode; usage: ReactNode; budget: ReactNode;
  support: ReactNode;
  pending: number; canManage: boolean; admin: boolean;
}) {
  const { area } = useSection();
  const [collapsed, setCollapsed] = useState(false);
  return <>
    <nav className="area-rail" aria-label="Dashboard">
      <DashboardLink className="rail-brand" href="/dashboard" aria-label="Adport overview"><BrandMark /></DashboardLink>
      {areas.map(item => {
        const { name, pages, icon: Icon } = item;
        return <RailItem key={name} area={item} collapsed={collapsed} canManage={canManage}>
          <DashboardLink className="rail-link" onClick={() => setCollapsed(false)}
            href={'/dashboard' + (name === 'Settings' && !admin ? '/preferences' : pages[0]![0])} aria-current={name === area.name ? 'true' : undefined}>
            <Icon aria-hidden="true" />{name}
            {name === 'Changes' && pending > 0 && <span className="nav-badge">{pending}<span className="sr-only"> waiting</span></span>}
          </DashboardLink>
        </RailItem>;
      })}
      <DashboardLink className="rail-profile" href="/dashboard/preferences" aria-label="Account settings" title={userName}>{avatar}</DashboardLink>
      <button type="button" className="rail-toggle" aria-controls="area-panel" aria-expanded={!collapsed}
        aria-label={collapsed ? 'Show sidebar' : 'Hide sidebar'} onClick={() => setCollapsed(!collapsed)}><PiSidebarSimple aria-hidden="true" /></button>
    </nav>
    <aside id="area-panel" className="area-panel" data-collapsed={collapsed}>
      <div className="workspace">{workspace}
        {/* On phones the rail is a bar at the bottom with the areas only. */}
        <div className="phone-shortcuts">
          {support}
          <DashboardLink className="phone-profile" href="/dashboard/preferences" aria-label="Your account">{avatar}</DashboardLink>
        </div>
      </div>
      <ContextNav canManage={canManage} />
      {area.name === 'Results' && budget}
      {area.name === 'Changes' && <div id="review-dock" />}
      {area.name === 'Settings' && <div className="area-tools">{usage}{children}</div>}
    </aside>
  </>;
}
