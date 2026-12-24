'use client';

import { PiBell, PiBriefcase, PiChartBar, PiCheckCircle, PiClipboardText, PiClockCounterClockwise, PiCreditCard, PiGear, PiImages, PiLightbulb, PiLinkSimple, PiRobot, PiShieldCheck, PiSquaresFour, PiUsers, PiSidebarSimple, PiPlugs, PiChartLineUp, PiCode, PiUser, PiBuildings, PiFolder } from 'react-icons/pi';
import { usePathname, useSearchParams } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import type { IconType } from 'react-icons';
import { BrandMark } from '../connections/logos';
import { DashboardLink, useDashboardPath } from './dashboard-navigation';

type Area = { name: string; icon: IconType; pages: [string, string, IconType][] };
const areas: Area[] = [
  { name: 'Results', icon: PiChartBar, pages: [
    ['', 'Overview', PiSquaresFour], ['/reports', 'Campaign report', PiChartBar],
    ['/findings', 'Findings', PiLightbulb], ['/alerts', 'Alerts & reports', PiBell],
  ] },
  { name: 'Changes', icon: PiCheckCircle, pages: [
    ['/approvals', 'Approvals', PiCheckCircle], ['/audit', 'History', PiClockCounterClockwise], ['/policies', 'Policies', PiShieldCheck],
  ] },
  { name: 'Assistants', icon: PiRobot, pages: [
    ['/agents', 'AI assistants', PiRobot], ['/brief', 'Project brief', PiClipboardText], ['/assets', 'Creative library', PiImages],
  ] },
  { name: 'Accounts', icon: PiPlugs, pages: [
    ['/accounts', 'Ad accounts', PiBriefcase], ['/connections', 'Ad platforms', PiLinkSimple], ['/analytics', 'Analytics & tracking', PiChartLineUp],
  ] },
  { name: 'Settings', icon: PiGear, pages: [
    ['/projects', 'Projects', PiFolder], ['/organization', 'Organization', PiBuildings], ['/team', 'Project team', PiUsers],
    ['/billing', 'Plan & usage', PiCreditCard], ['/developer', 'Developer', PiCode], ['/preferences', 'Account', PiUser],
  ] },
];

function useSection() {
  const path = useDashboardPath(usePathname());
  const params = useSearchParams();
  const active = path === '/dashboard/briefing' ? params?.has('agency') ? '/projects' : '/audit' : path.slice('/dashboard'.length);
  const area = areas.find(a => a.pages.some(([href]) => href === active)) ?? areas[0]!;
  return { area, active };
}

export function ContextNav({ canManage = false }: { canManage?: boolean }) {
  const { active, area } = useSection();
  return <nav className="nav area-pages" aria-label={area.name}>
    {area.pages.map(([href, label, Icon]) => href === '/developer' && !canManage ? null :
      <DashboardLink key={href} href={'/dashboard' + href} aria-current={active === href ? 'page' : undefined}
        ref={node => { if (node && active === href && node.parentElement) {
          const parent = node.parentElement;
          if (node.offsetLeft < parent.scrollLeft || node.offsetLeft + node.offsetWidth > parent.scrollLeft + parent.clientWidth) parent.scrollLeft = node.offsetLeft;
        } }}>
        <Icon aria-hidden="true" />{label}
      </DashboardLink>)}
  </nav>;
}

export function SidebarFrame({ workspace, profile, children, usage, budget, pending, canManage, admin }: {
  workspace: ReactNode; profile: ReactNode; children: ReactNode; usage: ReactNode; budget: ReactNode; pending: number; canManage: boolean; admin: boolean;
}) {
  const { area } = useSection();
  const [collapsed, setCollapsed] = useState(false);
  return <>
    <nav className="area-rail" aria-label="Dashboard">
      <DashboardLink className="rail-brand" href="/dashboard" aria-label="Adport overview"><BrandMark /></DashboardLink>
      {areas.map(({ name, pages, icon: Icon }) => <DashboardLink key={name} className="rail-link" onClick={() => setCollapsed(false)}
        href={'/dashboard' + (name === 'Settings' && !admin ? '/preferences' : pages[0]![0])} aria-current={name === area.name ? 'true' : undefined}>
        <Icon aria-hidden="true" />{name}
        {name === 'Changes' && pending > 0 && <span className="nav-badge">{pending}<span className="sr-only"> waiting</span></span>}
      </DashboardLink>)}
      {profile}
      <button type="button" className="rail-toggle" aria-controls="area-panel" aria-expanded={!collapsed}
        aria-label={collapsed ? 'Show sidebar' : 'Hide sidebar'} onClick={() => setCollapsed(!collapsed)}><PiSidebarSimple aria-hidden="true" /></button>
    </nav>
    <aside id="area-panel" className="area-panel" data-collapsed={collapsed}>
      <div className="workspace">{workspace}</div>
      <ContextNav canManage={canManage} />
      {area.name === 'Results' && budget}
      {area.name === 'Changes' && <div id="review-dock" />}
      {area.name === 'Settings' && <div className="area-tools">{usage}{children}</div>}
    </aside>
  </>;
}
