'use client';

import { PiBell, PiBriefcase, PiChartBar, PiCheckCircle, PiClipboardText, PiClockCounterClockwise, PiCreditCard, PiGear, PiImages, PiLifebuoy, PiLightbulb, PiLinkSimple, PiRobot, PiShieldCheck, PiSquaresFour, PiUsers } from 'react-icons/pi';
import { Button } from '@/components/ui/controls';

import { DashboardLink, useDashboardPath } from '@/components/dashboard/dashboard-navigation';
import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';

type NavItem = { label: string; href: string; icon: React.ReactNode; exact?: boolean; badge?: number; paths?: string[] };

const icon = {
  overview: <PiSquaresFour aria-hidden="true" />,
  connections: <PiLinkSimple aria-hidden="true" />,
  accounts: <PiBriefcase aria-hidden="true" />,
  reports: <PiChartBar aria-hidden="true" />,
  findings: <PiLightbulb aria-hidden="true" />,
  approvals: <PiCheckCircle aria-hidden="true" />,
  brief: <PiClipboardText aria-hidden="true" />,
  alerts: <PiBell aria-hidden="true" />,
  audit: <PiClockCounterClockwise aria-hidden="true" />,
  policies: <PiShieldCheck aria-hidden="true" />,
  team: <PiUsers aria-hidden="true" />,
  agents: <PiRobot aria-hidden="true" />,
  billing: <PiCreditCard aria-hidden="true" />,
  library: <PiImages aria-hidden="true" />,
  settings: <PiGear aria-hidden="true" />,
  support: <PiLifebuoy aria-hidden="true" />,
};

const PRIMARY_ITEMS: NavItem[] = [
  { label: 'Overview', href: '/dashboard', icon: icon.overview, exact: true },
  { label: 'AI assistants', href: '/dashboard/agents', icon: icon.agents },
  { label: 'Accounts', href: '/dashboard/accounts', icon: icon.accounts, paths: ['/dashboard/accounts', '/dashboard/connections', '/dashboard/analytics'] },
  { label: 'Project brief', href: '/dashboard/brief', icon: icon.brief },
  { label: 'Alerts & reports', href: '/dashboard/alerts', icon: icon.alerts },
  { label: 'Creative library', href: '/dashboard/assets', icon: icon.library },
  { label: 'Approvals', href: '/dashboard/approvals', icon: icon.approvals, paths: ['/dashboard/approvals', '/dashboard/audit'] },
];

const SETTINGS_ITEMS: NavItem[] = [
  { label: 'Projects', href: '/dashboard/projects', icon: icon.accounts },
  { label: 'Organization', href: '/dashboard/organization', icon: icon.team },
  { label: 'Project team', href: '/dashboard/team', icon: icon.team },
  { label: 'Policies', href: '/dashboard/policies', icon: icon.policies },
  { label: 'Plan & usage', href: '/dashboard/billing', icon: icon.billing },
  { label: 'Developer', href: '/dashboard/developer', icon: icon.agents },
  { label: 'Account', href: '/dashboard/preferences', icon: icon.team },
];

const isActive = (item: NavItem, pathname: string) => item.exact ? pathname === item.href : (item.paths ?? [item.href]).some(path => pathname === path || pathname.startsWith(`${path}/`));

function NavLinks({ items }: { items: NavItem[] }) {
  const pathname = useDashboardPath(usePathname());
  return items.map((item) => {
    const active = isActive(item, pathname);
    return (
      <DashboardLink key={item.href} href={item.href} aria-current={active ? 'page' : undefined}>
        {item.icon}{item.label}
        {item.badge ? <span className="nav-badge"><span aria-hidden="true">{item.badge}</span><span className="sr-only">, {item.badge} waiting</span></span> : null}
      </DashboardLink>
    );
  });
}

export function Nav({ pendingApprovals = 0 }: { pendingApprovals?: number }) {
  const items = PRIMARY_ITEMS.map((item) => item.href === '/dashboard/approvals' ? { ...item, badge: pendingApprovals } : item);
  return <nav className="nav" aria-label="Cloud navigation"><NavLinks items={items} /></nav>;
}

