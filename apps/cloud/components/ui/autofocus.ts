/** What takes the focus when a surface opens: the control marked with `data-autofocus`. On touch screens a control with
    `data-autofocus="fine-pointer"` is left out, because it would open the keyboard, and the surface itself takes the focus,
    because Safari would draw a focus ring around its first button. */
export function autofocusTarget(surface: HTMLElement | null): HTMLElement | undefined {
  const target = surface?.querySelector<HTMLElement>('[data-autofocus]');
  const touch = window.matchMedia?.('(pointer: coarse)').matches;
  if (target && !(touch && target.dataset.autofocus === 'fine-pointer')) return target;
  return touch && surface ? surface : undefined;
}
