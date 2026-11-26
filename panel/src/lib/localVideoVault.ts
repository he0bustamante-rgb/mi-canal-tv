import type { ChannelProfile, MediaItem, ScheduleBlock } from '../../../shared/types.ts';

const DB_NAME = 'mi_canal_tv_vault_v1';
const DB_VERSION = 1;
const STORE_VIDEOS = 'videos';
const STORE_SNAPSHOTS = 'snapshots';

export interface VaultVideoRecord {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
  blob: Blob;
  savedAt: number;
}

export interface VaultSnapshotRecord {
  key: 'primary';
  channel: ChannelProfile;
  contents: MediaItem[];
  schedule: ScheduleBlock[];
  savedAt: number;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openVaultDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_VIDEOS)) {
          db.createObjectStore(STORE_VIDEOS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) {
          db.createObjectStore(STORE_SNAPSHOTS, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

async function requestPersistentStorage(): Promise<void> {
  try {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      const already =
        typeof navigator.storage.persisted === 'function'
          ? await navigator.storage.persisted()
          : false;
      if (!already) {
        await navigator.storage.persist();
      }
    }
  } catch {
    // ignore browser storage permission restrictions
  }
}

export async function saveVideoToVault(id: string, file: File | Blob, fileName?: string): Promise<boolean> {
  const db = await openVaultDb();
  if (!db) return false;
  void requestPersistentStorage();

  const resolvedName =
    fileName || (file instanceof File && file.name ? file.name : `${id}.mp4`);

  return new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(STORE_VIDEOS, 'readwrite');
      const store = tx.objectStore(STORE_VIDEOS);
      const record: VaultVideoRecord = {
        id,
        fileName: resolvedName,
        mimeType: file.type || 'video/mp4',
        size: file.size,
        blob: file,
        savedAt: Date.now(),
      };
      store.put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function getVideoFromVault(id: string): Promise<File | null> {
  const db = await openVaultDb();
  if (!db) return null;

  return new Promise<File | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_VIDEOS, 'readonly');
      const req = tx.objectStore(STORE_VIDEOS).get(id);
      req.onsuccess = () => {
        const rec = req.result as VaultVideoRecord | undefined;
        if (!rec || !rec.blob || rec.blob.size <= 0) {
          resolve(null);
          return;
        }
        try {
          const restoredFile = new File([rec.blob], rec.fileName || `${id}.mp4`, {
            type: rec.mimeType || rec.blob.type || 'video/mp4',
            lastModified: rec.savedAt || Date.now(),
          });
          resolve(restoredFile);
        } catch {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function deleteVideoFromVault(id: string): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_VIDEOS, 'readwrite');
      tx.objectStore(STORE_VIDEOS).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function saveSnapshotToVault(payload: {
  channel: ChannelProfile;
  contents: MediaItem[];
  schedule: ScheduleBlock[];
}): Promise<boolean> {
  const db = await openVaultDb();
  if (!db) return false;

  return new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(STORE_SNAPSHOTS, 'readwrite');
      const record: VaultSnapshotRecord = {
        key: 'primary',
        channel: payload.channel,
        contents: payload.contents,
        schedule: payload.schedule,
        savedAt: Date.now(),
      };
      tx.objectStore(STORE_SNAPSHOTS).put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function loadSnapshotFromVault(): Promise<{
  channel: ChannelProfile;
  contents: MediaItem[];
  schedule: ScheduleBlock[];
} | null> {
  const db = await openVaultDb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_SNAPSHOTS, 'readonly');
      const req = tx.objectStore(STORE_SNAPSHOTS).get('primary');
      req.onsuccess = () => {
        const rec = req.result as VaultSnapshotRecord | undefined;
        if (!rec || !rec.channel) {
          resolve(null);
          return;
        }
        resolve({
          channel: rec.channel,
          contents: Array.isArray(rec.contents) ? rec.contents : [],
          schedule: Array.isArray(rec.schedule) ? rec.schedule : [],
        });
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}
