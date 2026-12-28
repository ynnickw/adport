'use client';

import { PiCheck } from 'react-icons/pi';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button, Chevron } from './controls';
import { useAnchoredLayer } from './anchored-layer';

export interface SelectOption { value: string; label: string; icon?: ReactNode; description?: string; group?: string; disabled?: boolean }
interface SelectProps {
  options: SelectOption[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  name?: string;
  id?: string;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  'aria-label': string;
}

export function Select({ options, value, defaultValue, onValueChange, name, id, disabled, required, className = '', 'aria-label': label }: SelectProps) {
  const generatedId = useId();
  const triggerId = id ?? generatedId;
  const listId = `${generatedId}-options`;
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const initialValue = defaultValue ?? options.find(option => !option.disabled)?.value ?? '';
  const [localValue, setLocalValue] = useState(initialValue);
  const selectedValue = value ?? localValue;
  const selected = options.find(option => option.value === selectedValue);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const position = useAnchoredLayer(open, trigger, list, { maxWidth: Number.POSITIVE_INFINITY, heightLimit: 300 });
  const typed = useRef({ text: '', at: 0 });
  const enabled = options.map((option, index) => option.disabled ? -1 : index).filter(index => index >= 0);
  const select = (index: number) => {
    const option = options[index];
    if (!option || option.disabled) return;
    setLocalValue(option.value);
    setOpen(false);
    if (option.value !== selectedValue) onValueChange?.(option.value);
  };
  const show = (reverse = false) => {
    const current = options.findIndex(option => option.value === selectedValue && !option.disabled);
    setActive(current >= 0 ? current : (reverse ? enabled.at(-1) : enabled[0]) ?? 0);
    setOpen(true);
  };
  useEffect(() => { if (value === undefined) setLocalValue(initialValue); }, [initialValue, value]);
  useEffect(() => {
    const form = trigger.current?.closest('form');
    const reset = () => { setLocalValue(initialValue); setOpen(false); };
    form?.addEventListener('reset', reset);
    return () => form?.removeEventListener('reset', reset);
  }, [initialValue]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!trigger.current?.contains(event.target as Node) && !list.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  useEffect(() => { if (open) list.current?.querySelector('[data-active="true"]')?.scrollIntoView?.({ block: 'nearest' }); }, [active, open]);
  return <span className={`select-control ${className}`}>
    {name ? <input type="hidden" name={name} value={selectedValue} disabled={disabled} /> : null}
    <Button ref={trigger} id={triggerId} type="button" role="combobox" className="select-trigger"
      disabled={disabled || enabled.length === 0} aria-label={`${label}: ${selected?.label ?? 'Choose'}`} aria-description={selected?.description} aria-required={required}
      aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined}
      aria-activedescendant={open ? `${listId}-${active}` : undefined}
      onClick={event => {
        // WebKit does not focus a button on pointer activation. Keep keyboard
        // navigation and blur dismissal bound to the open combobox there too.
        event.currentTarget.focus({ preventScroll: true });
        if (open) setOpen(false); else show();
      }}
      onBlur={() => setOpen(false)}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          if (!open) { show(event.key === 'ArrowUp'); return; }
          const current = enabled.indexOf(active);
          setActive(enabled[(current + (event.key === 'ArrowDown' ? 1 : enabled.length - 1)) % enabled.length] ?? 0);
        } else if (event.key === 'Home' || event.key === 'End') {
          event.preventDefault(); setOpen(true); setActive((event.key === 'Home' ? enabled[0] : enabled.at(-1)) ?? 0);
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault(); if (open) select(active); else show();
        } else if (event.key === 'Escape' || event.key === 'Tab') {
          if (open && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); } setOpen(false);
        } else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
          typed.current = { text: (Date.now() - typed.current.at < 700 ? typed.current.text : '') + event.key.toLowerCase(), at: Date.now() };
          const match = options.findIndex(option => !option.disabled && option.label.toLowerCase().startsWith(typed.current.text));
          if (match >= 0) { if (open) setActive(match); else select(match); }
        }
      }}>
      {selected?.icon ? <span className="select-icon" aria-hidden="true">{selected.icon}</span> : null}
      <span title={selected?.description ? `${selected.label} · ${selected.description}` : undefined}>{selected?.label ?? 'Choose an option'}</span><Chevron />
    </Button>
    {open ? createPortal(<div ref={list} className="floating-surface select-options" role="listbox" id={listId} aria-label={label} style={position}>
      {options.map((option, index) => <div key={option.value}>
        {option.group && option.group !== options[index - 1]?.group ? <div className="select-group">{option.group}</div> : null}
        <div role="option" id={`${listId}-${index}`} aria-selected={option.value === selectedValue} aria-disabled={option.disabled}
          data-active={active === index} onMouseDown={event => event.preventDefault()} onMouseMove={() => !option.disabled && setActive(index)} onClick={() => select(index)}>
          {option.icon ? <span className="select-icon" aria-hidden="true">{option.icon}</span> : null}
          <span>{option.label}{option.description ? <small>{option.description}</small> : null}</span>
          {option.value === selectedValue ? <PiCheck aria-hidden="true" /> : null}
        </div>
      </div>)}
    </div>, trigger.current?.closest('dialog') ?? document.body) : null}
  </span>;
}
