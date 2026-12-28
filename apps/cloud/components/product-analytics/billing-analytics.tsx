'use client';

import { createContext, useContext, useEffect, useRef } from 'react';
import type { BillingInteraction } from '@/lib/product-analytics/analytics-events';

// Outside the opted-in hosted analytics provider, this is a no-op.
export const BillingAnalyticsContext = createContext<(interaction: BillingInteraction) => boolean>(() => false);
export const useBillingAnalytics = () => useContext(BillingAnalyticsContext);

export function PaywallImpression({ limit_kind, recommended_plan, source }: Omit<Extract<BillingInteraction, { event: 'paywall_shown' }>, 'event'>) {
  const track = useBillingAnalytics();
  const shown = useRef<string | undefined>(undefined);
  useEffect(() => {
    const key = `${source}:${limit_kind}:${recommended_plan}`;
    if (shown.current === key) return;
    if (track({ event: 'paywall_shown', limit_kind, recommended_plan, source })) shown.current = key;
  }, [track, limit_kind, recommended_plan, source]);
  return null;
}

export function FunnelStep({ interaction }: { interaction: Extract<BillingInteraction, { event: 'provider_chooser_opened' | 'account_picker_progress' }> }) {
  const track = useBillingAnalytics();
  const sent = useRef(false);
  useEffect(() => {
    if (!sent.current) sent.current = track(interaction);
  }, [interaction, track]);
  return null;
}
