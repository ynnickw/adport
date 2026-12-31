'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

// Published install links use a fragment, which never reaches the server.
export function LegacySlackLink() {
  const router = useRouter();
  useEffect(() => {
    function follow() {
      if (location.hash !== '#slack') return;
      const status = new URLSearchParams(location.search).get('slack') || 'setup';
      router.replace('/dashboard/integrations?slack=' + encodeURIComponent(status) + '#slack');
    }
    follow();
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, [router]);
  return null;
}
