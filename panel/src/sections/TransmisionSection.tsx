import { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileCode2,
  Radio,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import type { EngineEvent, EngineStatusResponse } from '../../../shared/types.ts';
import { engineApi } from '../lib/api.ts';
import { copyToClipboard } from '../lib/clipboard.ts';

interface TransmisionSectionProps {
  status: EngineStatusResponse;
  events: EngineEvent[];
  onRefreshEvents: () => Promise<void>;
}

export function TransmisionSection({
  status,
  events,
  onRefreshEvents,
}: TransmisionSectionProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [downloadingM3u, setDownloadingM3u] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const copyValue = async (key: string, value: string) => {
    const ok = await copyToClipboard(value);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 2000);
    }
  };

  const handleDownloadM3u = async () => {
    if (!status.m3uUrl || downloadingM3u) return;
    setDownloadingM3u(true);
    try {
      const base = engineApi.getBaseUrl();
      const sameOriginUrl = base ? `${base}/canal.m3u` : '/canal.m3u';
      let text = '';
      try {
        const resp = await fetch(sameOriginUrl, { credentials: 'include' });
        if (resp.ok) {
          text = await resp.text();
        }
      } catch {
        // fallback to public m3uUrl
      }
      if (!text) {
        const resp = await fetch(status.m3uUrl);
        if (resp.ok) {
          text = await resp.text();
        }
      }
      if (!text) return;
      const blob = new Blob([text], { type: 'audio/x-mpegurl;charset=utf-8' });
      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = 'mi-canal-tv.m3u';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
    } catch {
      // ignore download cancellation
    } finally {
      setDownloadingM3u(false);
    }
  };

  const handleRefreshEvents = async () => {
    setRefreshing(true);
    try {
      await onRefreshEvents();
    } finally {
      setRefreshing(false);
    }
  };

  const levelColor = (level: EngineEvent['level']) => {
    if (level === 'error') return 'text-[#F43F5E]';
    if (level === 'warn') return 'text-[#F59E0B]';
    return 'text-[#10B981]';
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-extrabold text-white">Transmisión e IPTV</h2>
        <p className="text-sm text-[#94A3B8] mt-1">
          Direcciones reales generadas por el motor de transmisión para VLC, Kodi, TiviMate, Televizo, Smart IPTV u otros reproductores externos.
        </p>
      </div>

      {/* Broadcast Output Links */}
      <section className="bg-[#111620] border border-[#222B3B] rounded-xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Radio className="w-4 h-4 text-[#10B981]" />
            <h3>Salidas del canal</h3>
          </div>
          <span
            className={`text-xs font-semibold ${
              status.signalReady ? 'text-[#10B981]' : 'text-[#F59E0B]'
            }`}
          >
            {status.signalReady
              ? `Señal activa (${status.telemetry.segmentCount} segmentos en disco)`
              : 'Sin señal HLS en disco (HTTP 503)'}
          </span>
        </div>

        {status.signalReady && status.m3u8Url && status.m3uUrl ? (
          <div className="space-y-4">
            {status.publicTunnelStatus === 'active' &&
            status.m3uUrl.includes('.trycloudflare.com') ? (
              <div className="rounded-lg bg-[#F59E0B]/10 border border-[#F59E0B]/35 p-4 text-xs text-[#FDE68A] flex items-start gap-3">
                <Radio className="w-5 h-5 shrink-0 mt-0.5 text-[#F59E0B]" />
                <div className="space-y-1">
                  <strong className="block text-white text-sm">
                    Enlace público temporal activo para VLC e IPTV (vista previa)
                  </strong>
                  <p className="leading-relaxed">
                    Funciona directo en VLC, Smart TV y apps IPTV sin iniciar sesión, pero al ser un túnel gratuito de vista previa (<code className="text-white">trycloudflare.com</code>), cambia cada vez que este servidor temporal se reinicia. Para tener un <strong>enlace fijo permanente que nunca cambie</strong> y señal 24/7 sin cortes, usa el <strong>Activador automático 24/7</strong> en <strong>CONFIGURACIÓN</strong> (con tu PC/VPS o un dominio propio).
                  </p>
                </div>
              </div>
            ) : status.publicTunnelStatus === 'active' ? (
              <div className="rounded-lg bg-[#10B981]/10 border border-[#10B981]/35 p-4 text-xs text-[#A7F3D0] flex items-start gap-3">
                <Radio className="w-5 h-5 shrink-0 mt-0.5 text-[#10B981]" />
                <div className="space-y-1">
                  <strong className="block text-white text-sm">
                    Enlace público fijo activo para VLC, Smart TV y apps IPTV
                  </strong>
                  <p className="leading-relaxed">
                    Estas direcciones apuntan a tu dominio fijo permanente de solo lectura. Puedes guardarlas una sola vez en VLC, Kodi, TiviMate o Televizo y no cambiarán al reconectar.
                  </p>
                </div>
              </div>
            ) : status.isPrivateDevPreview && status.publicTunnelStatus === 'connecting' ? (
              <div className="rounded-lg bg-[#38BDF8]/10 border border-[#38BDF8]/35 p-4 text-xs text-[#BAE6FD] flex items-start gap-3">
                <Radio className="w-5 h-5 shrink-0 mt-0.5 text-[#38BDF8]" />
                <div className="space-y-1">
                  <strong className="block text-white text-sm">
                    Conectando enlace público directo para VLC...
                  </strong>
                  <p className="leading-relaxed">
                    Espera unos segundos mientras se habilita tu dirección pública directa sin inicio de sesión.
                  </p>
                </div>
              </div>
            ) : status.isPrivateDevPreview ? (
              <div className="rounded-lg bg-[#F59E0B]/10 border border-[#F59E0B]/35 p-4 text-xs text-[#FDE68A] flex items-start gap-3">
                <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5 text-[#F59E0B]" />
                <div className="space-y-1">
                  <strong className="block text-white text-sm">
                    ¿Por qué VLC no puede abrir esta URL de prueba (ais-dev-...)?
                  </strong>
                  <p className="leading-relaxed">
                    Google AI Studio protege las URLs de desarrollo <code className="text-white">ais-dev-...</code> con inicio de sesión de Google: tu navegador sí abre la señal porque estás logueado, pero VLC, TiviMate y Smart TVs reciben una pantalla de login en vez del video. Para usar VLC o IPTV sin bloqueo, descarga el <strong>Activador automático 24/7</strong> en la sección <strong>CONFIGURACIÓN</strong> (o publica tu servidor propio con túnel público).
                  </p>
                </div>
              </div>
            ) : null}
            <div>
              <label className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                Flujo directo HLS estable (.m3u8)
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <code className="flex-1 min-w-0 truncate rounded-lg bg-[#0A0D12] border border-[#263042] px-3.5 py-2.5 text-xs text-[#10B981]">
                  {status.m3u8Url}
                </code>
                <button
                  type="button"
                  onClick={() => void copyValue('m3u8', status.m3u8Url!)}
                  className="min-h-[44px] px-4 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
                >
                  {copiedKey === 'm3u8' ? (
                    <Check className="w-4 h-4 text-[#10B981]" />
                  ) : (
                    <Copy className="w-4 h-4" />
                  )}
                  {copiedKey === 'm3u8' ? 'Copiado' : 'Copiar M3U8'}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                Lista IPTV (.m3u) con guía EPG enlazada
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <code className="flex-1 min-w-0 truncate rounded-lg bg-[#0A0D12] border border-[#263042] px-3.5 py-2.5 text-xs text-white">
                  {status.m3uUrl}
                </code>
                <div className="flex gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void copyValue('m3u', status.m3uUrl!)}
                    className="flex-1 sm:flex-none min-h-[44px] px-4 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    {copiedKey === 'm3u' ? (
                      <Check className="w-4 h-4 text-[#10B981]" />
                    ) : (
                      <Copy className="w-4 h-4" />
                    )}
                    {copiedKey === 'm3u' ? 'Copiado' : 'Copiar M3U'}
                  </button>
                  <button
                    type="button"
                    disabled={downloadingM3u}
                    onClick={() => void handleDownloadM3u()}
                    className="flex-1 sm:flex-none min-h-[44px] px-4 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] disabled:opacity-50 text-xs font-bold text-white inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    {downloadingM3u ? 'Descargando...' : 'Descargar .m3u'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="rounded-lg bg-[#F59E0B]/10 border border-[#F59E0B]/30 p-4 text-sm text-[#FDE68A] flex items-start gap-3">
            <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5 text-[#F59E0B]" />
            <div className="space-y-1">
              <strong className="block text-white">Transmisión detenida o iniciando</strong>
              <p className="text-xs text-[#FDE68A]/90 leading-relaxed">
                Por transparencia, este panel nunca muestra direcciones M3U8 ni M3U mientras no exista una señal HLS real con segmentos escritos en disco. Inicia la transmisión desde Inicio o En Vivo.
              </p>
            </div>
          </div>
        )}

        {/* XMLTV EPG is always available */}
        <div className="pt-4 border-t border-[#1E2636]">
          <label className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
            Guía electrónica de programación XMLTV (EPG)
          </label>
          <div className="flex flex-col sm:flex-row gap-2">
            <code className="flex-1 min-w-0 truncate rounded-lg bg-[#0A0D12] border border-[#263042] px-3.5 py-2.5 text-xs text-[#38BDF8]">
              {status.epgUrl}
            </code>
            <button
              type="button"
              onClick={() => void copyValue('epg', status.epgUrl)}
              className="min-h-[44px] px-4 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
            >
              {copiedKey === 'epg' ? (
                <Check className="w-4 h-4 text-[#10B981]" />
              ) : (
                <Copy className="w-4 h-4" />
              )}
              {copiedKey === 'epg' ? 'Copiado' : 'Copiar EPG XMLTV'}
            </button>
          </div>
        </div>
      </section>

      {/* Watchdog & Persistent Event History */}
      <section className="bg-[#111620] border border-[#222B3B] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1E2636] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileCode2 className="w-4 h-4 text-[#94A3B8]" />
            <h3 className="text-sm font-bold text-white">
              Historial del motor y Watchdog anti-caídas
            </h3>
            <span className="text-[#475569]">·</span>
            <span className="text-xs font-mono-tabular text-[#94A3B8]">
              Recuperaciones automáticas: {status.watchdogRecoveries}
            </span>
          </div>

          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefreshEvents()}
            className="min-h-[38px] px-3 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Actualizar
          </button>
        </div>

        {events.length === 0 ? (
          <div className="p-6 text-center text-sm text-[#94A3B8]">
            Aún no hay eventos registrados por el motor.
          </div>
        ) : (
          <ul className="divide-y divide-[#1C2433] max-h-96 overflow-y-auto">
            {events.map((ev) => (
              <li
                key={ev.id}
                className="px-5 py-3 flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-3 text-xs"
              >
                <span className="font-mono-tabular text-[#64748B] shrink-0">
                  {new Date(ev.timestamp).toLocaleString('es-ES', {
                    hour12: false,
                    month: '2-digit',
                    day: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                </span>
                <span className={`font-bold uppercase shrink-0 ${levelColor(ev.level)}`}>
                  {ev.category}
                </span>
                <span className="text-[#CBD5E1] break-words">{ev.message}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
