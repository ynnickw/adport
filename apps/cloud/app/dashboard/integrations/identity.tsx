import Image from 'next/image';
import type { ReactNode } from 'react';
import styles from './integrations.module.css';

export function IntegrationIdentity({ id, name, children }: { id: string; name: string; children: ReactNode }) {
  return <div className={styles.identity}>
    <Image src={'/integrations/' + id + '.svg'} width={32} height={32} alt="" unoptimized />
    <div className="settings-row-copy">
      <strong>{name}</strong>
      <p className="settings-note">{children}</p>
    </div>
  </div>;
}
