import { useState, type FormEvent } from 'react';
import {
  Check,
  CloudUpload,
  Copy,
  Download,
  Link2,
  LogOut,
  Rocket,
  Server,
  ShieldCheck,
  Sparkles,
  Volume2,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type {
  ChannelProfile,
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
  onSignOutPanel: () => void;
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
  onSignOutPanel,
}: ConfiguracionSectionProps) {
  const [savingAudioNorm, setSavingAudioNorm] = useState(false);
  const [audioNormNotice, setAudioNormNotice] = useState<string | null>(null);
  const [audioNormError, setAudioNormError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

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
              const nextVal = !channel.audioNormalization;
              setSavingAudioNorm(true);
              setAudioNormNotice(null);
              setAudioNormError(null);
              try {
                await onSaveChannel({ audioNormalization: nextVal });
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
              channel.audioNormalization
                ? 'bg-[#10B981] hover:bg-[#059669] text-[#04130D]'
                : 'bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-[#CBD5E1]'
            }`}
          >
            {savingAudioNorm
              ? 'Guardando...'
              : channel.audioNormalization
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
