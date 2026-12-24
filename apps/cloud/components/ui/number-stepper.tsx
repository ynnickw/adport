'use client';

import type { KeyboardEvent } from 'react';
import { PiMinus, PiPlus } from 'react-icons/pi';
import { Button, Input } from './controls';

/**
 * A number with − on the left and + on the right. Typing any allowed value still works.
 * `step` returns the step size around a value, so small numbers can move in small steps.
 */
export function NumberStepper({ id, label, value, onValueChange, unit, min, step, integer = false, disabled = false }: {
  id: string;
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  unit?: string;
  min: number;
  step: (value: number) => number;
  integer?: boolean;
  disabled?: boolean;
}) {
  const current = Number(value) || 0;
  // Stepping lands on round numbers. Going down uses the step of the range below: 100 → 95, not 100 → 50.
  const upSize = step(current);
  const downSize = step(current - 0.01);
  const up = (Math.floor(current / upSize) + 1) * upSize;
  const down = (Math.ceil(current / downSize) - 1) * downSize;
  const canDecrease = down >= min;

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    if (event.key === 'ArrowUp') onValueChange(String(up));
    else if (canDecrease) onValueChange(String(down));
  }

  // The arrow keys do the same as the buttons, so the field is one stop for Tab.
  return <div className="number-stepper">
    <Button type="button" tabIndex={-1} aria-label={`Decrease ${label}`} disabled={disabled || !canDecrease} onClick={() => onValueChange(String(down))}><PiMinus aria-hidden="true" /></Button>
    <label>
      <Input id={id} type="number" inputMode={integer ? 'numeric' : 'decimal'} min={min} step={integer ? 1 : 0.01} required disabled={disabled}
        aria-label={unit ? `${label} (${unit})` : label} style={{ width: `${Math.max(2, value.length)}ch` }}
        value={value} onChange={event => onValueChange(event.target.value)} onKeyDown={onKeyDown}
        // Scrolling the page must not change a limit.
        onWheel={event => event.currentTarget.blur()} />
      {unit ? <span aria-hidden="true">{unit}</span> : null}
    </label>
    <Button type="button" tabIndex={-1} aria-label={`Increase ${label}`} disabled={disabled} onClick={() => onValueChange(String(up))}><PiPlus aria-hidden="true" /></Button>
  </div>;
}
