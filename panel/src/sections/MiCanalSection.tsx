import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Layers, Save, Tv } from 'lucide-react';
import {
  COMMON_TIMEZONES,
  type ChannelProfile,
  type MediaItem,
  type OverlayPosition,
  type UserRole,
} from '../../../shared/types.ts';

interface MiCanalSectionProps {
  role: UserRole;
  channel: ChannelProfile;
  contents: MediaItem[];
  onSaveChannel: (patch: Partial<ChannelProfile>) => Promise<void>;
}

const POSITION_OPTIONS: { value: OverlayPosition; label: string }[] = [
  { value: 'top-right', label: 'Superior derecha' },
  { value: 'top-left', label: 'Superior izquierda' },
  { value: 'bottom-right', label: 'Inferior derecha' },
  { value: 'bottom-left', label: 'Inferior izquierda' },
];

export function MiCanalSection({ role, channel, contents, onSaveChannel }: MiCanalSectionProps) {
  const [form, setForm] = useState<ChannelProfile>(channel);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lastChannelJsonRef = useRef<string>(JSON.stringify(channel));

  useEffect(() => {
    const nextJson = JSON.stringify(channel);
    if (nextJson !== lastChannelJsonRef.current) {
      lastChannelJsonRef.current = nextJson;
      setForm(channel);
    }
  }, [channel]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSavedNotice(null);
    setSaving(true);
    try {
      if (role === 'client') {
        const {
          audioNormalization: _omitNorm,
          audioNormalizationEnabled: _omitNormEnabled,
          ...clientSafePatch
        } = form;
        void _omitNorm;
        void _omitNormEnabled;
        await onSaveChannel(clientSafePatch);
      } else {
        await onSaveChannel(form);
      }
      setSavedNotice('Configuración del canal y gráficos guardada. Los cambios gráficos aplican en el próximo segmento o reinicio.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar la configuración.');
    } finally {
      setSaving(false);
    }
  };

  const timezoneOptions = COMMON_TIMEZONES.includes(form.timezone as (typeof COMMON_TIMEZONES)[number])
    ? COMMON_TIMEZONES
    : [form.timezone, ...COMMON_TIMEZONES];

  return (
    <form onSubmit={handleSubmit} className="space-y-6 max-w-4xl">
      <div>
        <h2 className="text-xl font-extrabold text-white">Mi Canal</h2>
        <p className="text-sm text-[#94A3B8] mt-1">
          Identidad del canal único, zona horaria IANA para programación/EPG y gráficos quemados en vivo con FFmpeg.
        </p>
      </div>

      {error && (
        <div role="alert" className="rounded-lg bg-[#E11D48]/10 border border-[#E11D48]/40 px-4 py-3 text-sm text-[#FDA4AF]">
          {error}
        </div>
      )}

      {savedNotice && (
        <div className="rounded-lg bg-[#10B981]/10 border border-[#10B981]/35 px-4 py-3 text-sm text-[#6EE7B7] flex items-center gap-2">
          <Check className="w-4 h-4 shrink-0" />
          <span>{savedNotice}</span>
        </div>
      )}

      {/* Channel Identity */}
      <section className="bg-[#111620] border border-[#222B3B] rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-2 text-sm font-bold text-white">
          <Tv className="w-4 h-4 text-[#38BDF8]" />
          <h3>Identidad y continuidad</h3>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="ch-name" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
              Nombre del canal
            </label>
            <input
              id="ch-name"
              type="text"
              required
              maxLength={80}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#38BDF8] focus:outline-none px-3.5 text-sm text-white"
            />
          </div>

          <div>
            <label htmlFor="ch-tz" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
              Zona horaria (IANA)
            </label>
            <select
              id="ch-tz"
              value={form.timezone}
              onChange={(e) => setForm({ ...form, timezone: e.target.value })}
              className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#38BDF8] focus:outline-none px-3.5 text-sm text-white"
            >
              {timezoneOptions.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label htmlFor="ch-desc" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
            Descripción del canal
          </label>
          <textarea
            id="ch-desc"
            rows={2}
            maxLength={300}
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            className="w-full rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#38BDF8] focus:outline-none px-3.5 py-2.5 text-sm text-white"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="sm:col-span-1">
            <label htmlFor="ch-tvgid" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
              ID IPTV / EPG (tvg-id)
            </label>
            <input
              id="ch-tvgid"
              type="text"
              maxLength={64}
              value={form.tvgId}
              onChange={(e) => setForm({ ...form, tvgId: e.target.value })}
              className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#38BDF8] focus:outline-none px-3.5 text-sm font-mono-tabular text-white"
            />
          </div>

          <div className="sm:col-span-1">
            <label htmlFor="ch-group" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
              Grupo M3U (group-title)
            </label>
            <input
              id="ch-group"
              type="text"
              maxLength={80}
              value={form.groupTitle}
              onChange={(e) => setForm({ ...form, groupTitle: e.target.value })}
              className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#38BDF8] focus:outline-none px-3.5 text-sm text-white"
            />
          </div>

          <div className="sm:col-span-1">
            <label htmlFor="ch-fallback" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
              Video de respaldo (Watchdog)
            </label>
            <select
              id="ch-fallback"
              value={form.fallbackMediaId || ''}
              onChange={(e) => setForm({ ...form, fallbackMediaId: e.target.value || null })}
              className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#38BDF8] focus:outline-none px-3.5 text-sm text-white"
            >
              <option value="">Automático (siguiente video activo)</option>
              {contents.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label htmlFor="ch-logo" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
            URL del logotipo PNG/JPG (para M3U, EPG y mosca en pantalla)
          </label>
          <input
            id="ch-logo"
            type="url"
            maxLength={1000}
            placeholder="https://tudominio.com/logo.png"
            value={form.logoUrl}
            onChange={(e) => setForm({ ...form, logoUrl: e.target.value })}
            className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#38BDF8] focus:outline-none px-3.5 text-sm font-mono-tabular text-white placeholder:text-[#475569]"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
          <label className="flex items-start gap-3 p-3.5 rounded-lg bg-[#0A0D12] border border-[#1E2636] cursor-pointer">
            <input
              type="checkbox"
              checked={form.autoResumeOnBoot}
              onChange={(e) => setForm({ ...form, autoResumeOnBoot: e.target.checked })}
              className="mt-1 w-4 h-4 accent-[#10B981]"
            />
            <span className="text-sm">
              <strong className="block text-white font-semibold">Reanudar al reiniciar servidor</strong>
              <span className="text-xs text-[#94A3B8]">
                Si el servidor se reinicia mientras el canal estaba activo, retoma automáticamente la señal.
              </span>
            </span>
          </label>

          <label className="flex items-start gap-3 p-3.5 rounded-lg bg-[#0A0D12] border border-[#1E2636] cursor-pointer">
            <input
              type="checkbox"
              checked={form.returnToAutoAfterLive}
              onChange={(e) => setForm({ ...form, returnToAutoAfterLive: e.target.checked })}
              className="mt-1 w-4 h-4 accent-[#10B981]"
            />
            <span className="text-sm">
              <strong className="block text-white font-semibold">Volver a automático tras En Vivo</strong>
              <span className="text-xs text-[#94A3B8]">
                Al cortar OBS / RTMP, el motor regresa sin cortar la señal a la programación automática.
              </span>
            </span>
          </label>

          {role === 'owner' && (
            <label className="sm:col-span-2 flex items-start gap-3 p-3.5 rounded-lg bg-[#0A0D12] border border-[#1E2636] cursor-pointer">
              <input
                type="checkbox"
                checked={form.audioNormalizationEnabled ?? form.audioNormalization}
                onChange={(e) =>
                  setForm({
                    ...form,
                    audioNormalization: e.target.checked,
                    audioNormalizationEnabled: e.target.checked,
                  })
                }
                className="mt-1 w-4 h-4 accent-[#10B981]"
              />
              <span className="text-sm">
                <strong className="block text-white font-semibold">
                  Normalización automática de audio en FFmpeg (dynaudnorm)
                </strong>
                <span className="text-xs text-[#94A3B8]">
                  Nivela automáticamente el volumen de todos los videos MP4 y flujos en tiempo real con bajo consumo de CPU para evitar saltos de volumen.
                </span>
              </span>
            </label>
          )}
        </div>
      </section>

      {/* FFmpeg Broadcast Graphics */}
      <section className="bg-[#111620] border border-[#222B3B] rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Layers className="w-4 h-4 text-[#E11D48]" />
            <h3>Gráficos en pantalla (quemados por FFmpeg en el flujo HLS)</h3>
          </div>
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-white cursor-pointer">
            <input
              type="checkbox"
              checked={form.overlay.enabled}
              onChange={(e) =>
                setForm({
                  ...form,
                  overlay: { ...form.overlay, enabled: e.target.checked },
                })
              }
              className="w-4 h-4 accent-[#E11D48]"
            />
            Activar gráficos
          </label>
        </div>

        <p className="text-xs text-[#94A3B8]">
          Estos elementos se incrustan directamente en el video transmitido para que sean visibles en cualquier televisor o reproductor IPTV externo.
        </p>

        <div className={`space-y-4 ${form.overlay.enabled ? '' : 'opacity-50 pointer-events-none'}`}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="flex items-center gap-3 p-3.5 rounded-lg bg-[#0A0D12] border border-[#1E2636] cursor-pointer">
              <input
                type="checkbox"
                checked={form.overlay.showLogo}
                onChange={(e) =>
                  setForm({
                    ...form,
                    overlay: { ...form.overlay, showLogo: e.target.checked },
                  })
                }
                className="w-4 h-4 accent-[#38BDF8]"
              />
              <span className="text-sm text-white font-medium">
                Mostrar logotipo (mosca) en esquina
              </span>
            </label>

            <div>
              <label htmlFor="overlay-pos" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                Posición del logotipo
              </label>
              <select
                id="overlay-pos"
                value={form.overlay.logoPosition}
                onChange={(e) =>
                  setForm({
                    ...form,
                    overlay: {
                      ...form.overlay,
                      logoPosition: e.target.value as OverlayPosition,
                    },
                  })
                }
                className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] px-3.5 text-sm text-white"
              >
                {POSITION_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <label className="flex items-center gap-3 p-3.5 rounded-lg bg-[#0A0D12] border border-[#1E2636] cursor-pointer">
            <input
              type="checkbox"
              checked={form.overlay.showLiveBadge}
              onChange={(e) =>
                setForm({
                  ...form,
                  overlay: { ...form.overlay, showLiveBadge: e.target.checked },
                })
              }
              className="w-4 h-4 accent-[#E11D48]"
            />
            <span className="text-sm text-white font-medium">
              Mostrar insignia roja «EN VIVO» automáticamente durante transmisiones RTMP
            </span>
          </label>

          <div className="space-y-2">
            <label className="flex items-center gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={form.overlay.tickerEnabled}
                onChange={(e) =>
                  setForm({
                    ...form,
                    overlay: { ...form.overlay, tickerEnabled: e.target.checked },
                  })
                }
                className="w-4 h-4 accent-[#38BDF8]"
              />
              <span className="text-sm text-white font-medium">
                Mostrar cintillo / ticker deslizante de texto en la parte inferior
              </span>
            </label>

            <input
              type="text"
              maxLength={140}
              disabled={!form.overlay.tickerEnabled}
              value={form.overlay.tickerText}
              onChange={(e) =>
                setForm({
                  ...form,
                  overlay: { ...form.overlay, tickerText: e.target.value },
                })
              }
              placeholder="Ej: Estás viendo MI CANAL TV — Transmisión continua 24/7"
              className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#38BDF8] focus:outline-none px-3.5 text-sm text-white placeholder:text-[#475569] disabled:opacity-50"
            />
          </div>
        </div>
      </section>

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={saving}
          className="min-h-[46px] px-6 rounded-xl bg-[#E11D48] hover:bg-[#BE123C] disabled:opacity-50 text-white font-bold text-sm inline-flex items-center gap-2 transition-colors cursor-pointer"
        >
          <Save className="w-4 h-4" />
          {saving ? 'Guardando...' : 'Guardar configuración'}
        </button>
      </div>
    </form>
  );
}
