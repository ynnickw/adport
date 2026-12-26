'use client';

import { useLayoutEffect, useRef, type ReactNode } from 'react';

/** Tabs or filters in one row. When the row is wider than the screen it scrolls sideways, with the open entry in the middle. */
export function ScrollRow({ as: Tag = 'div', current, className, label, children }: {
  as?: 'div' | 'nav'; current: string; className: string; label: string; children: ReactNode;
}) {
  const row = useRef<HTMLDivElement>(null);
  const shown = useRef(false);
  useLayoutEffect(() => {
    const animate = shown.current;
    shown.current = true;
    const item = row.current?.querySelector('[aria-current="page"], [aria-pressed="true"]');
    if (!row.current || !item || row.current.scrollWidth <= row.current.clientWidth) return;
    const outer = row.current.getBoundingClientRect(), inner = item.getBoundingClientRect();
    row.current.scrollTo({
      left: row.current.scrollLeft + inner.left - outer.left - (outer.width - inner.width) / 2,
      behavior: animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant',
    });
  }, [current]);
  return <Tag ref={row} className={className} aria-label={label} role={Tag === 'div' ? 'group' : undefined}>{children}</Tag>;
}
