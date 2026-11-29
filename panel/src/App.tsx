import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import {
  CalendarClock,
  Film,
  Home,
  LogOut,
  Menu,
  Radio,
  Settings,
  Signal,
  Tv,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type {
  ChannelProfile,
  EngineEvent,
  EngineStatusResponse,
  MediaItem,
  PanelSection,
  RtmpConfigResponse,
  ScheduleBlock,
  SystemStatsResponse,
  UserRole,
} from '../../shared/types.ts';
import { AuthGate } from './components/AuthGate.tsx';
import { SystemHealthBar } from './components/SystemHealthBar.tsx';
import { engineApi, EngineApiError } from './lib/api.ts';
import {
  loadBackupFromFirestore,
  signOutFirebase,
  subscribeFirebaseAuth,
  syncBackupToFirestore,
  testFirebaseConnection,
} from './lib/firebase.ts';
import {
  getVideoFromVault,
  loadSnapshotFromVault,
  saveSnapshotToVault,
} from './lib/localVideoVault.ts';
import { ConfiguracionSection } from './sections/ConfiguracionSection.tsx';
import { ContenidosSection } from './sections/ContenidosSection.tsx';
import { EnVivoSection } from './sections/EnVivoSection.tsx';
import { InicioSection } from './sections/InicioSection.tsx';
import { MiCanalSection } from './sections/MiCanalSection.tsx';
import { ProgramacionSection } from './sections/ProgramacionSection.tsx';
import { TransmisionSection } from './sections/TransmisionSection.tsx';

interface NavItem {
  id: PanelSection;
  label: string;
  icon: ComponentType<{ className?: string }>;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'inicio', label: 'INICIO', icon: Home },
  { id: 'mi-canal', label: 'MI CANAL', icon: Tv },
  { id: 'contenidos', label: 'CONTENIDOS', icon: Film },
  { id: 'programacion', label: 'PROGRAMACIÓN', icon: CalendarClock },
  { id: 'en-vivo', label: 'EN VIVO', icon: Radio },
  { id: 'transmision', label: 'TRANSMISIÓN', icon: Signal },
  { id: 'configuracion', label: 'CONFIGURACIÓN', icon: Settings },
];

const VALID_SECTIONS = new Set<PanelSection>(NAV_ITEMS.map((item) => item.id));
const SECTION_STORAGE_KEY = 'micanaltv_active_section';

function loadSavedSection(): PanelSection {
  try {
    const saved = window.localStorage.getItem(SECTION_STORAGE_KEY);
    if (saved && VALID_SECTIONS.has(saved as PanelSection)) {
      return saved as PanelSection;
    }
  } catch {
    // ignore storage restrictions
  }
  return 'inicio';
}

