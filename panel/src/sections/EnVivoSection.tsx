import { useState } from 'react';
import {
  Activity,
  Check,
  Copy,
  Eye,
  EyeOff,
  Radio,
  RefreshCw,
  Square,
} from 'lucide-react';
import type { EngineStatusResponse, RtmpConfigResponse } from '../../../shared/types.ts';
import { HlsPreviewPlayer } from '../components/HlsPreviewPlayer.tsx';
import { engineApi } from '../lib/api.ts';
import { copyToClipboard } from '../lib/clipboard.ts';

interface EnVivoSectionProps {
  status: EngineStatusResponse;
  rtmp: RtmpConfigResponse | null;
  busyAction: string | null;
  onStartLive: () => Promise<void>;
  onStop: () => Promise<void>;
  onRotateKey: () => Promise<void>;
  onToggleReturnToAuto: (enabled: boolean) => Promise<void>;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '0.0.0.0']);

function extractHostnameFromRaw(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const withProto = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
      ? trimmed
      : `http://${trimmed}`;
    const host = new URL(withProto).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return host || null;
  } catch {
    return null;
  }
}

function isLoopbackHost(host: string | null | undefined): boolean {
  if (!host) return true;
  const clean = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return !clean || LOOPBACK_HOSTS.has(clean);
}

function resolvePublicRtmpServerUrl(
  rtmp: RtmpConfigResponse,
  statusM3u8Url: string | null
): string {
  const port = rtmp.rtmpPort || 1935;
  const app = (rtmp.rtmpApp || 'live').replace(/^\/+|\/+$/g, '') || 'live';

  const candidates = [
    extractHostnameFromRaw(rtmp.rtmpServerUrl),
    extractHostnameFromRaw(engineApi.getBaseUrl()),
    typeof window !== 'undefined' ? extractHostnameFromRaw(window.location.hostname) : null,
    extractHostnameFromRaw(statusM3u8Url),
  ];

  for (const host of candidates) {
    if (host && !isLoopbackHost(host)) {
      const formattedHost = host.includes(':') ? `[${host}]` : host;
      return `rtmp://${formattedHost}:${port}/${app}`;
    }
  }

  return `rtmp://TU-DOMINIO-O-IP:${port}/${app}`;
}

