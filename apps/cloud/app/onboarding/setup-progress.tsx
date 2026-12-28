import { PiCheckBold } from 'react-icons/pi';

const SETUP_STEPS = [
  { id: 'connect', label: 'Platform' },
  { id: 'accounts', label: 'Accounts' },
  { id: 'agent', label: 'Assistant' },
] as const;

export type SetupStep = typeof SETUP_STEPS[number]['id'];

export function SetupProgress({ step, completed, onRevisit, disabled }: {
  step: SetupStep;
  completed: Partial<Record<SetupStep, boolean>>;
  onRevisit?: (step: Exclude<SetupStep, 'agent'>) => void;
  disabled?: boolean;
}) {
  const currentIndex = SETUP_STEPS.findIndex(item => item.id === step);
  return <ol className="setup-progress" aria-label="Project setup progress">
    {SETUP_STEPS.map(({ id, label }, index) => {
      const content = <>
        <span className="setup-progress-number" aria-hidden="true">{step !== id && completed[id] ? <PiCheckBold /> : index + 1}</span>
        <span>{label}{completed[id] ? <span className="sr-only"> complete</span> : null}</span>
      </>;
      return <li key={id} aria-current={step === id ? 'step' : undefined} data-complete={completed[id]}>
        {onRevisit && id !== 'agent' && index < currentIndex
          ? <button type="button" aria-label={completed[id] ? label + ' complete' : label} disabled={disabled} onClick={() => onRevisit(id)}>{content}</button>
          : content}
      </li>;
    })}
  </ol>;
}
