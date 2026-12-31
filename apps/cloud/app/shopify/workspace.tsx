'use client';

import { Workspace as StoreChecks } from '@adport/integrations/workspace';
import { Button, Checkbox, Input } from '@/components/ui/controls';
import styles from './shop.module.css';

export function Workspace(props: { shop: string; project: string; demo?: boolean }) {
  return <StoreChecks {...props} Button={Button} Checkbox={Checkbox} Input={Input} styles={styles} />;
}
