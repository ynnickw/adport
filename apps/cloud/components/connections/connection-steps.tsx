import { PiCheckBold } from 'react-icons/pi';

const steps = ['sign-in', 'choose', 'save'] as const;

export function ConnectionSteps({ active, resources }: { active?: typeof steps[number]; resources: string }) {
  const current = steps.findIndex(step => step === active);
  const labels = { 'sign-in': 'Sign in', choose: `Choose ${resources}`, save: 'Save' };
  return <div className="connection-progress">
    <ol aria-label="Connection steps" role="list">
      {steps.map((step, index) => {
        const complete = index < current;
        return <li key={step} aria-current={step === active ? 'step' : undefined} data-complete={complete}>
          <span className="connection-marker" aria-hidden="true">{complete ? <PiCheckBold /> : <span>{index + 1}</span>}</span>
          <span>{labels[step]}{complete ? <span className="sr-only"> complete</span> : null}</span>
        </li>;
      })}
    </ol>
  </div>;
}
