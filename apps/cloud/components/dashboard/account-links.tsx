import { PiCode, PiGithubLogo, PiSignOut } from 'react-icons/pi';
import { signOut } from '@/app/dashboard/actions';
import { Button } from '@/components/ui/controls';
import { resolveDeployment } from '@/lib/deployment';

/** The source offer and sign-out: at the end of the sidebar, and on phones on the Account page. */
export function AccountLinks() {
  const SourceIcon = new URL(resolveDeployment().sourceUrl).hostname === 'github.com' ? PiGithubLogo : PiCode;
  return <div className="nav sidebar-foot-actions">
    <a href="/source"><SourceIcon aria-hidden="true" />Source code</a>
    <form action={signOut}>
      <Button className="sidebar-sign-out" type="submit"><PiSignOut aria-hidden="true" />Sign out</Button>
    </form>
  </div>;
}
