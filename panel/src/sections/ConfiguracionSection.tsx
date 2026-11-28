import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  Check,
  CloudUpload,
  Copy,
  Download,
  FileJson,
  KeyRound,
  Link2,
  LogOut,
  Rocket,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserCheck,
  UserX,
  Users,
  Volume2,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type {
  ChannelProfile,
  ClientAccessPublic,
  EngineStatusResponse,
  MediaItem,
  ScheduleBlock,
} from '../../../shared/types.ts';
import { engineApi } from '../lib/api.ts';
import { copyToClipboard } from '../lib/clipboard.ts';
import {
  isFirebaseConfigured,
  signInWithGoogleFirebase,
  signOutFirebase,
  syncBackupToFirestore,
} from '../lib/firebase.ts';

interface ConfiguracionSectionProps {
  status: EngineStatusResponse;
  channel: ChannelProfile;
  contents: MediaItem[];
  schedule: ScheduleBlock[];
  firebaseUser: User | null;
  engineBaseUrl: string;
  onSaveChannel: (patch: Partial<ChannelProfile>) => Promise<void>;
  onConnectRemoteEngine: (url: string, adminKey: string) => Promise<void>;
  onRefreshAll?: () => Promise<void>;
  onSignOutPanel: () => void;
}

function toDatetimeLocalValue(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatExpirationLabel(iso: string | null): string {
  if (!iso) return 'Sin vencimiento';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('es-ES', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function ConfiguracionSection({
  status,
  channel,
  contents,
  schedule,
  firebaseUser,
  engineBaseUrl,
  onSaveChannel,
  onConnectRemoteEngine,
  onRefreshAll,
  onSignOutPanel,
}: ConfiguracionSectionProps) {
  const [savingAudioNorm, setSavingAudioNorm] = useState(false);
  const [audioNormNotice, setAudioNormNotice] = useState<string | null>(null);
  const [audioNormError, setAudioNormError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  // Client Access Management State (Owner only)
  const [clientAccess, setClientAccess] = useState<ClientAccessPublic | null>(null);
  const [clientLoading, setClientLoading] = useState(true);
  const [clientUsername, setClientUsername] = useState('');
  const [clientPassword, setClientPassword] = useState('');
  const [clientExpiresLocal, setClientExpiresLocal] = useState('');
  const [clientPurgeOnExpire, setClientPurgeOnExpire] = useState(false);
  const [clientSaving, setClientSaving] = useState(false);
  const [clientToggling, setClientToggling] = useState(false);
  const [clientPurging, setClientPurging] = useState(false);
  const [confirmPurgeClient, setConfirmPurgeClient] = useState(false);
  const [clientNotice, setClientNotice] = useState<string | null>(null);
  const [clientError, setClientError] = useState<string | null>(null);

  // Session Security & JSON Backup State
  const [revokingScope, setRevokingScope] = useState<'client' | 'all' | null>(null);
  const [confirmRevokeAll, setConfirmRevokeAll] = useState(false);
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [securityNotice, setSecurityNotice] = useState<string | null>(null);
  const [securityError, setSecurityError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const loadClient = async () => {
      setClientLoading(true);
      try {
        const res = await engineApi.getClientAccess();
        if (!active) return;
        setClientAccess(res.clientAccess);
        setClientUsername(res.clientAccess?.username || '');
        setClientExpiresLocal(toDatetimeLocalValue(res.clientAccess?.expiresAt ?? null));
        setClientPurgeOnExpire(Boolean(res.clientAccess?.purgeOnExpire));
      } catch (err) {
        if (!active) return;
        setClientError(
          err instanceof Error ? err.message : 'No se pudo consultar el acceso de cliente.'
        );
      } finally {
        if (active) setClientLoading(false);
      }
    };
    void loadClient();
    return () => {
      active = false;
    };
  }, []);

  const applyExpiryPreset = (hoursFromNow: number | null, resetPurge: boolean) => {
    if (hoursFromNow === null) {
      setClientExpiresLocal('');
    } else {
      const target = new Date(Date.now() + hoursFromNow * 3600 * 1000);
      setClientExpiresLocal(toDatetimeLocalValue(target.toISOString()));
    }
    if (resetPurge) {
      setClientPurgeOnExpire(false);
    }
  };

  const handleSaveClientAccess = async (e: FormEvent) => {
    e.preventDefault();
    setClientError(null);
    setClientNotice(null);
    const trimmedUser = clientUsername.trim();
    if (trimmedUser.length < 3) {
      setClientError('El usuario del cliente debe tener al menos 3 caracteres.');
      return;
    }
    if (!clientAccess?.configured && clientPassword.length < 6) {
      setClientError('Define una contraseña de al menos 6 caracteres para el cliente.');
      return;
    }
    if (clientPassword.length > 0 && clientPassword.length < 6) {
      setClientError('La nueva contraseña del cliente debe tener al menos 6 caracteres.');
      return;
    }
    let expiresAtIso: string | null = null;
    if (clientExpiresLocal.trim()) {
      const parsed = new Date(clientExpiresLocal);
      if (Number.isNaN(parsed.getTime())) {
        setClientError('La fecha de vencimiento no es válida.');
        return;
      }
      expiresAtIso = parsed.toISOString();
    }
    setClientSaving(true);
    try {
      const res = await engineApi.saveClientAccess({
        username: trimmedUser,
        password: clientPassword.length > 0 ? clientPassword : undefined,
        expiresAt: expiresAtIso,
        purgeOnExpire: expiresAtIso ? clientPurgeOnExpire : false,
      });
      setClientAccess(res.clientAccess);
      setClientUsername(res.clientAccess.username);
      setClientPassword('');
      setClientExpiresLocal(toDatetimeLocalValue(res.clientAccess.expiresAt));
      setClientPurgeOnExpire(Boolean(res.clientAccess.purgeOnExpire));
      setClientNotice(
        res.clientAccess.enabled
          ? 'Credenciales de cliente guardadas. El acceso del cliente está HABILITADO.'
          : 'Credenciales de cliente actualizadas (el acceso permanece suspendido hasta que lo habilites).'
      );
      await onRefreshAll?.();
    } catch (err) {
      setClientError(
        err instanceof Error ? err.message : 'No se pudieron guardar las credenciales del cliente.'
      );
    } finally {
      setClientSaving(false);
    }
  };

  const handleToggleClientEnabled = async () => {
    if (!clientAccess?.configured) return;
    const nextEnabled = !clientAccess.enabled;
    setClientError(null);
    setClientNotice(null);
    setClientToggling(true);
    try {
      const res = await engineApi.toggleClientAccess(nextEnabled);
      setClientAccess(res.clientAccess);
      setClientNotice(
        nextEnabled
          ? 'Acceso de cliente habilitado. Ya puede iniciar sesión y retomar su canal.'
          : 'Acceso de cliente suspendido: sesiones cerradas y emisión FFmpeg detenida. Todos sus videos, lista, parrilla y logotipo siguen intactos.'
      );
      await onRefreshAll?.();
    } catch (err) {
      setClientError(
        err instanceof Error ? err.message : 'No se pudo cambiar el estado del cliente.'
      );
    } finally {
      setClientToggling(false);
    }
  };

  const handlePurgeClient = async () => {
    setClientError(null);
    setClientNotice(null);
    setClientPurging(true);
    try {
      const res = await engineApi.purgeClientAccess();
      setClientAccess(res.clientAccess);
      setClientUsername('');
      setClientPassword('');
      setClientExpiresLocal('');
      setClientPurgeOnExpire(false);
      setConfirmPurgeClient(false);
      setClientNotice(
        'Cliente eliminado y canal limpiado por completo: videos físicos borrados, lista/parrilla/cintillo limpiados, clave RTMP rotada y sesiones revocadas.'
      );
      await onRefreshAll?.();
    } catch (err) {
      setClientError(
        err instanceof Error ? err.message : 'No se pudo purgar el cliente y sus videos.'
      );
    } finally {
      setClientPurging(false);
    }
  };

  const handleRevokeSessions = async (scope: 'client' | 'all') => {
    setSecurityError(null);
    setSecurityNotice(null);
    setRevokingScope(scope);
    try {
      await engineApi.revokeSessions(scope);
      setConfirmRevokeAll(false);
      if (scope === 'all') {
        setSecurityNotice(
          'Todas las sesiones (Propietario y Cliente) fueron revocadas sin detener FFmpeg.'
        );
        onSignOutPanel();
        return;
      }
      setSecurityNotice(
        'Todas las sesiones abiertas del cliente fueron cerradas al instante sin detener la transmisión.'
      );
    } catch (err) {
      setSecurityError(
        err instanceof Error ? err.message : 'No se pudieron revocar las sesiones.'
      );
    } finally {
      setRevokingScope(null);
    }
  };

  const handleDownloadJsonBackup = async () => {
    setSecurityError(null);
    setSecurityNotice(null);
    setDownloadingBackup(true);
    try {
      const backup = await engineApi.downloadBackup();
      const jsonText = JSON.stringify(backup, null, 2);
      const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      link.href = blobUrl;
      link.download = `mi-canal-tv-respaldo-${stamp}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
      setSecurityNotice(
        'Respaldo JSON descargado (incluye configuración, contenidos y programación; sin contraseñas ni claves privadas).'
      );
    } catch (err) {
      setSecurityError(
        err instanceof Error ? err.message : 'No se pudo descargar el respaldo JSON.'
      );
    } finally {
      setDownloadingBackup(false);
    }
  };

  // 1-Click 24/7 Auto-Installer State
  const [platform, setPlatform] = useState<'linux' | 'windows'>('linux');
  const [cloudflareToken, setCloudflareToken] = useState('');
  const [customDomain, setCustomDomain] = useState('');
  const [generatingInstaller, setGeneratingInstaller] = useState(false);
  const [installerError, setInstallerError] = useState<string | null>(null);
  const [installerResult, setInstallerResult] = useState<{
    filename: string;
    adminKey: string;
    runCommand: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Remote 24/7 Engine Connector State
  const [remoteUrl, setRemoteUrl] = useState(engineBaseUrl);
  const [remoteKey, setRemoteKey] = useState('');
  const [connectingRemote, setConnectingRemote] = useState(false);
  const [remoteNotice, setRemoteNotice] = useState<string | null>(null);
  const [remoteError, setRemoteError] = useState<string | null>(null);

  const copyText = async (key: string, value: string) => {
    const ok = await copyToClipboard(value);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 2000);
    }
  };

  const handleGenerateInstaller = async (e: FormEvent) => {
    e.preventDefault();
    setInstallerError(null);
    setGeneratingInstaller(true);
    try {
      const res = await engineApi.generateAutoInstaller({
        platform,
        cloudflareToken: cloudflareToken.trim() || undefined,
        customDomain: customDomain.trim() || undefined,
      });

      // Trigger real file download automatically (delay revokeObjectURL for mobile browsers)
      const blob = new Blob([res.scriptContent], { type: 'text/plain;charset=utf-8' });
      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = res.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);

      setInstallerResult({
        filename: res.filename,
        adminKey: res.adminKey,
        runCommand: res.runCommand,
      });
      setRemoteKey(res.adminKey);
    } catch (err) {
      setInstallerError(
        err instanceof Error ? err.message : 'No se pudo generar el instalador automático.'
      );
    } finally {
      setGeneratingInstaller(false);
    }
  };

  const handleConnectRemote = async (e: FormEvent) => {
    e.preventDefault();
    setRemoteError(null);
    setRemoteNotice(null);
    if (!remoteUrl.trim() || !remoteKey.trim()) {
      setRemoteError('Pega la URL HTTPS y la Clave Administrador que mostró el instalador.');
      return;
    }
    setConnectingRemote(true);
    try {
      await onConnectRemoteEngine(remoteUrl.trim(), remoteKey.trim());
      setRemoteNotice('Conectado correctamente a tu motor 24/7.');
    } catch (err) {
      setRemoteError(
        err instanceof Error ? err.message : 'No se pudo conectar al motor 24/7.'
      );
    } finally {
      setConnectingRemote(false);
    }
  };

  const handleGoogleConnect = async () => {
    setSyncError(null);
    setSyncMessage(null);
    try {
      await signInWithGoogleFirebase();
      setSyncMessage('Cuenta de Google vinculada para respaldo privado en Cloud Firestore.');
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'No se pudo iniciar sesión con Google.');
    }
  };

  const handleBackupNow = async () => {
    setSyncError(null);
    setSyncMessage(null);
    setSyncing(true);
    try {
      const res = await syncBackupToFirestore({ channel, contents, schedule });
      setSyncMessage(
        `Respaldo completado en Firestore: canal, ${res.syncedContents} contenido(s) y ${res.syncedSchedule} bloque(s) de programación.`
      );
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'No se pudo completar el respaldo.');
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h2 className="text-xl font-extrabold text-white">Configuración</h2>
        <p className="text-sm text-[#94A3B8] mt-1">
          Ajustes del motor FFmpeg, instalador automático 24/7, conexión a tu servidor persistente y respaldo privado.
        </p>
      </div>

      {/* FFmpeg Engine Audio Normalization Switch */}
      <section className="bg-[#111620] border border-[#222B3B] rounded-xl p-5 sm:p-6 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-bold text-white">
              <Volume2 className="w-4 h-4 text-[#10B981]" />
              <h3>Normalización automática de audio en FFmpeg</h3>
            </div>
            <p className="text-xs text-[#94A3B8] leading-relaxed">
              Aplica normalización dinámica de bajo consumo de CPU (<code className="text-[#CBD5E1]">dynaudnorm</code>) en la cadena de audio del motor para que todos tus videos MP4 y transmisiones suenen al mismo volumen parejo.
            </p>
          </div>

          <button
            type="button"
            disabled={savingAudioNorm}
            onClick={async () => {
              const nextVal = !(channel.audioNormalizationEnabled ?? channel.audioNormalization);
              setSavingAudioNorm(true);
              setAudioNormNotice(null);
              setAudioNormError(null);
              try {
                await onSaveChannel({
                  audioNormalization: nextVal,
                  audioNormalizationEnabled: nextVal,
                });
                setAudioNormNotice(
                  nextVal
                    ? 'Normalización de audio activada y guardada en engine-state.json.'
                    : 'Normalización de audio desactivada y guardada en engine-state.json.'
                );
                window.setTimeout(() => setAudioNormNotice(null), 3500);
              } catch (err) {
                setAudioNormError(
                  err instanceof Error
                    ? err.message
                    : 'No se pudo guardar el ajuste de normalización de audio.'
                );
              } finally {
                setSavingAudioNorm(false);
              }
            }}
            className={`min-h-[44px] px-4 rounded-xl text-xs font-bold shrink-0 transition-colors cursor-pointer disabled:opacity-50 ${
              (channel.audioNormalizationEnabled ?? channel.audioNormalization)
                ? 'bg-[#10B981] hover:bg-[#059669] text-[#04130D]'
                : 'bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-[#CBD5E1]'
            }`}
          >
            {savingAudioNorm
              ? 'Guardando...'
              : (channel.audioNormalizationEnabled ?? channel.audioNormalization)
                ? 'Activada (Recomendado)'
                : 'Desactivada'}
          </button>
        </div>

        {audioNormError && (
          <p role="alert" className="text-xs text-[#FDA4AF] font-medium">
            {audioNormError}
          </p>
        )}

        {audioNormNotice && (
          <p className="text-xs text-[#6EE7B7] font-medium">{audioNormNotice}</p>
        )}
      </section>

      {/* Client Access Management Card (Owner only) */}
      <section className="bg-[#111620] border border-[#222B3B] rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Users className="w-4 h-4 text-[#38BDF8]" />
            <h3>Acceso de Cliente (Rol restringido)</h3>
          </div>
          {!clientLoading && (
            <span
              className={`px-2.5 py-1 rounded-md text-[11px] font-bold uppercase tracking-wider border ${
                !clientAccess?.configured
                  ? 'bg-[#1A2232] text-[#94A3B8] border-[#2B374D]'
                  : clientAccess.expired
                    ? 'bg-[#F59E0B]/15 text-[#FDE68A] border-[#F59E0B]/40'
                    : clientAccess.enabled
                      ? 'bg-[#10B981]/15 text-[#6EE7B7] border-[#10B981]/40'
                      : 'bg-[#E11D48]/15 text-[#FDA4AF] border-[#E11D48]/40'
              }`}
            >
              {!clientAccess?.configured
                ? 'Sin configurar'
                : clientAccess.expired
                  ? 'Vencido'
                  : clientAccess.enabled
                    ? 'Habilitado'
                    : 'Suspendido'}
            </span>
          )}
        </div>

        <p className="text-xs text-[#94A3B8] leading-relaxed">
          Crea credenciales privadas para el cliente de este canal. El cliente podrá subir videos, organizar la programación, controlar el cintillo y transmitir por OBS, pero <strong className="text-white">no podrá ver Configuración, monitoreo del servidor, IA ni parámetros técnicos</strong>. La contraseña se cifra en el servidor con <code className="text-[#CBD5E1]">scrypt</code> + salt aleatorio y nunca se expone al navegador.
        </p>

        {clientError && (
          <div role="alert" className="rounded-lg bg-[#E11D48]/10 border border-[#E11D48]/40 px-4 py-3 text-xs text-[#FDA4AF]">
            {clientError}
          </div>
        )}

        {clientNotice && (
          <div className="rounded-lg bg-[#10B981]/10 border border-[#10B981]/35 px-4 py-3 text-xs text-[#6EE7B7] flex items-center gap-2">
            <Check className="w-4 h-4 shrink-0" />
            <span>{clientNotice}</span>
          </div>
        )}

        <form onSubmit={handleSaveClientAccess} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="client-username" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                Usuario del cliente
              </label>
              <input
                id="client-username"
                type="text"
                autoComplete="off"
                required
                minLength={3}
                maxLength={64}
                value={clientUsername}
                onChange={(e) => setClientUsername(e.target.value)}
                placeholder="Ej: canal_norte"
                className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#38BDF8] focus:outline-none px-3.5 text-sm text-white placeholder:text-[#475569]"
              />
            </div>

            <div>
              <label htmlFor="client-password" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                {clientAccess?.configured ? 'Nueva contraseña (opcional)' : 'Contraseña del cliente'}
              </label>
              <input
                id="client-password"
                type="password"
                autoComplete="new-password"
                required={!clientAccess?.configured}
                minLength={6}
                maxLength={128}
                value={clientPassword}
                onChange={(e) => setClientPassword(e.target.value)}
                placeholder={
                  clientAccess?.configured
                    ? 'Déjalo vacío para conservar la actual'
                    : 'Mínimo 6 caracteres'
                }
                className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#38BDF8] focus:outline-none px-3.5 text-sm text-white placeholder:text-[#475569]"
              />
            </div>
          </div>

          {/* Expiration Presets + Date Picker */}
          <div className="rounded-lg bg-[#0A0D12] border border-[#1E2636] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <CalendarClock className="w-4 h-4 text-[#38BDF8]" />
                <span>Fecha de vencimiento automático (opcional)</span>
              </div>
              {clientAccess?.expiresAt && (
                <span className="text-[11px] font-mono-tabular text-[#94A3B8]">
                  Actual: {formatExpirationLabel(clientAccess.expiresAt)}
                </span>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => applyExpiryPreset(null, true)}
                className="min-h-[34px] px-3 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-xs font-semibold text-[#CBD5E1] cursor-pointer"
              >
                Sin vencimiento
              </button>
              <button
                type="button"
                onClick={() => applyExpiryPreset(24, false)}
                className="min-h-[34px] px-3 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-xs font-semibold text-[#FDE68A] cursor-pointer"
              >
                +24 h
              </button>
              <button
                type="button"
                onClick={() => applyExpiryPreset(48, false)}
                className="min-h-[34px] px-3 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-xs font-semibold text-[#FDE68A] cursor-pointer"
              >
                +48 h
              </button>
              <button
                type="button"
                onClick={() => applyExpiryPreset(24 * 7, true)}
                className="min-h-[34px] px-3 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-xs font-semibold text-[#7DD3FC] cursor-pointer"
              >
                +7 días
              </button>
              <button
                type="button"
                onClick={() => applyExpiryPreset(24 * 30, true)}
                className="min-h-[34px] px-3 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-xs font-semibold text-[#6EE7B7] cursor-pointer"
              >
                +30 días
              </button>
            </div>

            <input
              type="datetime-local"
              value={clientExpiresLocal}
              onChange={(e) => {
                setClientExpiresLocal(e.target.value);
                if (!e.target.value) setClientPurgeOnExpire(false);
              }}
              className="w-full sm:w-auto min-h-[42px] rounded-lg bg-[#111620] border border-[#263042] focus:border-[#38BDF8] focus:outline-none px-3.5 text-xs font-mono-tabular text-white"
            />

            <label className="flex items-start gap-2.5 pt-1 text-xs text-[#CBD5E1] cursor-pointer">
              <input
                type="checkbox"
                disabled={!clientExpiresLocal}
                checked={clientPurgeOnExpire && Boolean(clientExpiresLocal)}
                onChange={(e) => setClientPurgeOnExpire(e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-[#E11D48] disabled:opacity-40"
              />
              <span className={!clientExpiresLocal ? 'opacity-50' : ''}>
                <strong className="text-white block">
                  Al vencer la fecha, borrar automáticamente todo lo que subió
                </strong>
                <span className="text-[#94A3B8]">
                  Desactivada por defecto (se desmarca automáticamente al elegir +7 días, +30 días o Sin vencimiento para proteger a clientes mensuales). Úsala solo en demos temporales de 24 h / 48 h.
                </span>
              </span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={clientSaving}
              className="min-h-[44px] px-5 rounded-xl bg-[#38BDF8] hover:bg-[#0EA5E9] disabled:opacity-50 text-[#05121B] text-xs font-bold inline-flex items-center gap-2 transition-colors cursor-pointer"
            >
              <KeyRound className="w-4 h-4" />
              {clientSaving ? 'Guardando...' : 'Guardar credenciales'}
            </button>

            {clientAccess?.configured && (
              <button
                type="button"
                disabled={clientToggling}
                onClick={() => void handleToggleClientEnabled()}
                className={`min-h-[44px] px-4 rounded-xl text-xs font-bold inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-50 ${
                  clientAccess.enabled
                    ? 'bg-[#F59E0B]/15 hover:bg-[#F59E0B]/25 border border-[#F59E0B]/45 text-[#FDE68A]'
                    : 'bg-[#10B981] hover:bg-[#059669] text-[#04130D]'
                }`}
              >
                {clientAccess.enabled ? (
                  <>
                    <UserX className="w-4 h-4" />
                    {clientToggling ? 'Suspendiendo...' : 'Suspender acceso de cliente'}
                  </>
                ) : (
                  <>
                    <UserCheck className="w-4 h-4" />
                    {clientToggling ? 'Habilitando...' : 'Habilitar acceso de cliente'}
                  </>
                )}
              </button>
            )}
          </div>
        </form>

        {clientAccess?.configured && (
          <div className="pt-4 border-t border-[#1E2636] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-[#94A3B8] space-y-0.5">
              <strong className="text-[#FDA4AF] flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" />
                Limpieza definitiva al terminar un contrato o demo
              </strong>
              <span>
                Detiene FFmpeg, borra físicamente todos los videos subidos, limpia la lista/parrilla/cintillo, rota la clave RTMP y elimina el acceso del cliente.
              </span>
            </div>

            {confirmPurgeClient ? (
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={clientPurging}
                  onClick={() => void handlePurgeClient()}
                  className="min-h-[40px] px-4 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] disabled:opacity-50 text-xs font-bold text-white cursor-pointer"
                >
                  {clientPurging ? 'Borrando todo...' : 'Sí, borrar todo'}
                </button>
                <button
                  type="button"
                  disabled={clientPurging}
                  onClick={() => setConfirmPurgeClient(false)}
                  className="min-h-[40px] px-3 rounded-lg bg-[#1A2232] border border-[#2B374D] text-xs font-medium text-[#CBD5E1] cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmPurgeClient(true)}
                className="min-h-[40px] px-4 rounded-lg bg-[#1A2232] hover:bg-[#3A1923] border border-[#E11D48]/40 text-xs font-bold text-[#FDA4AF] inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Borrar cliente y todos sus videos
              </button>
            )}
          </div>
        )}
      </section>

      {/* Session Security & JSON Backup Card */}
      <section className="bg-[#111620] border border-[#222B3B] rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-2 text-sm font-bold text-white">
          <ShieldAlert className="w-4 h-4 text-[#F59E0B]" />
          <h3>Seguridad de sesiones y Respaldo</h3>
        </div>
        <p className="text-xs text-[#94A3B8] leading-relaxed">
          Revoca cookies de sesión activas en todos los dispositivos (sin interrumpir la señal FFmpeg 24/7) o descarga una copia de seguridad limpia en formato JSON sin contraseñas ni claves secretas.
        </p>

        {securityError && (
          <div role="alert" className="rounded-lg bg-[#E11D48]/10 border border-[#E11D48]/40 px-4 py-3 text-xs text-[#FDA4AF]">
            {securityError}
          </div>
        )}

        {securityNotice && (
          <div className="rounded-lg bg-[#10B981]/10 border border-[#10B981]/35 px-4 py-3 text-xs text-[#6EE7B7] flex items-center gap-2">
            <Check className="w-4 h-4 shrink-0" />
            <span>{securityNotice}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={revokingScope !== null}
            onClick={() => void handleRevokeSessions('client')}
            className="min-h-[44px] px-4 rounded-xl bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] disabled:opacity-50 text-xs font-semibold text-white inline-flex items-center gap-2 cursor-pointer"
          >
            <UserX className="w-4 h-4 text-[#F59E0B]" />
            {revokingScope === 'client' ? 'Cerrando...' : 'Cerrar sesiones del cliente'}
          </button>

          {confirmRevokeAll ? (
            <div className="inline-flex items-center gap-2">
              <button
                type="button"
                disabled={revokingScope !== null}
                onClick={() => void handleRevokeSessions('all')}
                className="min-h-[44px] px-4 rounded-xl bg-[#E11D48] hover:bg-[#BE123C] disabled:opacity-50 text-xs font-bold text-white cursor-pointer"
              >
                {revokingScope === 'all' ? 'Revocando...' : 'Confirmar cierre total'}
              </button>
              <button
                type="button"
                disabled={revokingScope !== null}
                onClick={() => setConfirmRevokeAll(false)}
                className="min-h-[44px] px-3 rounded-xl bg-[#1A2232] border border-[#2B374D] text-xs font-medium text-[#CBD5E1] cursor-pointer"
              >
                Cancelar
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={revokingScope !== null}
              onClick={() => setConfirmRevokeAll(true)}
              className="min-h-[44px] px-4 rounded-xl bg-[#1A2232] hover:bg-[#3A1923] border border-[#E11D48]/40 disabled:opacity-50 text-xs font-semibold text-[#FDA4AF] inline-flex items-center gap-2 cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              Cerrar TODAS las sesiones
            </button>
          )}

          <button
            type="button"
            disabled={downloadingBackup}
            onClick={() => void handleDownloadJsonBackup()}
            className="min-h-[44px] px-4 rounded-xl bg-[#10B981]/15 hover:bg-[#10B981]/25 border border-[#10B981]/40 disabled:opacity-50 text-xs font-bold text-[#6EE7B7] inline-flex items-center gap-2 cursor-pointer"
          >
            <FileJson className="w-4 h-4" />
            {downloadingBackup ? 'Generando...' : 'Descargar respaldo (.json)'}
          </button>
        </div>
      </section>

      {/* 1-Click Automated 24/7 Installer */}
      <section className="bg-[#111620] border border-[#222B3B] rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-2 text-sm font-bold text-white">
          <Rocket className="w-4 h-4 text-[#E11D48]" />
          <h3>Activador automático 24/7 (sin configuración manual)</h3>
        </div>
        <p className="text-xs text-[#94A3B8] leading-relaxed">
          La vista previa de desarrollo se apaga cuando no se usa. Con este botón descargas un único instalador listo que instala Docker, empaqueta tu motor FFmpeg, activa el reinicio automático 24/7 y abre un túnel HTTPS gratis automáticamente en tu PC o en un servidor gratuito de Oracle Cloud.
        </p>

        {installerError && (
          <div role="alert" className="rounded-lg bg-[#E11D48]/10 border border-[#E11D48]/40 px-4 py-3 text-xs text-[#FDA4AF]">
            {installerError}
          </div>
        )}

        <form onSubmit={handleGenerateInstaller} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setPlatform('linux')}
              className={`min-h-[48px] px-4 rounded-xl border text-left transition-colors cursor-pointer ${
                platform === 'linux'
                  ? 'bg-[#E11D48]/15 border-[#E11D48] text-white'
                  : 'bg-[#0A0D12] border-[#263042] text-[#CBD5E1] hover:border-[#3A4760]'
              }`}
            >
              <strong className="block text-sm font-bold">Linux / Oracle Cloud / Raspberry Pi / Mac</strong>
              <span className="text-[11px] text-[#94A3B8]">Descarga instalar-mi-canal-tv.sh</span>
            </button>

            <button
              type="button"
              onClick={() => setPlatform('windows')}
              className={`min-h-[48px] px-4 rounded-xl border text-left transition-colors cursor-pointer ${
                platform === 'windows'
                  ? 'bg-[#E11D48]/15 border-[#E11D48] text-white'
                  : 'bg-[#0A0D12] border-[#263042] text-[#CBD5E1] hover:border-[#3A4760]'
              }`}
            >
              <strong className="block text-sm font-bold">PC con Windows 10 / 11</strong>
              <span className="text-[11px] text-[#94A3B8]">Descarga instalar-mi-canal-tv.ps1</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="cf-token" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                Token Cloudflare Tunnel (opcional)
              </label>
              <input
                id="cf-token"
                type="password"
                value={cloudflareToken}
                onChange={(e) => setCloudflareToken(e.target.value)}
                placeholder="Déjalo vacío para túnel HTTPS automático gratis"
                className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#38BDF8] focus:outline-none px-3.5 text-xs font-mono-tabular text-white placeholder:text-[#475569]"
              />
            </div>

            <div>
              <label htmlFor="cf-domain" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                Dominio propio HTTPS (opcional)
              </label>
              <input
                id="cf-domain"
                type="url"
                value={customDomain}
                onChange={(e) => setCustomDomain(e.target.value)}
                placeholder="https://tv.midominio.com"
                className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#38BDF8] focus:outline-none px-3.5 text-xs font-mono-tabular text-white placeholder:text-[#475569]"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={generatingInstaller}
            className="min-h-[48px] px-5 rounded-xl bg-[#E11D48] hover:bg-[#BE123C] disabled:opacity-50 text-sm font-bold text-white inline-flex items-center gap-2 transition-colors cursor-pointer"
          >
            <Download className="w-4 h-4" />
            {generatingInstaller
              ? 'Empaquetando motor 24/7...'
              : 'Descargar instalador automático 24/7'}
          </button>
        </form>

        {installerResult && (
          <div className="rounded-lg bg-[#10B981]/10 border border-[#10B981]/35 p-4 space-y-3 text-xs">
            <div className="font-bold text-white flex items-center gap-2">
              <Check className="w-4 h-4 text-[#10B981]" />
              Archivo descargado: {installerResult.filename}
            </div>
            <p className="text-[#A7F3D0]">
              Ejecuta este único comando en la carpeta de descargas de tu PC o servidor y espera a que muestre tu dirección HTTPS 24/7:
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 min-w-0 truncate rounded-lg bg-[#0A0D12] border border-[#1E2636] px-3 py-2 text-xs text-white">
                {installerResult.runCommand}
              </code>
              <button
                type="button"
                onClick={() => void copyText('cmd', installerResult.runCommand)}
                className="min-h-[38px] px-3 rounded-lg bg-[#1A2232] text-white font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
              >
                {copiedKey === 'cmd' ? <Check className="w-3.5 h-3.5 text-[#10B981]" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedKey === 'cmd' ? 'Copiado' : 'Copiar'}
              </button>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[#94A3B8] shrink-0">Clave generada:</span>
              <code className="flex-1 min-w-0 truncate rounded-lg bg-[#0A0D12] border border-[#1E2636] px-3 py-1.5 text-xs text-[#FDE68A]">
                {installerResult.adminKey}
              </code>
              <button
                type="button"
                onClick={() => void copyText('adminKey', installerResult.adminKey)}
                className="min-h-[36px] px-3 rounded-lg bg-[#1A2232] text-white font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
              >
                {copiedKey === 'adminKey' ? <Check className="w-3.5 h-3.5 text-[#10B981]" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedKey === 'adminKey' ? 'Copiado' : 'Copiar'}
              </button>
            </div>
          </div>
        )}

        {/* Connect Panel to Remote 24/7 Engine */}
        <form onSubmit={handleConnectRemote} className="pt-4 border-t border-[#1E2636] space-y-3">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#94A3B8]">
            <Link2 className="w-3.5 h-3.5 text-[#38BDF8]" />
            <span>Conectar este panel a tu motor 24/7</span>
          </div>

          {remoteError && (
            <div role="alert" className="rounded-lg bg-[#E11D48]/10 border border-[#E11D48]/40 px-3 py-2 text-xs text-[#FDA4AF]">
              {remoteError}
            </div>
          )}
          {remoteNotice && (
            <div className="rounded-lg bg-[#10B981]/10 border border-[#10B981]/35 px-3 py-2 text-xs text-[#6EE7B7]">
              {remoteNotice}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              type="url"
              value={remoteUrl}
              onChange={(e) => setRemoteUrl(e.target.value)}
              placeholder="URL HTTPS que mostró el instalador"
              className="min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] px-3.5 text-xs font-mono-tabular text-white placeholder:text-[#475569]"
            />
            <input
              type="password"
              value={remoteKey}
              onChange={(e) => setRemoteKey(e.target.value)}
              placeholder="Clave Administrador del motor 24/7"
              className="min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] px-3.5 text-xs font-mono-tabular text-white placeholder:text-[#475569]"
            />
          </div>

          <button
            type="submit"
            disabled={connectingRemote}
            className="min-h-[44px] px-4 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] disabled:opacity-50 text-xs font-bold text-white cursor-pointer"
          >
            {connectingRemote ? 'Conectando...' : 'Conectar motor 24/7 ahora'}
          </button>
        </form>
      </section>

      {/* Engine Connection Overview */}
      <section className="bg-[#111620] border border-[#222B3B] rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-2 text-sm font-bold text-white">
          <Server className="w-4 h-4 text-[#38BDF8]" />
          <h3>Motor de transmisión conectado</h3>
        </div>

        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
          <div className="rounded-lg bg-[#0A0D12] border border-[#1E2636] p-3.5">
            <dt className="text-xs text-[#64748B]">Dirección pública detectada</dt>
            <dd className="font-mono-tabular text-xs text-white mt-1 break-all">
              {engineBaseUrl || status.publicBaseUrl}
            </dd>
          </div>
          <div className="rounded-lg bg-[#0A0D12] border border-[#1E2636] p-3.5">
            <dt className="text-xs text-[#64748B]">Modo de protección administrativa</dt>
            <dd className="text-xs text-white font-semibold mt-1">
              {status.authMode === 'env'
                ? 'ADMIN_API_KEY en variables del servidor'
                : status.authMode === 'claimed'
                  ? 'Clave privada cifrada en el servidor'
                  : 'Pendiente de registro inicial'}
            </dd>
          </div>
          <div className="rounded-lg bg-[#0A0D12] border border-[#1E2636] p-3.5">
            <dt className="text-xs text-[#64748B]">Subida directa de archivos</dt>
            <dd className="text-xs text-white font-semibold mt-1">
              {status.allowFileUploads
                ? 'Habilitada en almacenamiento local del motor'
                : 'Deshabilitada (solo enlaces MP4 / M3U8)'}
            </dd>
          </div>
          <div className="rounded-lg bg-[#0A0D12] border border-[#1E2636] p-3.5">
            <dt className="text-xs text-[#64748B] flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[#F59E0B]" />
              Asistente Gemini IA
            </dt>
            <dd className="text-xs text-white font-semibold mt-1">
              {status.aiConfigured
                ? 'Activo en servidor (gemini-2.5-flash)'
                : 'Inactivo (define GEMINI_API_KEY en el servidor)'}
            </dd>
          </div>
        </dl>
      </section>

      {/* Cloud Firestore Spark Free Backup */}
      <section className="bg-[#111620] border border-[#222B3B] rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-2 text-sm font-bold text-white">
          <CloudUpload className="w-4 h-4 text-[#10B981]" />
          <h3>Respaldo en Cloud Firestore (Plan Spark gratuito)</h3>
        </div>
        <p className="text-xs text-[#94A3B8] leading-relaxed">
          Guarda únicamente la configuración de tu canal, tu lista de enlaces/metadatos y tus horarios programados. Nunca almacena ni distribuye segmentos de video HLS.
        </p>

        {syncError && (
          <div role="alert" className="rounded-lg bg-[#E11D48]/10 border border-[#E11D48]/40 px-4 py-3 text-xs text-[#FDA4AF]">
            {syncError}
          </div>
        )}

        {syncMessage && (
          <div className="rounded-lg bg-[#10B981]/10 border border-[#10B981]/35 px-4 py-3 text-xs text-[#6EE7B7] flex items-center gap-2">
            <Check className="w-4 h-4 shrink-0" />
            <span>{syncMessage}</span>
          </div>
        )}

        {isFirebaseConfigured() ? (
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            {firebaseUser ? (
              <>
                <div className="text-xs text-[#CBD5E1] flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#10B981]" />
                  <span>
                    Sesión Google activa: <strong className="text-white">{firebaseUser.email}</strong>
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={syncing}
                    onClick={() => void handleBackupNow()}
                    className="min-h-[44px] px-4 rounded-lg bg-[#10B981] hover:bg-[#059669] disabled:opacity-50 text-[#04130D] text-xs font-bold inline-flex items-center gap-2 cursor-pointer"
                  >
                    <CloudUpload className="w-4 h-4" />
                    {syncing ? 'Respaldando...' : 'Respaldar ahora en Firestore'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void signOutFirebase()}
                    className="min-h-[44px] px-3.5 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-xs font-medium text-[#CBD5E1] cursor-pointer"
                  >
                    Desvincular Google
                  </button>
                </div>
              </>
            ) : (
              <button
                type="button"
                onClick={() => void handleGoogleConnect()}
                className="min-h-[44px] px-4 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-xs font-semibold text-white inline-flex items-center gap-2 cursor-pointer"
              >
                <ShieldCheck className="w-4 h-4 text-[#10B981]" />
                Vincular cuenta Google para respaldo Spark
              </button>
            )}
          </div>
        ) : (
          <p className="text-xs text-[#64748B]">
            Firebase no está configurado en este despliegue.
          </p>
        )}
      </section>

      <div className="pt-2">
        <button
          type="button"
          onClick={onSignOutPanel}
          className="min-h-[44px] px-5 rounded-xl bg-[#1A2232] hover:bg-[#3A1923] border border-[#2B374D] text-sm font-semibold text-[#FDA4AF] inline-flex items-center gap-2 transition-colors cursor-pointer"
        >
          <LogOut className="w-4 h-4" />
          Cerrar sesión del panel
        </button>
      </div>
    </div>
  );
}
