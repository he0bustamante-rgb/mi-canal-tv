import { useEffect, useState, type FormEvent } from 'react';
import {
  CalendarClock,
  Check,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  AiPlanResponse,
  MediaItem,
  ScheduleBlock,
  ScheduleTargetType,
  UserRole,
} from '../../../shared/types.ts';
import { engineApi } from '../lib/api.ts';

interface ProgramacionSectionProps {
  role: UserRole;
  schedule: ScheduleBlock[];
  contents: MediaItem[];
  channelLocalDate: string;
  timezone: string;
  aiConfigured: boolean;
  onRefresh: () => Promise<void>;
}

export function ProgramacionSection({
  role,
  schedule,
  contents,
  channelLocalDate,
  timezone,
  aiConfigured,
  onRefresh,
}: ProgramacionSectionProps) {
  const [title, setTitle] = useState('');
  const [date, setDate] = useState(channelLocalDate);
  const [startTime, setStartTime] = useState('20:00');
  const [targetType, setTargetType] = useState<ScheduleTargetType>('item');
  const [mediaId, setMediaId] = useState(contents[0]?.id || '');
  const [durationMin, setDurationMin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!mediaId && contents.length > 0) {
      setMediaId(contents[0].id);
    }
  }, [contents, mediaId]);

  useEffect(() => {
    if (!date && channelLocalDate) {
      setDate(channelLocalDate);
    }
  }, [channelLocalDate, date]);

  // Optional Gemini AI Planner
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiApplying, setAiApplying] = useState(false);
  const [aiPlan, setAiPlan] = useState<AiPlanResponse | null>(null);

  const enabledContents = contents.filter((c) => c.enabled);
  const mediaById = new Map(contents.map((c) => [c.id, c]));

  const handleCreateBlock = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    if (targetType === 'item' && !mediaId) {
      setError('Selecciona un contenido de la biblioteca para este bloque.');
      return;
    }

    setSubmitting(true);
    try {
      await engineApi.createScheduleBlock({
        title: title.trim(),
        date: date || channelLocalDate,
        startTime,
        targetType,
        mediaId: targetType === 'item' ? mediaId : null,
        durationMin: durationMin ? Number(durationMin) : null,
        enabled: true,
      });
      setTitle('');
      setDurationMin('');
      setNotice('Bloque de programación guardado en la parrilla.');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear el bloque.');
    } finally {
      setSubmitting(false);
    }
  };

  const toggleBlock = async (block: ScheduleBlock) => {
    setError(null);
    try {
      await engineApi.patchScheduleBlock(block.id, { enabled: !block.enabled });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar el bloque.');
    }
  };

  const deleteBlock = async (id: string) => {
    setError(null);
    try {
      await engineApi.deleteScheduleBlock(id);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar el bloque.');
    }
  };

  const handleAskAi = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setAiPlan(null);
    if (aiPrompt.trim().length < 4) {
      setError('Describe en pocas palabras cómo deseas organizar la programación.');
      return;
    }
    setAiLoading(true);
    try {
      const plan = await engineApi.planScheduleWithAi(aiPrompt.trim());
      setAiPlan(plan);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo consultar el asistente Gemini.');
    } finally {
      setAiLoading(false);
    }
  };

  const handleApplyAiPlan = async () => {
    if (!aiPlan || aiPlan.blocks.length === 0) return;
    setError(null);
    setNotice(null);
    setAiApplying(true);
    try {
      const res = await engineApi.applyAiSchedule(aiPlan.blocks, false);
      setAiPlan(null);
      setAiPrompt('');
      setNotice(`Se aplicaron ${res.appliedCount} bloque(s) propuestos a la programación real.`);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo aplicar la parrilla propuesta.');
    } finally {
      setAiApplying(false);
    }
  };

  const sortedSchedule = [...schedule].sort((a, b) =>
    `${a.date}T${a.startTime}`.localeCompare(`${b.date}T${b.startTime}`)
  );

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-extrabold text-white">Programación</h2>
        <p className="text-sm text-[#94A3B8] mt-1">
          Define horarios exactos en la zona horaria del canal (<span className="font-mono-tabular text-[#CBD5E1]">{timezone}</span>). El motor cambia automáticamente a cada bloque programado y actualiza la guía <code className="text-[#CBD5E1]">/epg.xml</code>.
        </p>
      </div>

      {error && (
        <div role="alert" className="rounded-lg bg-[#E11D48]/10 border border-[#E11D48]/40 px-4 py-3 text-sm text-[#FDA4AF]">
          {error}
        </div>
      )}

      {notice && (
        <div className="rounded-lg bg-[#10B981]/10 border border-[#10B981]/35 px-4 py-3 text-sm text-[#6EE7B7] flex items-center gap-2">
          <Check className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Manual Schedule Form */}
        <form
          onSubmit={handleCreateBlock}
          className={`${role === 'owner' ? 'lg:col-span-7' : 'lg:col-span-12'} bg-[#111620] border border-[#222B3B] rounded-xl p-5 space-y-4`}
        >
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <CalendarClock className="w-4 h-4 text-[#38BDF8]" />
            <h3>Nuevo bloque programado</h3>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label htmlFor="sch-title" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                Nombre del programa o bloque
              </label>
              <input
                id="sch-title"
                type="text"
                required
                maxLength={120}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ej: Noticiero Central"
                className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#38BDF8] focus:outline-none px-3.5 text-sm text-white placeholder:text-[#475569]"
              />
            </div>

            <div>
              <label htmlFor="sch-date" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                Fecha ({timezone})
              </label>
              <input
                id="sch-date"
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] px-3.5 text-sm font-mono-tabular text-white"
              />
            </div>

            <div>
              <label htmlFor="sch-time" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                Hora de inicio (24h)
              </label>
              <input
                id="sch-time"
                type="time"
                required
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] px-3.5 text-sm font-mono-tabular text-white"
              />
            </div>

            <div>
              <label htmlFor="sch-type" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                Qué emitir
              </label>
              <select
                id="sch-type"
                value={targetType}
                onChange={(e) => setTargetType(e.target.value as ScheduleTargetType)}
                className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] px-3.5 text-sm text-white"
              >
                <option value="item">Contenido específico</option>
                <option value="playlist">Lista continua desde el inicio</option>
              </select>
            </div>

            <div>
              <label htmlFor="sch-dur" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                Duración estimada en min (opcional)
              </label>
              <input
                id="sch-dur"
                type="number"
                min={1}
                max={1440}
                value={durationMin}
                onChange={(e) => setDurationMin(e.target.value)}
                placeholder="Ej: 60"
                className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] px-3.5 text-sm font-mono-tabular text-white placeholder:text-[#475569]"
              />
            </div>

            {targetType === 'item' && (
              <div className="sm:col-span-2">
                <label htmlFor="sch-media" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                  Contenido de tu biblioteca
                </label>
                <select
                  id="sch-media"
                  value={mediaId}
                  onChange={(e) => setMediaId(e.target.value)}
                  className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] px-3.5 text-sm text-white"
                >
                  <option value="">Selecciona un contenido...</option>
                  {contents.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title} {!c.enabled ? '(pausado)' : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="min-h-[44px] px-5 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] disabled:opacity-50 text-sm font-bold text-white inline-flex items-center gap-2 transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            {submitting ? 'Guardando...' : 'Agregar bloque a la parrilla'}
          </button>
        </form>

        {/* Optional Gemini AI Schedule Assistant (Owner only) */}
        {role === 'owner' && (
          <section className="lg:col-span-5 bg-[#111620] border border-[#222B3B] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold text-white">
                <Sparkles className="w-4 h-4 text-[#F59E0B]" />
                <h3>Asistente de parrilla (Gemini IA opcional)</h3>
              </div>
              <span className={`text-xs font-semibold ${aiConfigured ? 'text-[#10B981]' : 'text-[#64748B]'}`}>
                {aiConfigured ? 'Disponible' : 'No configurado'}
              </span>
            </div>

            {aiConfigured ? (
              <form onSubmit={handleAskAi} className="space-y-3">
                <p className="text-xs text-[#94A3B8] leading-relaxed">
                  Propone horarios usando únicamente los contenidos reales activos en tu biblioteca (los identificadores inventados se descartan automáticamente).
                </p>
                <textarea
                  rows={3}
                  maxLength={600}
                  value={aiPrompt}
                  onChange={(e) => setAiPrompt(e.target.value)}
                  placeholder="Ej: Organiza la programación de hoy entre las 18:00 y 22:00 alternando los videos activos."
                  className="w-full rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#F59E0B] focus:outline-none px-3.5 py-2.5 text-sm text-white placeholder:text-[#475569]"
                />
                <button
                  type="submit"
                  disabled={aiLoading || enabledContents.length === 0}
                  className="w-full min-h-[44px] rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2F3C54] disabled:opacity-45 text-sm font-semibold text-white inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <Sparkles className="w-4 h-4 text-[#F59E0B]" />
                  {aiLoading ? 'Consultando Gemini...' : 'Proponer programación'}
                </button>
              </form>
            ) : (
              <p className="text-xs text-[#94A3B8] leading-relaxed">
                Esta función es 100% opcional y el canal funciona completo sin ella. Para habilitarla en el servidor, define la variable de entorno <code className="text-[#CBD5E1]">GEMINI_API_KEY</code> en tu entorno o panel de secretos.
              </p>
            )}

            {aiPlan && (
              <div className="pt-3 border-t border-[#1E2636] space-y-3">
                <div className="text-xs text-[#CBD5E1]">
                  <strong className="text-white block mb-0.5">Propuesta ({aiPlan.model})</strong>
                  <span>{aiPlan.summary}</span>
                  {aiPlan.discardedCount > 0 && (
                    <span className="block mt-1 text-[#F59E0B]">
                      Se descartaron {aiPlan.discardedCount} bloque(s) por no coincidir con contenidos reales.
                    </span>
                  )}
                </div>

                <ul className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {aiPlan.blocks.map((b, i) => (
                    <li
                      key={`${b.date}-${b.startTime}-${i}`}
                      className="rounded-lg bg-[#0A0D12] border border-[#1E2636] p-2.5 text-xs space-y-0.5"
                    >
                      <div className="font-semibold text-white">
                        {b.date} · {b.startTime} — {b.title}
                      </div>
                      <div className="text-[#94A3B8]">
                        {b.targetType === 'item' && b.mediaId
                          ? mediaById.get(b.mediaId)?.title || b.mediaId
                          : 'Lista continua'}
                      </div>
                    </li>
                  ))}
                </ul>

                {aiPlan.blocks.length > 0 && (
                  <button
                    type="button"
                    disabled={aiApplying}
                    onClick={() => void handleApplyAiPlan()}
                    className="w-full min-h-[44px] rounded-lg bg-[#10B981] hover:bg-[#059669] disabled:opacity-50 text-[#04130D] font-bold text-sm cursor-pointer"
                  >
                    {aiApplying ? 'Aplicando...' : 'Aplicar parrilla propuesta'}
                  </button>
                )}
              </div>
            )}
          </section>
        )}
      </div>

      {/* Scheduled Blocks List */}
      <section className="bg-[#111620] border border-[#222B3B] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1E2636] flex items-center justify-between">
          <h3 className="text-sm font-bold text-white">
            Bloques programados ({sortedSchedule.length})
          </h3>
          <span className="text-xs font-mono-tabular text-[#64748B]">Hoy: {channelLocalDate}</span>
        </div>

        {sortedSchedule.length === 0 ? (
          <div className="p-8 text-center text-sm text-[#94A3B8]">
            No hay bloques horarios creados. Sin bloques activos, el motor reproduce tu lista circular de Contenidos en bucle.
          </div>
        ) : (
          <ul className="divide-y divide-[#1C2433]">
            {sortedSchedule.map((block) => {
              const targetTitle =
                block.targetType === 'playlist'
                  ? 'Lista continua'
                  : block.mediaId
                    ? mediaById.get(block.mediaId)?.title || 'Contenido eliminado'
                    : 'Sin asignar';

              return (
                <li
                  key={block.id}
                  className="p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono-tabular text-sm font-bold text-[#38BDF8]">
                        {block.date} {block.startTime}
                      </span>
                      <span className="text-sm font-bold text-white">{block.title}</span>
                      {!block.enabled && (
                        <span className="text-xs text-[#64748B]">· Pausado</span>
                      )}
                    </div>
                    <div className="text-xs text-[#94A3B8]">
                      {targetTitle}
                      {block.durationMin ? ` · ${block.durationMin} min` : ''}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void toggleBlock(block)}
                      className="min-h-[40px] px-3 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-xs font-medium text-[#CBD5E1] cursor-pointer"
                    >
                      {block.enabled ? 'Pausar' : 'Activar'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void deleteBlock(block.id)}
                      aria-label="Eliminar bloque"
                      className="min-w-[40px] min-h-[40px] rounded-lg bg-[#1A2232] hover:bg-[#3A1923] border border-[#2B374D] text-[#FDA4AF] inline-flex items-center justify-center cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
