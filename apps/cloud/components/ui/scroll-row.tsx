'use client';

import { useLayoutEffect, useRef, type ReactNode } from 'react';

/** Tabs or filters in one row. When the row is wider than the screen it scrolls sideways, with the open entry in the middle. */
export function ScrollRow({ as: Tag = 'div', current, className, label, children }: {
  as?: 'div' | 'nav'; current: string; className: string; label: string; children: ReactNode;
}) {
  const row = useRef<HTMLDivElement>(null);
  const shown = useRef(false);
  // Fade only edges with more content, including after a resize or a late font load.
  useLayoutEffect(() => {
    const element = row.current;
    if (!element) return;
    const updateEdges = () => {
      element.toggleAttribute('data-more-left', element.scrollLeft > 1);
      element.toggleAttribute('data-more-right', element.scrollWidth - element.clientWidth - element.scrollLeft > 1);
    };
    updateEdges();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateEdges);
    observer?.observe(element);
    for (const child of element.children) observer?.observe(child);
    element.addEventListener('scroll', updateEdges, { passive: true });
    return () => {
      observer?.disconnect();
      element.removeEventListener('scroll', updateEdges);
    };
  }, [children]);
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
