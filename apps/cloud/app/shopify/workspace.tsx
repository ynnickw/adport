'use client';

import { Workspace as StoreChecks } from '@adport/integrations/workspace';
import { Button } from '@/components/ui/controls';
import styles from './shop.module.css';

export function Workspace(props: { shop: string; project: string; demo?: boolean }) {
  return <StoreChecks {...props} Button={Button} styles={styles} />;
}
