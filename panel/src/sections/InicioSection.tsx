import { useEffect, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  MessageSquareText,
  Play,
  Radio,
  SkipForward,
  Square,
  Tv,
  AlertCircle,
} from 'lucide-react';
import type { ChannelProfile, EngineStatusResponse } from '../../../shared/types.ts';
import { HlsPreviewPlayer } from '../components/HlsPreviewPlayer.tsx';
import { copyToClipboard } from '../lib/clipboard.ts';

interface InicioSectionProps {
  status: EngineStatusResponse;
  busyAction: string | null;
  onStartAuto: () => Promise<void>;
  onStartLive: () => Promise<void>;
  onStop: () => Promise<void>;
  onNext: () => Promise<void>;
  onSaveChannel: (patch: Partial<ChannelProfile>) => Promise<void>;
  onYouTubeEnded: (mediaId: string) => void;
  onYouTubeDuration: (mediaId: string, durationSec: number) => void;
  onGoToSection: (section: 'contenidos' | 'en-vivo' | 'transmision') => void;
}

function formatPhaseLabel(phase: EngineStatusResponse['phase']): string {
  switch (phase) {
    case 'iniciando':
      return 'Iniciando FFmpeg';
    case 'esperando_rtmp':
      return 'Esperando señal OBS / RTMP';
    case 'en_vivo':
      return 'En vivo (RTMP)';
    case 'activo':
      return 'Emitiendo señal HLS';
    case 'error':
      return 'Error del motor';
    default:
      return 'Detenido';
  }
}

