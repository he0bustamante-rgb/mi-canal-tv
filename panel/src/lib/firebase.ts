import { initializeApp, type FirebaseApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  serverTimestamp,
  setDoc,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfigJson from '../../../firebase-applet-config.json';
import type { ChannelProfile, MediaItem, ScheduleBlock } from '../../../shared/types.ts';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
  };
}

let appInstance: FirebaseApp | null = null;
let authInstance: Auth | null = null;
let dbInstance: Firestore | null = null;

function resolveFirebaseConfig() {
  const envApiKey = (import.meta.env.VITE_FIREBASE_API_KEY as string | undefined)?.trim();
  const envProjectId = (import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined)?.trim();
  if (envApiKey && envProjectId) {
    return {
      apiKey: envApiKey,
      authDomain: (import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined)?.trim() || `${envProjectId}.firebaseapp.com`,
      projectId: envProjectId,
      appId: (import.meta.env.VITE_FIREBASE_APP_ID as string | undefined)?.trim() || '',
      firestoreDatabaseId:
        (import.meta.env.VITE_FIREBASE_DATABASE_ID as string | undefined)?.trim() || '(default)',
    };
  }
  return firebaseConfigJson;
}

export function isFirebaseConfigured(): boolean {
  const cfg = resolveFirebaseConfig();
  return Boolean(cfg && cfg.apiKey && cfg.projectId);
}