export function EnVivoSection({
  status,
  rtmp,
  busyAction,
  onStartLive,
  onStop,
  onRotateKey,
  onToggleReturnToAuto,
}: EnVivoSectionProps) {
  const [showKey, setShowKey] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [confirmRotate, setConfirmRotate] = useState(false);

  const copyValue = async (field: string, value: string) => {
    const ok = await copyToClipboard(value);
    if (ok) {
      setCopiedField(field);
      window.setTimeout(() => setCopiedField(null), 2000);
    }
  };

  const isArmed = status.engineRunning && status.modality === 'rtmp';
  const isConnected = status.rtmpConnected;
  const publicRtmpServerUrl = rtmp
    ? resolvePublicRtmpServerUrl(rtmp, status.m3u8Url)
    : '';

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-extrabold text-white">En Vivo (RTMP / OBS Studio)</h2>
        <p className="text-sm text-[#94A3B8] mt-1">
          Transmite en directo desde OBS Studio, Larix Broadcaster o cualquier codificador RTMP sobre el mismo enlace estable <code className="text-[#CBD5E1]">/live/index.m3u8</code>.
        </p>
      </div>

      {/* Live Status & Controls */}
      <section className="bg-[#111620] border border-[#222B3B] rounded-xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="text-xs uppercase tracking-wider text-[#94A3B8] font-semibold">
              Estado del receptor RTMP (puerto {rtmp?.rtmpPort ?? 1935})
            </div>
            <div className="text-lg font-extrabold text-white">
              {isConnected
                ? 'EN VIVO — Recibiendo señal RTMP'
                : isArmed
                  ? 'ARMADO — Esperando conexión desde OBS Studio'
                  : 'INACTIVO — Receptor RTMP apagado'}
            </div>
          </div>

          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled={busyAction !== null || isArmed}
              onClick={() => void onStartLive()}
              className="min-h-[46px] px-5 rounded-xl bg-[#E11D48] hover:bg-[#BE123C] disabled:opacity-45 text-sm font-bold text-white inline-flex items-center gap-2 transition-colors cursor-pointer"
            >
              <Radio className="w-4 h-4" />
              {busyAction === 'start-live' ? 'Armando...' : 'Armar receptor en vivo'}
            </button>

            <button
              type="button"
              disabled={busyAction !== null || !status.engineRunning}
              onClick={() => void onStop()}
              className="min-h-[46px] px-4 rounded-xl bg-[#1A2232] hover:bg-[#242F44] border border-[#2F3C54] disabled:opacity-40 text-sm font-semibold text-white inline-flex items-center gap-2 transition-colors cursor-pointer"
            >
              <Square className="w-4 h-4 fill-current" />
              Detener transmisión
            </button>
          </div>
        </div>

        {/* Real FFmpeg Telemetry */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-4 border-t border-[#1E2636]">
          <div className="rounded-lg bg-[#0A0D12] border border-[#1E2636] p-3">
            <span className="block text-[11px] text-[#64748B] uppercase">FPS</span>
            <span className="font-mono-tabular text-base font-bold text-white">
              {status.telemetry.fps !== null ? status.telemetry.fps.toFixed(1) : '—'}
            </span>
          </div>
          <div className="rounded-lg bg-[#0A0D12] border border-[#1E2636] p-3">
            <span className="block text-[11px] text-[#64748B] uppercase">Bitrate</span>
            <span className="font-mono-tabular text-base font-bold text-white">
              {status.telemetry.bitrate || '—'}
            </span>
          </div>
          <div className="rounded-lg bg-[#0A0D12] border border-[#1E2636] p-3">
            <span className="block text-[11px] text-[#64748B] uppercase">Velocidad</span>
            <span className="font-mono-tabular text-base font-bold text-white">
              {status.telemetry.speed || '—'}
            </span>
          </div>
          <div className="rounded-lg bg-[#0A0D12] border border-[#1E2636] p-3">
            <span className="block text-[11px] text-[#64748B] uppercase">Cuadros</span>
            <span className="font-mono-tabular text-base font-bold text-white">
              {status.telemetry.frame !== null ? status.telemetry.frame.toLocaleString('es-ES') : '—'}
            </span>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* OBS Credentials */}
        <section className="xl:col-span-6 bg-[#111620] border border-[#222B3B] rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Activity className="w-4 h-4 text-[#E11D48]" />
            <h3>Datos para OBS Studio / Larix</h3>
          </div>

          {rtmp ? (
            <div className="space-y-4">
              <div>
                <span className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                  Servidor RTMP (URL)
                </span>
                <div className="flex items-center gap-2">
                  <code className="flex-1 min-w-0 truncate rounded-lg bg-[#0A0D12] border border-[#263042] px-3 py-2.5 text-xs text-white">
                    {publicRtmpServerUrl}
                  </code>
                  <button
                    type="button"
                    onClick={() => void copyValue('server', publicRtmpServerUrl)}
                    className="min-h-[42px] px-3 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-xs font-semibold text-white inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    {copiedField === 'server' ? (
                      <Check className="w-3.5 h-3.5 text-[#10B981]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copiedField === 'server' ? 'Copiado' : 'Copiar'}
                  </button>
                </div>
              </div>

              <div>
                <span className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                  Clave de transmisión (privada)
                </span>
                <div className="flex items-center gap-2">
                  <code className="flex-1 min-w-0 truncate rounded-lg bg-[#0A0D12] border border-[#263042] px-3 py-2.5 text-xs text-[#FDE68A]">
                    {showKey ? rtmp.streamKey : '••••••••••••••••••••••••••••••••'}
                  </code>
                  <button
                    type="button"
                    onClick={() => setShowKey((s) => !s)}
                    aria-label={showKey ? 'Ocultar clave' : 'Mostrar clave'}
                    className="min-w-[42px] min-h-[42px] rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-[#CBD5E1] inline-flex items-center justify-center cursor-pointer"
                  >
                    {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => void copyValue('key', rtmp.streamKey)}
                    className="min-h-[42px] px-3 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-xs font-semibold text-white inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    {copiedField === 'key' ? (
                      <Check className="w-3.5 h-3.5 text-[#10B981]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copiedField === 'key' ? 'Copiado' : 'Copiar'}
                  </button>
                </div>
              </div>

              <div className="pt-2 flex flex-wrap items-center justify-between gap-3 border-t border-[#1E2636]">
                <label className="inline-flex items-center gap-2.5 text-xs text-[#CBD5E1] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={status.channel.returnToAutoAfterLive}
                    onChange={(e) => void onToggleReturnToAuto(e.target.checked)}
                    className="w-4 h-4 accent-[#10B981]"
                  />
                  Volver automáticamente a programación al desconectar OBS
                </label>

                {confirmRotate ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busyAction === 'rotate-key'}
                      onClick={async () => {
                        await onRotateKey();
                        setConfirmRotate(false);
                      }}
                      className="min-h-[40px] px-3 rounded-lg bg-[#E11D48] text-xs font-bold text-white cursor-pointer"
                    >
                      Confirmar rotación
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmRotate(false)}
                      className="min-h-[40px] px-3 rounded-lg bg-[#1A2232] text-xs text-[#CBD5E1] cursor-pointer"
                    >
                      Cancelar
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmRotate(true)}
                    className="min-h-[40px] px-3 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-xs font-semibold text-[#FDE68A] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Rotar clave RTMP
                  </button>
                )}
              </div>

              <div className="rounded-lg bg-[#0A0D12] border border-[#1E2636] p-3.5 text-xs text-[#94A3B8] space-y-1">
                <strong className="text-[#CBD5E1] block">Ajustes recomendados en OBS Studio:</strong>
                <p>
                  Codificador: x264 / NVENC (H.264) · Intervalo de fotogramas clave: 2 segundos · Audio AAC 128 kbps · 30 fps.
                </p>
              </div>
            </div>
          ) : (
            <p className="text-sm text-[#94A3B8]">Cargando configuración RTMP...</p>
          )}
        </section>

        {/* Live Monitor */}
        <div className="xl:col-span-6">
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
            onYouTubeEnded={(mediaId) => {
              void engineApi.reportItemEnded(mediaId).catch(() => {});
            }}
            onYouTubeDuration={(mediaId, durationSec) => {
              void engineApi.reportMediaDuration(mediaId, durationSec).catch(() => {});
            }}
          />
        </div>
      </div>
    </div>
  );
}
