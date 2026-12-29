'use client';

import { PiX, PiArrowRight } from 'react-icons/pi';
import Link from 'next/link';
import { Button } from '../ui/controls';
import { useDismissed } from '../ui/use-dismissed';

export function SetupChecklist({ userId, projectId, projectName, member = false, resume = true }: {
  userId: string; projectId: string; projectName: string; member?: boolean; resume?: boolean;
}) {
  const [dismissed, dismiss] = useDismissed(`adport:setup-dismissed:${userId}:${projectId}`);
  if (dismissed) return null;
  return <section className="setup-reminder" aria-label={'Setup for ' + projectName}>
    <Link href={member || !resume ? '/dashboard/agents' : '/onboarding?resume=1&step=agent'}>
      {member ? 'Connect my assistant' : 'Connect assistant'} <PiArrowRight aria-hidden="true" />
    </Link>
    <Button type="button" className="icon-button" aria-label="Dismiss setup reminder" onClick={dismiss}><PiX aria-hidden="true" /></Button>
  </section>;
}
