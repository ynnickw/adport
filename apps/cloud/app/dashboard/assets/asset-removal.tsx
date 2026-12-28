'use client';

import { useRef, useState } from 'react';
import type { MediaAsset } from '@adport/core';
import { Notice } from '@/components/ui/feedback';
import { useToast } from '@/components/ui/toast';
import { LibraryDialog } from './library-dialog';
import { mediaAction, type Preview } from './media-client';
import styles from './assets.module.css';

export function AssetRemoval({ projectId, asset, onRemoved, onClose }: { projectId: string; asset: MediaAsset; onRemoved(id: string): void; onClose(): void }) {
  const [prepared, setPrepared] = useState<Record<string, unknown> | null>(null), [busy, setBusy] = useState(false), [finished, setFinished] = useState(false), [error, setError] = useState('');
  const lock = useRef(false);
  const toast = useToast();
  async function prepare() {
    if (lock.current) return; lock.current = true; setBusy(true); setError('');
    try {
      const args = { media_id: asset.id, expected_sha256: asset.sha256, expected_name: asset.name };
      const preview = await mediaAction<Preview>(projectId, 'media_delete', args);
      if (preview.status !== 'pending_validation' || !preview.pending_operation_id) throw new Error('Removal was not prepared.');
      setPrepared({ ...args, pending_operation_id: preview.pending_operation_id });
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not prepare removal.'); }
    finally { lock.current = false; setBusy(false); }
  }
  async function remove() {
    if (lock.current || finished || !prepared) return; lock.current = true; setBusy(true); setPrepared(null);
    const removed = await mediaAction<Preview>(projectId, 'media_delete', prepared).then(result => result.status === 'applied', () => false);
    setFinished(true); setBusy(false); lock.current = false;
    if (removed) { onRemoved(asset.id); onClose(); toast('File removed.'); }
    else setError(`Check removal status for: ${asset.name}. Reload the library before another removal attempt.`);
  }
  return <LibraryDialog title="Remove creative" onClose={busy ? () => {} : onClose}>
    <div className={styles.dialogBody}><p>Permanently delete these source files from the Adport library. Copies already uploaded to channels and their ads remain available.</p><ul><li>{asset.name}</li></ul>{prepared ? <Notice tone="error">This removes the stored files and cannot be undone.</Notice> : null}{error ? <Notice tone="error">{error}</Notice> : null}</div>
    <div className={styles.dialogFooter}><button type="button" className="button secondary" disabled={busy} onClick={onClose}>{finished ? 'Close' : 'Cancel'}</button>{!finished ? prepared ? <button type="button" className="button" disabled={busy} onClick={() => void remove()}>{busy ? 'Removing…' : 'Delete 1 file'}</button> : <button type="button" className="button secondary" disabled={busy} onClick={() => void prepare()}>{busy ? 'Checking…' : 'Review removal'}</button> : null}</div>
  </LibraryDialog>;
}