export default function App() {
  const [authMode, setAuthMode] = useState<'env' | 'claimed' | 'unclaimed'>('claimed');
  const [clientEnabled, setClientEnabled] = useState(false);
  const [authChecked, setAuthChecked] = useState(false);
  const [autoLoginBusy, setAutoLoginBusy] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [role, setRole] = useState<UserRole>('client');
  const [authUsername, setAuthUsername] = useState<string>('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const manualSignOutRef = useRef(false);
  const authenticatedRef = useRef(false);
  authenticatedRef.current = authenticated;
  const roleRef = useRef<UserRole>('client');
  roleRef.current = role;
  const firebaseUserRef = useRef<User | null>(null);
  firebaseUserRef.current = firebaseUser;
  const consecutive401Ref = useRef(0);

  const [section, setSection] = useState<PanelSection>(loadSavedSection);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const [status, setStatus] = useState<EngineStatusResponse | null>(null);
  const [contents, setContents] = useState<MediaItem[]>([]);
  const [schedule, setSchedule] = useState<ScheduleBlock[]>([]);
  const [rtmp, setRtmp] = useState<RtmpConfigResponse | null>(null);
  const [events, setEvents] = useState<EngineEvent[]>([]);
  const [systemStats, setSystemStats] = useState<SystemStatsResponse | null>(null);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [restoreBanner, setRestoreBanner] = useState<string | null>(null);
  const [hydrationReady, setHydrationReady] = useState(false);

  const initialHydrationStartedRef = useRef(false);
  const recoveryInFlightRef = useRef(false);
  const hydrationReadyRef = useRef(false);
  hydrationReadyRef.current = hydrationReady;
  const contentsRef = useRef<MediaItem[]>([]);
  contentsRef.current = contents;
  const lastSyncedFingerprintRef = useRef<string>('');
  const firebaseAuthInFlightRef = useRef<Promise<boolean> | null>(null);

  const authenticateWithFirebaseUser = useCallback(async (user: User): Promise<boolean> => {
    if (firebaseAuthInFlightRef.current) {
      return firebaseAuthInFlightRef.current;
    }
    const task = (async () => {
      setAutoLoginBusy(true);
      try {
        await user.getIdToken(false);
        engineApi.setCredential({
          kind: 'firebase',
          getToken: (forceRefresh) => user.getIdToken(Boolean(forceRefresh)),
        });
        await engineApi.loginSession().catch(() => {});
        const st = await engineApi.getStatus();
        manualSignOutRef.current = false;
        consecutive401Ref.current = 0;
        setStatus(st);
        setRole(st.role || 'owner');
        setAuthUsername(st.username || user.email || 'propietario');
        setAuthError(null);
        setAuthenticated(true);
        return true;
      } catch (err) {
        if (!authenticatedRef.current) {
          engineApi.setCredential(null);
          if (err instanceof EngineApiError && err.status === 401) {
            setAuthError(err.message);
          }
        }
        return false;
      } finally {
        firebaseAuthInFlightRef.current = null;
        setAutoLoginBusy(false);
      }
    })();
    firebaseAuthInFlightRef.current = task;
    return task;
  }, []);

  useEffect(() => {
    void testFirebaseConnection();
    const unsub = subscribeFirebaseAuth((user) => {
      setFirebaseUser(user);
      if (user && !manualSignOutRef.current && !authenticatedRef.current) {
        // Never overwrite an active client cookie session with a lingering Firebase owner token
        engineApi.setCredential({
          kind: 'firebase',
          getToken: (forceRefresh) => user.getIdToken(Boolean(forceRefresh)),
        });
        void authenticateWithFirebaseUser(user);
      }
    });
    return unsub;
  }, [authenticateWithFirebaseUser]);

  useEffect(() => {
    let active = true;
    const bootstrapAuth = async () => {
      try {
        const res = await engineApi.getAuthMode();
        if (!active) return;
        setAuthMode(res.authMode);
        setClientEnabled(Boolean(res.clientEnabled));
      } catch {
        // ignore transient boot error
      }

      if (!active) return;
      if (!manualSignOutRef.current && !authenticatedRef.current) {
        const me = await engineApi.getMe();
        if (!active) return;
        if (me?.authenticated) {
          consecutive401Ref.current = 0;
          setRole(me.role || 'owner');
          setAuthUsername(me.username || 'propietario');
          setAuthError(null);
          setAuthenticated(true);
        }
      }
      if (active) {
        setAuthChecked(true);
      }
    };
    void bootstrapAuth();
    return () => {
      active = false;
    };
  }, []);

  const handleUnauthorizedError = useCallback(async (err: EngineApiError) => {
    // If the device is offline or switching networks (mobile data <-> WiFi), never drop the session
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return;
    }

    // Try silent re-auth with Firebase user only for owner sessions before kicking back to AuthGate
    const fbUser = firebaseUserRef.current;
    if (fbUser && !manualSignOutRef.current && roleRef.current === 'owner') {
      try {
        await fbUser.getIdToken(true);
        engineApi.setCredential({
          kind: 'firebase',
          getToken: (forceRefresh) => fbUser.getIdToken(Boolean(forceRefresh)),
        });
        await engineApi.loginSession();
        const st = await engineApi.getStatus();
        consecutive401Ref.current = 0;
        setStatus(st);
        setGlobalError(null);
        return;
      } catch {
        // fall through to consecutive counter
      }
    }

    consecutive401Ref.current += 1;
    // Require 2 consecutive verified 401 responses so a single network-switch glitch never logs out the user
    if (consecutive401Ref.current < 2) {
      return;
    }

    engineApi.setCredential(null);
    setAuthenticated(false);
    if (err.authMode) setAuthMode(err.authMode);
    setAuthError(err.message);
  }, []);

  const fetchAllData = useCallback(async () => {
    try {
      const [st, cnt, sch, rtmpCfg, evs] = await Promise.all([
        engineApi.getStatus(),
        engineApi.getContents(),
        engineApi.getSchedule(),
        engineApi.getRtmpConfig(),
        engineApi.getEvents(),
      ]);
      consecutive401Ref.current = 0;
      setStatus(st);
      if (st.role) {
        setRole(st.role);
        if (st.role !== 'owner') {
          setSystemStats(null);
        }
      }
      if (st.username) setAuthUsername(st.username);
      setContents(cnt);
      setSchedule(sch);
      setRtmp(rtmpCfg);
      setEvents(evs);
      setGlobalError(null);
    } catch (err) {
      if (err instanceof EngineApiError && err.status === 401) {
        await handleUnauthorizedError(err);
      } else if (err instanceof EngineApiError && err.status === 0) {
        // Transient network hiccup (e.g., switching mobile data <-> WiFi): keep panel state intact
        setGlobalError('Reconectando con el servidor tras cambio de red...');
      } else {
        setGlobalError(
          err instanceof Error ? err.message : 'Error al sincronizar estado con el motor.'
        );
      }
    }
  }, [handleUnauthorizedError]);

  const runAutoRecovery = useCallback(
    async (isCancelled?: () => boolean) => {
      if (roleRef.current !== 'owner') return;
      if (recoveryInFlightRef.current) return;
      recoveryInFlightRef.current = true;
      const cancelled = () => Boolean(isCancelled?.());

      try {
        let currentContents = await engineApi.getContents();
        let restoredMetadata = false;

        // If the preview server restarted fresh (empty library), restore automatically from Firestore / local vault
        if (currentContents.length === 0) {
          let backup: {
            channel?: Partial<ChannelProfile>;
            contents: MediaItem[];
            schedule: ScheduleBlock[];
          } | null = null;

          if (firebaseUser) {
            try {
              backup = await loadBackupFromFirestore();
            } catch {
              backup = null;
            }
          }
          if (!backup || (backup.contents.length === 0 && backup.schedule.length === 0)) {
            backup = await loadSnapshotFromVault();
          }

          if (backup && (backup.contents.length > 0 || backup.schedule.length > 0)) {
            if (!cancelled()) {
              setRestoreBanner('Restaurando tu biblioteca y programación guardadas...');
            }
            const restored = await engineApi.restoreState({
              channel: backup.channel,
              contents: backup.contents,
              schedule: backup.schedule,
            });
            currentContents = restored.contents;
            restoredMetadata = true;
            if (!cancelled()) {
              await fetchAllData();
            }
          }
        }

        // Automatically re-hydrate any uploaded videos whose files were wiped by a server restart using the local IndexedDB vault
        const missingUploads = currentContents.filter(
          (item) => item.sourceType === 'upload' && item.fileMissing
        );
        let restoredFileCount = 0;

        if (missingUploads.length > 0) {
          for (let i = 0; i < missingUploads.length; i++) {
            if (cancelled()) break;
            const item = missingUploads[i];
            const cachedFile = await getVideoFromVault(item.id);
            if (!cachedFile) continue;

            if (!cancelled()) {
              setRestoreBanner(
                `Restaurando video ${i + 1}/${missingUploads.length}: "${item.title}"...`
              );
            }
            try {
              await engineApi.uploadContentFile(
                cachedFile,
                {
                  title: item.title,
                  coverUrl: item.coverUrl,
                  restoreMediaId: item.id,
                },
                (pct) => {
                  if (!cancelled()) {
                    setRestoreBanner(
                      `Restaurando video ${i + 1}/${missingUploads.length}: "${item.title}" (${pct}%)...`
                    );
                  }
                }
              );
              restoredFileCount++;
            } catch {
              // Leave item visible with 1-tap manual restore button if automatic upload fails
            }
          }
        }

        if (!cancelled() && (restoredFileCount > 0 || restoredMetadata)) {
          try {
            const latestStatus = await engineApi.getStatus();
            if (!latestStatus.engineRunning && latestStatus.enabledCount > 0) {
              await engineApi.startAuto();
            }
          } catch {
            // Non-fatal: user can still press Iniciar emisión manually
          }
          await fetchAllData();
          if (restoredFileCount > 0) {
            setRestoreBanner(
              `Biblioteca y ${restoredFileCount} video(s) restaurados y al aire automáticamente.`
            );
            window.setTimeout(() => setRestoreBanner(null), 4500);
          } else {
            setRestoreBanner(null);
          }
        } else if (!cancelled()) {
          setRestoreBanner(null);
        }
      } catch {
        if (!cancelled()) {
          setRestoreBanner(null);
        }
      } finally {
        recoveryInFlightRef.current = false;
      }
    },
    [firebaseUser, fetchAllData]
  );

  const fetchStatusOnly = useCallback(async () => {
    try {
      const st = await engineApi.getStatus();
      consecutive401Ref.current = 0;
      setStatus(st);
      if (st.role === 'client' || st.role === 'owner') {
        setRole(st.role);
        if (st.role !== 'owner') {
          setSystemStats(null);
        }
      }
      setGlobalError(null);

      // Detect a silent preview-server reset while the tab was kept open
      if (
        hydrationReadyRef.current &&
        !recoveryInFlightRef.current &&
        st.enabledCount === 0 &&
        contentsRef.current.some((c) => c.enabled)
      ) {
        void runAutoRecovery();
      }
    } catch (err) {
      if (err instanceof EngineApiError && err.status === 401) {
        await handleUnauthorizedError(err);
      }
      // Ignore transient network errors (status === 0) while switching WiFi/mobile data or waking up
    }
  }, [runAutoRecovery, handleUnauthorizedError]);

  useEffect(() => {
    if (!authenticated) {
      initialHydrationStartedRef.current = false;
      setHydrationReady(false);
      return;
    }

    let cancelled = false;

    const bootstrapAndHydrate = async () => {
      await fetchAllData();
      if (cancelled || initialHydrationStartedRef.current) return;
      initialHydrationStartedRef.current = true;

      try {
        await runAutoRecovery(() => cancelled);
      } finally {
        if (!cancelled) {
          setHydrationReady(true);
        }
      }
    };

    void bootstrapAndHydrate();
    const fetchSystemStats = () => {
      if (roleRef.current !== 'owner') {
        setSystemStats(null);
        return;
      }
      void engineApi
        .getSystemStats()
        .then((stats) => {
          if (!cancelled) setSystemStats(stats);
        })
        .catch(() => {});
    };
    fetchSystemStats();

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      void fetchStatusOnly();
    }, 2000);
    const statsTimer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      fetchSystemStats();
    }, 10000);

    const handleResumeNetwork = () => {
      if (cancelled) return;
      if (document.visibilityState === 'visible') {
        void fetchStatusOnly();
        fetchSystemStats();
      }
    };

    window.addEventListener('online', handleResumeNetwork);
    document.addEventListener('visibilitychange', handleResumeNetwork);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.clearInterval(statsTimer);
      window.removeEventListener('online', handleResumeNetwork);
      document.removeEventListener('visibilitychange', handleResumeNetwork);
    };
  }, [authenticated, role, fetchAllData, fetchStatusOnly, runAutoRecovery]);

  // Ensure client role never stays on owner-only configuracion section
  useEffect(() => {
    if (role === 'client' && section === 'configuracion') {
      setSection('inicio');
    }
  }, [role, section]);

  // Continuous automatic backup to IndexedDB + Cloud Firestore (Owner only)
  useEffect(() => {
    if (!authenticated || role !== 'owner' || !hydrationReady || !status?.channel) return;

    const fingerprint = JSON.stringify({
      channel: status.channel,
      contents: contents.map((c) => ({
        id: c.id,
        title: c.title,
        sourceType: c.sourceType,
        url: c.url,
        coverUrl: c.coverUrl,
        enabled: c.enabled,
        order: c.order,
        durationSec: c.durationSec,
        isCommercial: Boolean(c.isCommercial),
      })),
      schedule: schedule.map((b) => ({
        id: b.id,
        title: b.title,
        date: b.date,
        startTime: b.startTime,
        targetType: b.targetType,
        mediaId: b.mediaId,
        durationMin: b.durationMin,
        enabled: b.enabled,
      })),
    });

    if (fingerprint === lastSyncedFingerprintRef.current) return;

    const timer = window.setTimeout(() => {
      lastSyncedFingerprintRef.current = fingerprint;
      const snapshotPayload = {
        channel: status.channel,
        contents,
        schedule,
      };
      void saveSnapshotToVault(snapshotPayload);
      if (firebaseUser) {
        void syncBackupToFirestore(snapshotPayload).catch(() => {});
      }
    }, 1500);

    return () => window.clearTimeout(timer);
  }, [authenticated, hydrationReady, status?.channel, contents, schedule, firebaseUser]);

  const runAction = async (key: string, fn: () => Promise<void>) => {
    setGlobalError(null);
    setBusyAction(key);
    try {
      await fn();
      await fetchAllData();
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'La acción no pudo completarse.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSelectSection = (next: PanelSection) => {
    setSection(next);
    try {
      window.localStorage.setItem(SECTION_STORAGE_KEY, next);
    } catch {
      // ignore storage restrictions
    }
    setDrawerOpen(false);
    if (next === 'transmision' || next === 'en-vivo') {
      void fetchAllData();
    }
  };

  const handleSaveChannel = async (patch: Partial<ChannelProfile>) => {
    await engineApi.updateChannel(patch);
    await fetchAllData();
  };

  const handleUpdateTicker = async (input: { tickerEnabled?: boolean; tickerText?: string }) => {
    await engineApi.updateTicker(input);
    await fetchAllData();
  };

  const handleSignOutPanel = () => {
    manualSignOutRef.current = true;
    consecutive401Ref.current = 0;
    void engineApi.logoutSession().catch(() => {});
    engineApi.setCredential(null);
    if (role === 'owner') {
      void signOutFirebase();
    }
    setAuthenticated(false);
    setStatus(null);
    setSystemStats(null);
    void engineApi
      .getAuthMode()
      .then((m) => {
        setAuthMode(m.authMode);
        setClientEnabled(Boolean(m.clientEnabled));
      })
      .catch(() => {});
  };

  const visibleNavItems =
    role === 'owner'
      ? NAV_ITEMS
      : NAV_ITEMS.filter((item) => item.id !== 'configuracion');

  if (!authChecked || autoLoginBusy) {
    return (
      <div className="min-h-screen bg-[#0A0D12] flex items-center justify-center text-sm text-[#94A3B8]">
        {autoLoginBusy ? 'Ingresando con tu cuenta de Google...' : 'Conectando con MI CANAL TV...'}
      </div>
    );
  }

  if (!authenticated) {
    return (
      <AuthGate
        authMode={authMode}
        clientEnabled={clientEnabled}
        initialError={authError}
        onFirebaseUser={authenticateWithFirebaseUser}
        onAuthenticated={(info) => {
          manualSignOutRef.current = false;
          setAuthError(null);
          setRole(info.role);
          setAuthUsername(info.username || (info.role === 'owner' ? 'propietario' : 'cliente'));
          if (info.role === 'client') {
            setSystemStats(null);
            if (section === 'configuracion') {
              setSection('inicio');
            }
          }
          setAuthenticated(true);
        }}
      />
    );
  }

  if (!status) {
    return (
      <div className="min-h-screen bg-[#0A0D12] flex items-center justify-center text-sm text-[#94A3B8]">
        Cargando consola del canal...
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0A0D12] text-[#F1F5F9] flex flex-col lg:flex-row">
      {/* Mobile Android Top Header */}
      <header className="lg:hidden sticky top-0 z-30 bg-[#0E131C]/95 backdrop-blur border-b border-[#1E2636] px-4 min-h-[60px] flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          aria-label="Abrir menú"
          className="min-w-[44px] min-h-[44px] -ml-2 rounded-lg text-white hover:bg-[#1A2232] inline-flex items-center justify-center cursor-pointer"
        >
          <Menu className="w-6 h-6" />
        </button>

        <div className="min-w-0 flex-1">
          <div className="text-sm font-extrabold text-white truncate">
            {status.channel.name}
          </div>
          <div className="text-[11px] font-mono-tabular text-[#94A3B8] truncate">
            {status.status} · {status.channelLocalTime}
          </div>
        </div>

        <span
          className={`text-xs font-bold shrink-0 ${
            status.status === 'ACTIVO'
              ? 'text-[#10B981]'
              : status.status === 'ERROR'
                ? 'text-[#F43F5E]'
                : 'text-[#64748B]'
          }`}
        >
          {status.rtmpConnected ? 'EN VIVO' : status.status}
        </span>
      </header>

      {/* Mobile Slide-Out Drawer */}
      {drawerOpen && (
        <div className="lg:hidden fixed inset-0 z-40 flex">
          <button
            type="button"
            aria-label="Cerrar menú"
            onClick={() => setDrawerOpen(false)}
            className="fixed inset-0 bg-black/70"
          />
          <aside className="relative z-50 w-72 max-w-[85vw] bg-[#0F141E] border-r border-[#222B3B] flex flex-col h-full">
            <div className="p-4 border-b border-[#1E2636] flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-lg bg-[#E11D48]/15 border border-[#E11D48]/30 flex items-center justify-center text-[#E11D48]">
                  <Radio className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-sm font-extrabold text-white">MI CANAL TV</div>
                  <div className="text-[11px] text-[#64748B]">Panel privado</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Cerrar menú"
                className="min-w-[44px] min-h-[44px] rounded-lg text-[#94A3B8] hover:text-white inline-flex items-center justify-center cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {visibleNavItems.map((item) => {
                const Icon = item.icon;
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelectSection(item.id)}
                    className={`w-full min-h-[46px] px-3.5 rounded-lg text-xs font-bold tracking-wide flex items-center gap-3 transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#E11D48] text-white'
                        : 'text-[#CBD5E1] hover:bg-[#192130]'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>

            <div className="p-3 border-t border-[#1E2636] space-y-2">
              <div className="px-2 text-[11px] text-[#94A3B8] truncate">
                {role === 'owner' ? 'Propietario' : `Cliente · ${authUsername}`}
              </div>
              <button
                type="button"
                onClick={handleSignOutPanel}
                className="w-full min-h-[40px] px-3 rounded-lg bg-[#1A2232] hover:bg-[#3A1923] border border-[#2B374D] text-xs font-semibold text-[#FDA4AF] inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                Cerrar sesión
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Desktop Persistent Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:shrink-0 bg-[#0E131C] border-r border-[#1E2636] flex-col sticky top-0 h-screen">
        <div className="p-5 border-b border-[#1E2636] flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#E11D48]/15 border border-[#E11D48]/30 flex items-center justify-center text-[#E11D48] shrink-0">
            <Radio className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base font-extrabold text-white truncate">MI CANAL TV</h1>
            <p className="text-[11px] text-[#64748B] truncate">
              {role === 'owner' ? 'Control de emisión' : `Cliente · ${authUsername}`}
            </p>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectSection(item.id)}
                className={`w-full min-h-[44px] px-3.5 rounded-lg text-xs font-bold tracking-wide flex items-center gap-3 transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#E11D48] text-white'
                    : 'text-[#CBD5E1] hover:bg-[#18202E]'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-[#1E2636] text-xs space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[#64748B]">Motor</span>
            <span
              className={`font-bold ${
                status.status === 'ACTIVO'
                  ? 'text-[#10B981]'
                  : status.status === 'ERROR'
                    ? 'text-[#F43F5E]'
                    : 'text-[#94A3B8]'
              }`}
            >
              {status.status}
            </span>
          </div>
          <div className="flex items-center justify-between font-mono-tabular">
            <span className="text-[#64748B]">Hora canal</span>
            <span className="text-[#CBD5E1]">{status.channelLocalTime}</span>
          </div>
          <button
            type="button"
            onClick={handleSignOutPanel}
            className="w-full min-h-[38px] mt-1 px-3 rounded-lg bg-[#1A2232] hover:bg-[#3A1923] border border-[#2B374D] text-xs font-semibold text-[#FDA4AF] inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Cerrar sesión
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 min-w-0 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto space-y-5">
        {role === 'owner' && status.role === 'owner' && <SystemHealthBar stats={systemStats} />}

        {restoreBanner && (
          <div className="rounded-lg bg-[#38BDF8]/10 border border-[#38BDF8]/35 px-4 py-3 text-sm text-[#BAE6FD]">
            {restoreBanner}
          </div>
        )}

        {globalError && (
          <div
            role="alert"
            className="rounded-lg bg-[#E11D48]/10 border border-[#E11D48]/40 px-4 py-3 text-sm text-[#FDA4AF] flex items-center justify-between gap-3"
          >
            <span>{globalError}</span>
            <button
              type="button"
              onClick={() => setGlobalError(null)}
              className="text-xs font-semibold text-white underline shrink-0 cursor-pointer"
            >
              Cerrar
            </button>
          </div>
        )}

        {section === 'inicio' && (
          <InicioSection
            status={status}
            busyAction={busyAction}
            onStartAuto={() => runAction('start-auto', async () => { await engineApi.startAuto(); })}
            onStartLive={() => runAction('start-live', async () => { await engineApi.startLive(); })}
            onStop={() => runAction('stop', async () => { await engineApi.stopEngine(); })}
            onNext={() => runAction('next', async () => { await engineApi.nextContent(); })}
            onUpdateTicker={handleUpdateTicker}
            onYouTubeEnded={(mediaId) => {
              void engineApi
                .reportItemEnded(mediaId)
                .then(() => fetchStatusOnly())
                .catch(() => {});
            }}
            onYouTubeDuration={(mediaId, durationSec) => {
              void engineApi
                .reportMediaDuration(mediaId, durationSec)
                .catch(() => {});
            }}
            onGoToSection={(target) => handleSelectSection(target)}
          />
        )}

        {section === 'mi-canal' && (
          <MiCanalSection
            channel={status.channel}
            contents={contents}
            role={role}
            onSaveChannel={handleSaveChannel}
          />
        )}

        {section === 'contenidos' && (
          <ContenidosSection
            contents={contents}
            currentMediaId={status.currentMedia?.id || null}
            allowFileUploads={status.allowFileUploads}
            commercialEveryN={status.channel.commercialEveryN}
            onUpdateCommercialEveryN={(everyN) =>
              handleSaveChannel({
                commercialEveryN: everyN,
                bumperEnabled: everyN > 0,
                bumperEveryN: everyN,
              })
            }
            onRefresh={fetchAllData}
            onPlayNow={(id) =>
              runAction('play-now', async () => {
                await engineApi.playNow(id);
                setSection('inicio');
              })
            }
          />
        )}

        {section === 'programacion' && (
          <ProgramacionSection
            schedule={schedule}
            contents={contents}
            channelLocalDate={status.channelLocalDate}
            timezone={status.channel.timezone}
            aiConfigured={status.aiConfigured}
            role={role}
            onRefresh={fetchAllData}
          />
        )}

        {section === 'en-vivo' && (
          <EnVivoSection
            status={status}
            rtmp={rtmp}
            busyAction={busyAction}
            onStartLive={() => runAction('start-live', async () => { await engineApi.startLive(); })}
            onStop={() => runAction('stop', async () => { await engineApi.stopEngine(); })}
            onRotateKey={() => runAction('rotate-key', async () => { await engineApi.rotateRtmpKey(); })}
            onToggleReturnToAuto={(enabled) =>
              handleSaveChannel({ returnToAutoAfterLive: enabled })
            }
          />
        )}

        {section === 'transmision' && (
          <TransmisionSection
            status={status}
            events={events}
            onRefreshEvents={fetchAllData}
          />
        )}

        {section === 'configuracion' && role === 'owner' && (
          <ConfiguracionSection
            status={status}
            channel={status.channel}
            contents={contents}
            schedule={schedule}
            firebaseUser={firebaseUser}
            engineBaseUrl={engineApi.getBaseUrl()}
            onSaveChannel={handleSaveChannel}
            onRefreshAll={fetchAllData}
            onConnectRemoteEngine={async (url, key) => {
              const prevUrl = engineApi.getBaseUrl();
              engineApi.setBaseUrl(url);
              engineApi.setCredential({ kind: 'key', value: key });
              try {
                await engineApi.loginSession().catch(() => {});
                await engineApi.getStatus();
                await fetchAllData();
              } catch (err) {
                engineApi.setBaseUrl(prevUrl);
                throw err;
              }
            }}
            onSignOutPanel={handleSignOutPanel}
          />
        )}
      </main>
    </div>
  );
}
