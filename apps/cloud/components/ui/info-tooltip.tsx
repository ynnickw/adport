'use client';

import { PiInfo } from 'react-icons/pi';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAnchoredLayer } from './anchored-layer';
import { Button } from './controls';

const hoverDelay = 400;
const gracePeriod = 300;
type TooltipGroup = { active?: { id: string; dismiss: () => void }; warmUntil: number };
// Scope the warm period to related controls, not unrelated pages or dialogs.
const groups = new WeakMap<Element, TooltipGroup>();

function groupFor(trigger: HTMLElement): TooltipGroup {
  const scope = trigger.closest('[data-tooltip-group], .metrics, .app-dialog, .page, .app-shell') ?? trigger.parentElement ?? trigger;
  const existing = groups.get(scope);
  if (existing) return existing;
  const group: TooltipGroup = { warmUntil: 0 };
  groups.set(scope, group);
  return group;
}

export function InfoTooltip({ children, label = 'More information' }: { children: React.ReactNode; label?: string }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const showTimer = useRef<number>(undefined);
  const dismissTimer = useRef<number>(undefined);
  const groupRef = useRef<TooltipGroup>(undefined);
  const [open, setOpen] = useState(false);
  const [instant, setInstant] = useState(false);
  const position = useAnchoredLayer(open, trigger, panel, { minWidth: 320, maxWidth: 320, heightLimit: 440 });

  const release = useCallback(() => {
    window.clearTimeout(showTimer.current);
    window.clearTimeout(dismissTimer.current);
    const group = groupRef.current;
    if (group?.active?.id === id) {
      group.active = undefined;
      group.warmUntil = Date.now() + gracePeriod;
    }
    groupRef.current = undefined;
  }, [id]);
  const hide = useCallback(() => { release(); setOpen(false); }, [release]);

  function show(immediate: boolean) {
    window.clearTimeout(showTimer.current);
    window.clearTimeout(dismissTimer.current);
    if (!trigger.current) return;
    const group = groupFor(trigger.current);
    if (group.active?.id === id) return;
    const warm = Boolean(group.active) || Date.now() < group.warmUntil;
    function reveal() {
      group.active?.dismiss();
      group.active = { id, dismiss: hide };
      groupRef.current = group;
      setInstant(immediate || warm);
      setOpen(true);
    }
    if (immediate || warm) reveal();
    else showTimer.current = window.setTimeout(reveal, hoverDelay);
  }

  function leave() {
    window.clearTimeout(showTimer.current);
    window.clearTimeout(dismissTimer.current);
    dismissTimer.current = window.setTimeout(() => {
      if (document.activeElement !== trigger.current) hide();
    }, 150);
  }

  useEffect(() => release, [release]);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Keep the containing native dialog open when dismissing its tooltip.
      if (trigger.current?.closest('dialog[open]')) event.preventDefault();
      hide();
    };
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!trigger.current?.contains(target) && !panel.current?.contains(target)) hide();
    };
    window.addEventListener('keydown', dismiss);
    window.addEventListener('pointerdown', outside);
    return () => {
      window.removeEventListener('keydown', dismiss);
      window.removeEventListener('pointerdown', outside);
    };
  }, [open, hide]);
  return <>
    <Button ref={trigger} type="button" className="info-trigger" aria-label={label} aria-describedby={open ? id : undefined}
      onPointerEnter={event => { if (event.pointerType === 'mouse') show(false); }}
      onPointerLeave={event => { if (event.pointerType === 'mouse') leave(); }}
      onFocus={() => show(true)} onBlur={hide} onClick={() => show(true)}>
      <PiInfo aria-hidden="true" />
    </Button>
    {open ? createPortal(<div ref={panel} className="info-tooltip" data-instant={instant ? '' : undefined} role="tooltip" id={id} style={position}
      onPointerEnter={() => window.clearTimeout(dismissTimer.current)} onPointerLeave={leave}>{children}</div>,
    trigger.current?.closest('dialog') ?? document.body) : null}
  </>;
}