export function UtilityNav({ canManageOrganization }: { canManageOrganization: boolean }) {
  return (
    <nav className="nav utility-nav" aria-label="Workspace and help">
      <NavLinks items={[{ label: 'Settings', href: canManageOrganization ? '/dashboard/organization' : '/dashboard/preferences',
        icon: icon.settings, paths: SETTINGS_ITEMS.map(item => item.href) }]} />
    </nav>
  );
}

export function ContextNav({ canManage = false }: { canManage?: boolean }) {
  const pathname = useDashboardPath(usePathname());
  const navigation = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = navigation.current;
    const active = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !active) return;
    const reveal = () => {
      const parent = nav.getBoundingClientRect();
      const item = active.getBoundingClientRect();
      if (item.left < parent.left) nav.scrollLeft += item.left - parent.left;
      else if (item.right > parent.right) nav.scrollLeft += item.right - parent.right;
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(nav);
    reveal();
    return () => observer.disconnect();
  }, [pathname]);
  const tabs = SETTINGS_ITEMS.some(item => isActive(item, pathname))
    ? SETTINGS_ITEMS.filter(item => canManage || item.href !== '/dashboard/developer')
    : ['/dashboard/accounts', '/dashboard/connections', '/dashboard/analytics'].includes(pathname)
      ? [{ label: 'Ad accounts', href: '/dashboard/accounts' }, { label: 'Ad platforms', href: '/dashboard/connections' }, { label: 'Analytics & tracking', href: '/dashboard/analytics' }]
      : ['/dashboard/approvals', '/dashboard/audit'].includes(pathname)
        ? [{ label: 'Pending changes', href: '/dashboard/approvals' }, { label: 'History', href: '/dashboard/audit' }]
        : ['/dashboard/reports', '/dashboard/findings', '/dashboard/briefing'].includes(pathname)
          ? [{ label: 'Overview', href: '/dashboard' }, { label: 'Campaign report', href: '/dashboard/reports' }, { label: 'Weekly briefing', href: '/dashboard/briefing' }, { label: 'Findings', href: '/dashboard/findings' }] : [];
  if (!tabs.length) return null;
  return <header className="workspace-bar">
    <nav ref={navigation} className="section-tabs" aria-label="Section navigation">{tabs.map(item => <DashboardLink href={item.href} key={item.href} aria-current={pathname === item.href ? 'page' : undefined}>{item.label}</DashboardLink>)}</nav>
  </header>;
}

// On narrow screens the navigation collapses behind a menu button so each page starts with its content.
export function SidebarFrame({ brand, workspace, children }: { brand: React.ReactNode; workspace: React.ReactNode; children: React.ReactNode }) {
  const sidebar = useRef<HTMLElement>(null);
  const pathname = useDashboardPath(usePathname());
  const [open, setOpen] = useState(false);
  const current = [...PRIMARY_ITEMS, ...SETTINGS_ITEMS].find((item) => isActive(item, pathname))?.label ?? 'Menu';

  useEffect(() => { setOpen(false); }, [pathname]);
  useEffect(() => {
    const element = sidebar.current;
    const shell = element?.closest<HTMLElement>('.app-shell');
    if (!element || !shell || open) return;
    const measure = () => shell.style.setProperty('--mobile-nav-offset', element.getBoundingClientRect().height + 'px');
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <aside ref={sidebar} className="sidebar" data-open={open}>
      <div className="sidebar-head">
        {brand}
        <div className="workspace">{typeof workspace === 'string' ? <span className="workspace-name">{workspace}</span> : workspace}</div>
        <Button className="menu-toggle" type="button" aria-expanded={open} aria-controls="sidebar-menu" onClick={() => setOpen((value) => !value)}>
          <span className="menu-current">{current}</span>
          <span className="menu-icon" aria-hidden="true" />
          <span className="sr-only">{open ? 'Close navigation' : 'Open navigation'}</span>
        </Button>
      </div>
      <div className="sidebar-menu" id="sidebar-menu">{children}</div>
    </aside>
  );
}
