// What the Settings card shows and does. Shared by both shells: the Mac sends
// these over IPC, the iPad calls them in-process.

export interface SyncPeer {
  /** "Mac" or "iPad": the other device's own generic name for itself. */
  name: string;
  /** When that device wrote the copy this one last read. */
  writtenAt: string | null;
  /** Plain words, when this device couldn't use that device's copy. */
  problem: string | null;
}

export interface SyncStatus {
  enabled: boolean;
  /** 'working' while a check or an upload runs. */
  state: 'off' | 'idle' | 'working' | 'problem';
  /** The last time this device finished checking for the other one's changes. */
  lastSynced: string | null;
  /** This device has changes it hasn't uploaded yet. */
  pending: boolean;
  peers: SyncPeer[];
  /** Why syncing isn't working, in plain words. */
  problem: string | null;
  device: 'mac' | 'ipad';
}

export interface SyncApi {
  getSyncStatus(): Promise<SyncStatus>;
  /** Turning on saves a backup first, then merges and uploads. */
  setSyncEnabled(enabled: boolean): Promise<SyncStatus>;
  syncNow(): Promise<SyncStatus>;
  /** Called whenever the status changes. Returns the unsubscribe function. */
  onSyncStatus(listener: (status: SyncStatus) => void): () => void;
  /** Called after a merge changed the data, so open screens can reload. */
  onDataChanged(listener: () => void): () => void;
}