export function getFirebaseServices(): { app: FirebaseApp; auth: Auth; db: Firestore } | null {
  if (!isFirebaseConfigured()) return null;
  if (!appInstance) {
    const cfg = resolveFirebaseConfig();
    appInstance = initializeApp({
      apiKey: cfg.apiKey,
      authDomain: cfg.authDomain,
      projectId: cfg.projectId,
      appId: cfg.appId,
    });
    authInstance = getAuth(appInstance);
    dbInstance =
      cfg.firestoreDatabaseId && cfg.firestoreDatabaseId !== '(default)'
        ? getFirestore(appInstance, cfg.firestoreDatabaseId)
        : getFirestore(appInstance);
  }
  return { app: appInstance!, auth: authInstance!, db: dbInstance! };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const services = getFirebaseServices();
  const user = services?.auth.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: user?.uid,
      email: user?.email,
      emailVerified: user?.emailVerified,
    },
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testFirebaseConnection(): Promise<boolean> {
  const services = getFirebaseServices();
  if (!services) return false;
  try {
    await getDocFromServer(doc(services.db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      return false;
    }
    return true;
  }
}

export function subscribeFirebaseAuth(callback: (user: User | null) => void): () => void {
  const services = getFirebaseServices();
  if (!services) {
    callback(null);
    return () => {};
  }
  return onAuthStateChanged(services.auth, callback);
}

export async function signInWithGoogleFirebase(): Promise<User> {
  const services = getFirebaseServices();
  if (!services) {
    throw new Error('Firebase no está configurado en este despliegue.');
  }
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const result = await signInWithPopup(services.auth, provider);
  return result.user;
}

export async function signOutFirebase(): Promise<void> {
  const services = getFirebaseServices();
  if (!services) return;
  await signOut(services.auth);
}

export async function syncBackupToFirestore(payload: {
  channel: ChannelProfile;
  contents: MediaItem[];
  schedule: ScheduleBlock[];
}): Promise<{ syncedContents: number; syncedSchedule: number; syncedAt: string }> {
  const services = getFirebaseServices();
  if (!services || !services.auth.currentUser) {
    throw new Error('Inicia sesión con Google para respaldar en Cloud Firestore.');
  }

  const uid = services.auth.currentUser.uid;
  const channelRef = doc(services.db, 'channel', 'primary');

  try {
    const existingChannelSnap = await getDoc(channelRef);
    const channelData = {
      id: 'primary',
      ownerUid: existingChannelSnap.exists() ? existingChannelSnap.data().ownerUid || uid : uid,
      name: payload.channel.name.slice(0, 80),
      description: (payload.channel.description || '').slice(0, 300),
      timezone: payload.channel.timezone.slice(0, 64),
      logoUrl: (payload.channel.logoUrl || '').slice(0, 1000),
      tvgId: (payload.channel.tvgId || 'mi-canal-tv').slice(0, 64),
      groupTitle: (payload.channel.groupTitle || 'MI CANAL TV').slice(0, 80),
      fallbackMediaId: payload.channel.fallbackMediaId || null,
      autoResumeOnBoot: Boolean(payload.channel.autoResumeOnBoot),
      returnToAutoAfterLive: Boolean(payload.channel.returnToAutoAfterLive),
      audioNormalization: Boolean(payload.channel.audioNormalization ?? true),
      commercialEveryN: Math.max(0, Math.min(20, Math.floor(payload.channel.commercialEveryN || 0))),
      overlayEnabled: Boolean(payload.channel.overlay.enabled),
      overlayShowLogo: Boolean(payload.channel.overlay.showLogo),
      overlayLogoPosition: payload.channel.overlay.logoPosition,
      overlayShowLiveBadge: Boolean(payload.channel.overlay.showLiveBadge),
      overlayTickerEnabled: Boolean(payload.channel.overlay.tickerEnabled),
      overlayTickerText: (payload.channel.overlay.tickerText || '').slice(0, 140),
      createdAt: existingChannelSnap.exists() ? existingChannelSnap.data().createdAt : serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(channelRef, channelData);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'channel/primary');
  }

  // Sync contents collection
  const contentsCol = collection(services.db, 'channel', 'primary', 'contents');
  const existingContentsSnap = await getDocs(contentsCol).catch((err) =>
    handleFirestoreError(err, OperationType.LIST, 'channel/primary/contents')
  );
  const existingMediaMap = new Map(existingContentsSnap.docs.map((d) => [d.id, d.data()]));
  const currentMediaIds = new Set(payload.contents.map((c) => c.id));

  for (const item of payload.contents) {
    const ref = doc(services.db, 'channel', 'primary', 'contents', item.id);
    const prev = existingMediaMap.get(item.id);
    try {
      await setDoc(ref, {
        id: item.id,
        ownerUid: prev ? prev.ownerUid || uid : uid,
        title: item.title.slice(0, 160),
        sourceType: item.sourceType,
        url: item.url.slice(0, 1000),
        coverUrl: (item.coverUrl || '').slice(0, 1000),
        enabled: Boolean(item.enabled),
        order: Number(item.order || 0),
        durationSec: Number(item.durationSec || 0),
        videoCodec: (item.videoCodec || 'desconocido').slice(0, 40),
        audioCodec: (item.audioCodec || 'ninguno').slice(0, 40),
        width: Number(item.width || 0),
        height: Number(item.height || 0),
        isCommercial: Boolean(item.isCommercial),
        createdAt: prev ? prev.createdAt : serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `channel/primary/contents/${item.id}`);
    }
  }

  for (const docSnap of existingContentsSnap.docs) {
    if (!currentMediaIds.has(docSnap.id)) {
      await deleteDoc(docSnap.ref).catch((err) =>
        handleFirestoreError(err, OperationType.DELETE, `channel/primary/contents/${docSnap.id}`)
      );
    }
  }

  // Sync schedule collection
  const scheduleCol = collection(services.db, 'channel', 'primary', 'schedule');
  const existingSchedSnap = await getDocs(scheduleCol).catch((err) =>
    handleFirestoreError(err, OperationType.LIST, 'channel/primary/schedule')
  );
  const existingSchedMap = new Map(existingSchedSnap.docs.map((d) => [d.id, d.data()]));
  const currentBlockIds = new Set(payload.schedule.map((b) => b.id));

  for (const block of payload.schedule) {
    const ref = doc(services.db, 'channel', 'primary', 'schedule', block.id);
    const prev = existingSchedMap.get(block.id);
    try {
      await setDoc(ref, {
        id: block.id,
        ownerUid: prev ? prev.ownerUid || uid : uid,
        title: block.title.slice(0, 120),
        date: block.date,
        startTime: block.startTime,
        targetType: block.targetType,
        mediaId: block.targetType === 'item' ? block.mediaId || null : null,
        durationMin: block.durationMin ?? null,
        enabled: Boolean(block.enabled),
        createdAt: prev ? prev.createdAt : serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `channel/primary/schedule/${block.id}`);
    }
  }

  for (const docSnap of existingSchedSnap.docs) {
    if (!currentBlockIds.has(docSnap.id)) {
      await deleteDoc(docSnap.ref).catch((err) =>
        handleFirestoreError(err, OperationType.DELETE, `channel/primary/schedule/${docSnap.id}`)
      );
    }
  }

  return {
    syncedContents: payload.contents.length,
    syncedSchedule: payload.schedule.length,
    syncedAt: new Date().toISOString(),
  };
}

function extractYoutubeIdFromCanonicalUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    const v = parsed.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
  } catch {
    // ignore
  }
  return undefined;
}

export async function loadBackupFromFirestore(): Promise<{
  channel: Partial<ChannelProfile>;
  contents: MediaItem[];
  schedule: ScheduleBlock[];
} | null> {
  const services = getFirebaseServices();
  if (!services || !services.auth.currentUser) {
    return null;
  }

  const channelRef = doc(services.db, 'channel', 'primary');
  let channelSnap;
  try {
    channelSnap = await getDoc(channelRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'channel/primary');
  }

  if (!channelSnap.exists()) {
    return null;
  }

  const chData = channelSnap.data();
  const channel: Partial<ChannelProfile> = {
    name: typeof chData.name === 'string' ? chData.name : 'MI CANAL TV',
    description: typeof chData.description === 'string' ? chData.description : '',
    timezone: typeof chData.timezone === 'string' ? chData.timezone : 'America/Santiago',
    logoUrl: typeof chData.logoUrl === 'string' ? chData.logoUrl : '',
    tvgId: typeof chData.tvgId === 'string' ? chData.tvgId : 'mi-canal-tv.local',
    groupTitle: typeof chData.groupTitle === 'string' ? chData.groupTitle : 'MI CANAL TV',
    fallbackMediaId: typeof chData.fallbackMediaId === 'string' ? chData.fallbackMediaId : null,
    autoResumeOnBoot: Boolean(chData.autoResumeOnBoot ?? true),
    returnToAutoAfterLive: Boolean(chData.returnToAutoAfterLive ?? true),
    audioNormalization: Boolean(chData.audioNormalization ?? true),
    commercialEveryN:
      typeof chData.commercialEveryN === 'number'
        ? Math.max(0, Math.min(20, Math.floor(chData.commercialEveryN)))
        : 0,
    overlay: {
      enabled: Boolean(chData.overlayEnabled ?? true),
      showLogo: Boolean(chData.overlayShowLogo ?? true),
      logoPosition:
        chData.overlayLogoPosition === 'top-left' ||
        chData.overlayLogoPosition === 'top-right' ||
        chData.overlayLogoPosition === 'bottom-left' ||
        chData.overlayLogoPosition === 'bottom-right'
          ? chData.overlayLogoPosition
          : 'top-right',
      showLiveBadge: Boolean(chData.overlayShowLiveBadge ?? true),
      tickerEnabled: Boolean(chData.overlayTickerEnabled ?? false),
      tickerText: typeof chData.overlayTickerText === 'string' ? chData.overlayTickerText : '',
    },
  };

  const contentsCol = collection(services.db, 'channel', 'primary', 'contents');
  const contentsSnap = await getDocs(contentsCol).catch((err) =>
    handleFirestoreError(err, OperationType.LIST, 'channel/primary/contents')
  );

  const nowIso = new Date().toISOString();
  const contents: MediaItem[] = contentsSnap.docs
    .map((d) => {
      const data = d.data();
      const sourceType =
        data.sourceType === 'youtube' || data.sourceType === 'upload' ? data.sourceType : 'url';
      const url = typeof data.url === 'string' ? data.url : '';
      const audioCodec = typeof data.audioCodec === 'string' ? data.audioCodec : 'aac';
      const durationSec = typeof data.durationSec === 'number' ? data.durationSec : 0;
      return {
        id: typeof data.id === 'string' ? data.id : d.id,
        title: typeof data.title === 'string' ? data.title : 'Sin título',
        sourceType,
        url,
        youtubeVideoId:
          sourceType === 'youtube' ? extractYoutubeIdFromCanonicalUrl(url) : undefined,
        coverUrl: typeof data.coverUrl === 'string' ? data.coverUrl : '',
        enabled: Boolean(data.enabled ?? true),
        order: typeof data.order === 'number' ? data.order : 0,
        durationSec,
        videoCodec: typeof data.videoCodec === 'string' ? data.videoCodec : 'h264',
        audioCodec,
        hasAudio: audioCodec !== 'ninguno' && audioCodec !== '',
        width: typeof data.width === 'number' ? data.width : 1280,
        height: typeof data.height === 'number' ? data.height : 720,
        isLiveSource:
          sourceType === 'url' && (url.toLowerCase().includes('.m3u8') || durationSec === 0),
        isCommercial: Boolean(data.isCommercial),
        createdAt: nowIso,
        updatedAt: nowIso,
      } satisfies MediaItem;
    })
    .sort((a, b) => a.order - b.order);

  const scheduleCol = collection(services.db, 'channel', 'primary', 'schedule');
  const scheduleSnap = await getDocs(scheduleCol).catch((err) =>
    handleFirestoreError(err, OperationType.LIST, 'channel/primary/schedule')
  );

  const schedule: ScheduleBlock[] = scheduleSnap.docs.map((d) => {
    const data = d.data();
    return {
      id: typeof data.id === 'string' ? data.id : d.id,
      title: typeof data.title === 'string' ? data.title : 'Bloque',
      date: typeof data.date === 'string' ? data.date : '2026-01-01',
      startTime: typeof data.startTime === 'string' ? data.startTime : '00:00',
      targetType: data.targetType === 'playlist' ? 'playlist' : 'item',
      mediaId: typeof data.mediaId === 'string' ? data.mediaId : null,
      durationMin: typeof data.durationMin === 'number' ? data.durationMin : null,
      enabled: Boolean(data.enabled ?? true),
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  });

  return { channel, contents, schedule };
}