export function InicioSection({
  status,
  busyAction,
  onStartAuto,
  onStartLive,
  onStop,
  onNext,
  onSaveChannel,
  onYouTubeEnded,
  onYouTubeDuration,
  onGoToSection,
}: InicioSectionProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [tickerDraft, setTickerDraft] = useState(status.channel.overlay.tickerText || '');
  const [tickerSaving, setTickerSaving] = useState(false);
  const [tickerNotice, setTickerNotice] = useState<string | null>(null);

  const [tickerError, setTickerError] = useState<string | null>(null);

  useEffect(() => {
    setTickerDraft(status.channel.overlay.tickerText || '');
  }, [status.channel.overlay.tickerText]);

  const handleToggleTicker = async () => {
    const nextEnabled = !status.channel.overlay.tickerEnabled;
    const textToUse = tickerDraft.trim();
    if (nextEnabled && !textToUse) {
      setTickerError('Escribe un mensaje antes de activar el cintillo en pantalla.');
      return;
    }
    setTickerSaving(true);
    setTickerNotice(null);
    setTickerError(null);
    try {
      await onSaveChannel({
        overlay: {
          ...status.channel.overlay,
          tickerEnabled: nextEnabled,
          tickerText: textToUse,
        },
      });
      setTickerNotice(
        nextEnabled
          ? 'Cintillo activado en la señal de video (se desliza en la parte inferior).'
          : 'Cintillo desactivado de la señal.'
      );
      window.setTimeout(() => setTickerNotice(null), 3500);
    } catch (err) {
      setTickerError(
        err instanceof Error ? err.message : 'No se pudo actualizar el cintillo.'
      );
    } finally {
      setTickerSaving(false);
    }
  };

  const handleUpdateTickerText = async () => {
    setTickerSaving(true);
    setTickerNotice(null);
    setTickerError(null);
    try {
      await onSaveChannel({
        overlay: {
          ...status.channel.overlay,
          tickerText: tickerDraft.trim(),
        },
      });
      setTickerNotice('Texto del cintillo actualizado y aplicado en vivo.');
      window.setTimeout(() => setTickerNotice(null), 3500);
    } catch (err) {
      setTickerError(
        err instanceof Error ? err.message : 'No se pudo guardar el texto del cintillo.'
      );
    } finally {
      setTickerSaving(false);
    }
  };

  const copyText = async (key: string, text: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 2000);
    }
  };

  const statusColor =
    status.status === 'ACTIVO'
      ? 'text-[#10B981]'
      : status.status === 'ERROR'
        ? 'text-[#F43F5E]'
        : 'text-[#94A3B8]';

  const canSkip =
    status.engineRunning && status.modality === 'auto' && status.enabledCount > 1;

  return (
    <div className="space-y-6">
      {/* Channel Masthead + Master Transport Controls */}
      <section className="bg-[#111620] border border-[#222B3B] rounded-xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            {status.channel.logoUrl ? (
              <img
                src={status.channel.logoUrl}
                alt={status.channel.name}
                className="w-12 h-12 rounded-xl object-contain bg-[#0A0D12] border border-[#263042] p-1 shrink-0"
              />
            ) : (
              <div className="w-12 h-12 rounded-xl bg-[#E11D48]/15 border border-[#E11D48]/30 flex items-center justify-center text-[#E11D48] shrink-0">
                <Tv className="w-6 h-6" />
              </div>
            )}
            <div className="min-w-0">
              <h2 className="text-xl sm:text-2xl font-extrabold text-white truncate">
                {status.channel.name}
              </h2>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs sm:text-sm text-[#94A3B8]">
                <span className={`font-bold ${statusColor}`}>{status.status}</span>
                <span className="text-[#475569]">·</span>
                <span>{formatPhaseLabel(status.phase)}</span>
                <span className="text-[#475569]">·</span>
                <span>
                  {status.modality === 'rtmp'
                    ? 'Modalidad B: En vivo RTMP'
                    : 'Modalidad A: Programación automática'}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5 text-sm bg-[#0A0D12] border border-[#1E2636] rounded-lg px-3.5 py-2.5 self-start sm:self-auto shrink-0">
            <Clock className="w-4 h-4 text-[#38BDF8] shrink-0" />
            <div className="leading-tight">
              <div className="font-mono-tabular font-semibold text-white">
                {status.channelLocalTime}
              </div>
              <div className="text-[11px] text-[#64748B] font-mono-tabular">
                {status.channelLocalDate} · {status.channel.timezone}
              </div>
            </div>
          </div>
        </div>

        {status.lastError && (
          <div className="rounded-lg bg-[#E11D48]/10 border border-[#E11D48]/35 px-4 py-3 text-sm text-[#FDA4AF] flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-[#F43F5E]" />
            <span>{status.lastError}</span>
          </div>
        )}

        {/* Primary Broadcast Controls */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <button
            type="button"
            disabled={busyAction !== null || status.enabledCount === 0}
            onClick={() => void onStartAuto()}
            className="min-h-[48px] px-4 rounded-xl bg-[#10B981] hover:bg-[#059669] disabled:opacity-45 disabled:cursor-not-allowed text-[#04130D] font-bold text-sm inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <Play className="w-4 h-4 fill-current" />
            {busyAction === 'start-auto' ? 'Iniciando...' : 'Iniciar transmisión'}
          </button>

          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void onStartLive()}
            className="min-h-[48px] px-4 rounded-xl bg-[#E11D48] hover:bg-[#BE123C] disabled:opacity-45 disabled:cursor-not-allowed text-white font-bold text-sm inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <Radio className="w-4 h-4" />
            {busyAction === 'start-live' ? 'Armando RTMP...' : 'Iniciar transmisión en vivo'}
          </button>

          <button
            type="button"
            disabled={busyAction !== null || !status.engineRunning}
            onClick={() => void onStop()}
            className="min-h-[48px] px-4 rounded-xl bg-[#1A2232] hover:bg-[#253047] border border-[#2F3C54] disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold text-sm inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <Square className="w-4 h-4 fill-current" />
            {busyAction === 'stop' ? 'Deteniendo...' : 'Detener transmisión'}
          </button>
        </div>

        {status.enabledCount === 0 && (
          <div className="text-xs text-[#F59E0B] flex flex-wrap items-center justify-between gap-2 pt-1">
            <span>
              Agrega y habilita al menos un video (MP4, M3U8 o YouTube) en Contenidos para iniciar la programación automática.
            </span>
            <button
              type="button"
              onClick={() => onGoToSection('contenidos')}
              className="text-white underline font-semibold cursor-pointer"
            >
              Ir a Contenidos
            </button>
          </div>
        )}
      </section>

      {/* Main Grid: Preview Monitor + Program Info */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7">
          <HlsPreviewPlayer
            engineRunning={status.engineRunning}
            signalReady={status.signalReady}
            m3u8Url={status.m3u8Url}
            modality={status.modality}
            phase={status.phase}
            rtmpConnected={status.rtmpConnected}
            currentMedia={status.currentMedia}
            currentMediaStartedAtIso={status.currentMediaStartedAtIso}
            enabledCount={status.enabledCount}
            onYouTubeEnded={onYouTubeEnded}
            onYouTubeDuration={onYouTubeDuration}
          />
        </div>

        <div className="xl:col-span-5 space-y-4">
          {/* Now Playing & Next Up */}
          <div className="bg-[#111620] border border-[#222B3B] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold uppercase tracking-wider text-[#94A3B8]">
                Emisión actual
              </h3>
              <button
                type="button"
                disabled={!canSkip || busyAction !== null}
                onClick={() => void onNext()}
                className="min-h-[38px] px-3 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] disabled:opacity-40 disabled:cursor-not-allowed text-xs font-semibold text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <SkipForward className="w-3.5 h-3.5" />
                {busyAction === 'next' ? 'Cambiando...' : 'Siguiente'}
              </button>
            </div>

            <div className="space-y-1">
              <p className="text-base font-bold text-white">
                {status.modality === 'rtmp'
                  ? status.rtmpConnected
                    ? 'Transmisión en vivo RTMP'
                    : 'Esperando conexión OBS / RTMP'
                  : status.currentMedia?.title || 'Sin contenido en emisión'}
              </p>
              <p className="text-xs text-[#94A3B8]">
                {status.activeScheduleBlock
                  ? `Bloque programado: ${status.activeScheduleBlock.title} (${status.activeScheduleBlock.startTime})`
                  : status.modality === 'rtmp'
                    ? 'Señal directa desde tu transmisor RTMP hacia /live/index.m3u8'
                    : status.currentMedia
                      ? status.currentMedia.sourceType === 'youtube'
                        ? `YouTube integrado en la parrilla${status.currentMedia.durationSec > 0 ? ` · ${Math.floor(status.currentMedia.durationSec / 60)}:${String(Math.round(status.currentMedia.durationSec) % 60).padStart(2, '0')}` : ''}`
                        : `${status.currentMedia.width}×${status.currentMedia.height} · ${status.currentMedia.videoCodec.toUpperCase()} / ${status.currentMedia.audioCodec.toUpperCase()}`
                      : 'Inicia el motor para comenzar a emitir tu parrilla.'}
              </p>
            </div>

            <div className="pt-3 border-t border-[#1E2636] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <span className="block text-[11px] uppercase tracking-wider text-[#64748B]">
                  Próximo contenido
                </span>
                <span className="block text-sm font-medium text-[#CBD5E1] truncate mt-0.5">
                  {status.nextMedia?.title || 'Sin siguiente programado'}
                </span>
              </div>
              <span className="text-xs font-mono-tabular text-[#64748B] shrink-0">
                {status.enabledCount} activo(s)
              </span>
            </div>
          </div>

          {/* Honest Signal Outputs Card */}
          <div className="bg-[#111620] border border-[#222B3B] rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold uppercase tracking-wider text-[#94A3B8]">
                Salida IPTV del canal
              </h3>
              <button
                type="button"
                onClick={() => onGoToSection('transmision')}
                className="text-xs font-semibold text-[#38BDF8] hover:underline cursor-pointer"
              >
                Ver detalles
              </button>
            </div>

            {status.signalReady && status.m3u8Url && status.m3uUrl ? (
              <div className="space-y-3">
                {status.publicTunnelStatus === 'active' ? (
                  <div className="rounded-lg bg-[#10B981]/10 border border-[#10B981]/35 p-3 text-xs text-[#A7F3D0] leading-relaxed">
                    <strong className="text-white block mb-0.5">
                      Enlace público directo listo para VLC e IPTV:
                    </strong>
                    Copia cualquiera de estas dos direcciones y pégala directamente en VLC, Kodi, TiviMate o tu Smart TV sin iniciar sesión.
                  </div>
                ) : status.isPrivateDevPreview && status.publicTunnelStatus === 'connecting' ? (
                  <div className="rounded-lg bg-[#38BDF8]/10 border border-[#38BDF8]/35 p-3 text-xs text-[#BAE6FD] leading-relaxed">
                    Abriendo enlace público directo para VLC e IPTV... Espera unos segundos y aparecerá la dirección lista para copiar.
                  </div>
                ) : status.isPrivateDevPreview ? (
                  <div className="rounded-lg bg-[#F59E0B]/10 border border-[#F59E0B]/35 p-3 text-xs text-[#FDE68A] leading-relaxed">
                    <strong className="text-white block mb-0.5">
                      Aviso para VLC / IPTV externo:
                    </strong>
                    Esta URL de vista previa (<code className="text-white">ais-dev-...</code>) exige sesión de Google y bloquea a VLC. Para abrir el canal en VLC o Smart TV, despliega el motor con el instalador automático en{' '}
                    <button
                      type="button"
                      onClick={() => onGoToSection('transmision')}
                      className="underline font-bold text-white cursor-pointer"
                    >
                      Transmisión / Configuración
                    </button>
                    .
                  </div>
                ) : null}
                <div>
                  <span className="block text-xs text-[#94A3B8] mb-1">Enlace HLS estable (M3U8)</span>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 min-w-0 truncate rounded-lg bg-[#0A0D12] border border-[#1E2636] px-3 py-2 text-xs text-[#10B981]">
                      {status.m3u8Url}
                    </code>
                    <button
                      type="button"
                      onClick={() => void copyText('m3u8', status.m3u8Url!)}
                      className="min-h-[40px] px-3 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-xs font-semibold text-white inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                    >
                      {copiedKey === 'm3u8' ? (
                        <Check className="w-3.5 h-3.5 text-[#10B981]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      {copiedKey === 'm3u8' ? 'Copiado' : 'Copiar'}
                    </button>
                  </div>
                </div>

                <div>
                  <span className="block text-xs text-[#94A3B8] mb-1">Lista IPTV (M3U)</span>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 min-w-0 truncate rounded-lg bg-[#0A0D12] border border-[#1E2636] px-3 py-2 text-xs text-[#CBD5E1]">
                      {status.m3uUrl}
                    </code>
                    <button
                      type="button"
                      onClick={() => void copyText('m3u', status.m3uUrl!)}
                      className="min-h-[40px] px-3 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-xs font-semibold text-white inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                    >
                      {copiedKey === 'm3u' ? (
                        <Check className="w-3.5 h-3.5 text-[#10B981]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      {copiedKey === 'm3u' ? 'Copiado' : 'Copiar'}
                    </button>
                  </div>
                </div>
                {status.enabledCount > status.hlsEnabledCount && (
                  <p className="text-[11px] text-[#94A3B8] leading-relaxed pt-1 border-t border-[#1E2636]">
                    Los videos de YouTube se reproducen automáticamente en secuencia dentro del monitor de este canal (reproductor oficial). En VLC/IPTV externo se emiten tus archivos subidos, enlaces MP4/M3U8 y señal RTMP en vivo.
                  </p>
                )}
              </div>
            ) : (
              <p className="text-xs text-[#94A3B8] leading-relaxed">
                Las direcciones <code className="text-[#CBD5E1]">/live/index.m3u8</code> y{' '}
                <code className="text-[#CBD5E1]">/canal.m3u</code> solo se muestran cuando existe una señal HLS real y reproducible en disco. Mientras tanto responden HTTP 503.
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Live Scrolling Ticker Control */}
      <section className="bg-[#111620] border border-[#222B3B] rounded-xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <MessageSquareText className="w-4 h-4 text-[#E11D48]" />
            <h3 className="text-sm font-bold text-white">
              Cintillo de texto en vivo (Ticker deslizante)
            </h3>
            <span
              className={`text-xs font-bold ${
                status.channel.overlay.tickerEnabled ? 'text-[#10B981]' : 'text-[#64748B]'
              }`}
            >
              · {status.channel.overlay.tickerEnabled ? 'ACTIVO EN PANTALLA' : 'DESACTIVADO'}
            </span>
          </div>
          <span className="text-xs text-[#94A3B8]">
            Quemado en tiempo real con FFmpeg (parte inferior de la señal HLS)
          </span>
        </div>

        <div className="flex flex-col md:flex-row gap-2.5">
          <input
            type="text"
            maxLength={140}
            value={tickerDraft}
            onChange={(e) => setTickerDraft(e.target.value)}
            placeholder="Ej: Estás viendo MI CANAL TV — Transmisión 24/7 en vivo · Envía tu saludo por WhatsApp..."
            className="flex-1 min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#38BDF8] focus:outline-none px-3.5 text-sm text-white placeholder:text-[#475569]"
          />
          <div className="flex gap-2 shrink-0">
            <button
              type="button"
              disabled={tickerSaving || tickerDraft.trim() === (status.channel.overlay.tickerText || '').trim()}
              onClick={() => void handleUpdateTickerText()}
              className="flex-1 md:flex-none min-h-[44px] px-4 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] disabled:opacity-40 text-xs font-semibold text-white cursor-pointer"
            >
              Guardar texto
            </button>
            <button
              type="button"
              disabled={tickerSaving}
              onClick={() => void handleToggleTicker()}
              className={`flex-1 md:flex-none min-h-[44px] px-4 rounded-lg text-xs font-bold transition-colors cursor-pointer disabled:opacity-50 ${
                status.channel.overlay.tickerEnabled
                  ? 'bg-[#253047] hover:bg-[#32405E] text-white border border-[#3B4C6E]'
                  : 'bg-[#E11D48] hover:bg-[#BE123C] text-white'
              }`}
            >
              {tickerSaving
                ? 'Aplicando...'
                : status.channel.overlay.tickerEnabled
                  ? 'Desactivar cintillo'
                  : 'Activar cintillo'}
            </button>
          </div>
        </div>

        {tickerError && (
          <p role="alert" className="text-xs text-[#FDA4AF] font-medium">
            {tickerError}
          </p>
        )}

        {tickerNotice && (
          <p className="text-xs text-[#6EE7B7] font-medium">{tickerNotice}</p>
        )}
      </section>
    </div>
  );
}
