import { useRef, useState, type FormEvent } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clapperboard,
  Edit3,
  Film,
  Link2,
  Play,
  Plus,
  SearchCheck,
  Trash2,
  Upload,
  X,
  Youtube,
} from 'lucide-react';
import type {
  MediaItem,
  MediaValidationResult,
  YouTubeValidationResult,
} from '../../../shared/types.ts';
import { engineApi } from '../lib/api.ts';
import { deleteVideoFromVault, saveVideoToVault } from '../lib/localVideoVault.ts';

interface ContenidosSectionProps {
  contents: MediaItem[];
  currentMediaId: string | null;
  allowFileUploads: boolean;
  commercialEveryN: number;
  onUpdateCommercialEveryN: (everyN: number) => Promise<void>;
  onRefresh: () => Promise<void>;
  onPlayNow: (id: string) => Promise<void>;
}

function formatDuration(sec: number, isLive: boolean): string {
  if (isLive) return 'Flujo continuo';
  if (!sec || sec <= 0) return 'Desconocida';
  const total = Math.round(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function getSourceTypeBadge(item: MediaItem): { label: 'YouTube' | 'M3U8' | 'MP4'; className: string } {
  if (item.sourceType === 'youtube') {
    return {
      label: 'YouTube',
      className: 'bg-[#E11D48]/15 text-[#FDA4AF] border border-[#E11D48]/40',
    };
  }
  const lowerUrl = (item.url || '').toLowerCase();
  if (item.isLiveSource || lowerUrl.includes('.m3u8')) {
    return {
      label: 'M3U8',
      className: 'bg-[#38BDF8]/15 text-[#7DD3FC] border border-[#38BDF8]/35',
    };
  }
  return {
    label: 'MP4',
    className: 'bg-[#10B981]/15 text-[#6EE7B7] border border-[#10B981]/35',
  };
}

export function ContenidosSection({
  contents,
  currentMediaId,
  allowFileUploads,
  commercialEveryN,
  onUpdateCommercialEveryN,
  onRefresh,
  onPlayNow,
}: ContenidosSectionProps) {
  const [savingCommercialRule, setSavingCommercialRule] = useState(false);
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [coverUrl, setCoverUrl] = useState('');
  const [urlIsBumper, setUrlIsBumper] = useState(false);
  const [validating, setValidating] = useState(false);
  const [addingUrl, setAddingUrl] = useState(false);
  const [probeResult, setProbeResult] = useState<MediaValidationResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Upload state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const restoreFileInputRef = useRef<HTMLInputElement | null>(null);
  const [restoreTargetItem, setRestoreTargetItem] = useState<MediaItem | null>(null);
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadIsBumper, setUploadIsBumper] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);

  // YouTube state
  const [ytUrl, setYtUrl] = useState('');
  const [ytTitle, setYtTitle] = useState('');
  const [ytValidating, setYtValidating] = useState(false);
  const [ytAdding, setYtAdding] = useState(false);
  const [ytPreview, setYtPreview] = useState<YouTubeValidationResult | null>(null);

  // Inline editing & delete confirmation state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editCoverUrl, setEditCoverUrl] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);

  const handleValidate = async () => {
    setError(null);
    setNotice(null);
    setProbeResult(null);
    if (!url.trim()) {
      setError('Pega primero un enlace directo MP4 o M3U8.');
      return;
    }
    setValidating(true);
    try {
      const res = await engineApi.validateContentUrl(url.trim());
      setProbeResult(res);
      if (!title.trim() && res.suggestedTitle) {
        setTitle(res.suggestedTitle);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo validar el enlace.');
    } finally {
      setValidating(false);
    }
  };

  const handleAddUrl = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!url.trim()) {
      setError('Introduce una URL directa válida (MP4 o M3U8).');
      return;
    }
    setAddingUrl(true);
    try {
      const created = await engineApi.addContentUrl({
        url: url.trim(),
        title: title.trim() || undefined,
        coverUrl: coverUrl.trim() || undefined,
        enabled: true,
        isCommercial: urlIsBumper,
        isBumper: urlIsBumper,
      });
      setUrl('');
      setTitle('');
      setCoverUrl('');
      setUrlIsBumper(false);
      setProbeResult(null);
      setNotice(
        created.sourceType === 'youtube'
          ? `Video de YouTube "${created.title}" agregado a la biblioteca.`
          : `Contenido "${created.title}" agregado y verificado.`
      );
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo agregar el enlace.');
    } finally {
      setAddingUrl(false);
    }
  };

  const handleValidateYouTube = async () => {
    setError(null);
    setNotice(null);
    setYtPreview(null);
    if (!ytUrl.trim()) {
      setError('Pega primero un enlace de YouTube.');
      return;
    }
    setYtValidating(true);
    try {
      const res = await engineApi.validateYouTubeUrl(ytUrl.trim());
      setYtPreview(res);
      if (!ytTitle.trim() && res.title) {
        setYtTitle(res.title);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo validar el video de YouTube.');
    } finally {
      setYtValidating(false);
    }
  };

  const handleAddYouTube = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!ytUrl.trim()) {
      setError('Pega un enlace de YouTube antes de agregar.');
      return;
    }
    setYtAdding(true);
    try {
      const created = await engineApi.addYouTubeContent({
        url: ytUrl.trim(),
        title: ytTitle.trim() || undefined,
      });
      setYtUrl('');
      setYtTitle('');
      setYtPreview(null);
      setNotice(`Video de YouTube "${created.title}" agregado a la biblioteca.`);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo agregar el video de YouTube.');
    } finally {
      setYtAdding(false);
    }
  };

  const [uploadFileSizeMb, setUploadFileSizeMb] = useState<string | null>(null);

  const handleFileChange = async () => {
    const file = fileInputRef.current?.files?.[0];
    if (!file) return;
    setError(null);
    setNotice(null);
    setUploading(true);
    setUploadProgress(0);
    setUploadFileSizeMb((file.size / (1024 * 1024)).toFixed(1));
    try {
      const created = await engineApi.uploadContentFile(
        file,
        {
          title: uploadTitle.trim() || undefined,
          isCommercial: uploadIsBumper,
          isBumper: uploadIsBumper,
        },
        (pct) => setUploadProgress(pct)
      );
      await saveVideoToVault(created.id, file);
      setUploadTitle('');
      setUploadIsBumper(false);
      setNotice(`Archivo "${created.title}" subido, validado y guardado para recuperación automática.`);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo subir el video.');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
      setUploading(false);
      setUploadProgress(0);
      setUploadFileSizeMb(null);
    }
  };

  const handleRestoreFileChange = async () => {
    const file = restoreFileInputRef.current?.files?.[0];
    const target = restoreTargetItem;
    if (!file || !target) return;
    setError(null);
    setNotice(null);
    setBusyItemId(target.id);
    setUploading(true);
    setUploadProgress(0);
    setUploadFileSizeMb((file.size / (1024 * 1024)).toFixed(1));
    try {
      const restored = await engineApi.uploadContentFile(
        file,
        { title: target.title, coverUrl: target.coverUrl, restoreMediaId: target.id },
        (pct) => setUploadProgress(pct)
      );
      await saveVideoToVault(restored.id, file);
      setNotice(`Archivo "${restored.title}" restaurado y listo para reproducir.`);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo restaurar el archivo.');
    } finally {
      if (restoreFileInputRef.current) restoreFileInputRef.current.value = '';
      setRestoreTargetItem(null);
      setBusyItemId(null);
      setUploading(false);
      setUploadProgress(0);
      setUploadFileSizeMb(null);
    }
  };

  const startEdit = (item: MediaItem) => {
    setEditingId(item.id);
    setEditTitle(item.title);
    setEditCoverUrl(item.coverUrl);
  };

  const saveEdit = async (id: string) => {
    setError(null);
    setBusyItemId(id);
    try {
      await engineApi.patchContent(id, {
        title: editTitle.trim(),
        coverUrl: editCoverUrl.trim(),
      });
      setEditingId(null);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar el contenido.');
    } finally {
      setBusyItemId(null);
    }
  };

  const toggleEnabled = async (item: MediaItem) => {
    setError(null);
    setBusyItemId(item.id);
    try {
      await engineApi.patchContent(item.id, { enabled: !item.enabled });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cambiar el estado.');
    } finally {
      setBusyItemId(null);
    }
  };

  const toggleCommercial = async (item: MediaItem) => {
    setError(null);
    setBusyItemId(item.id);
    try {
      const nextVal = !(item.isBumper ?? item.isCommercial);
      await engineApi.patchContent(item.id, { isCommercial: nextVal, isBumper: nextVal });
      await onRefresh();
      setNotice(
        nextVal
          ? `"${item.title}" marcado como Comercial / Cortina automática.`
          : `"${item.title}" vuelto a contenido regular de la lista.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar el tipo de video.');
    } finally {
      setBusyItemId(null);
    }
  };

  const handleCommercialCadenceChange = async (value: number) => {
    setError(null);
    setSavingCommercialRule(true);
    try {
      await onUpdateCommercialEveryN(value);
      setNotice(
        value > 0
          ? `Se insertará un Comercial / Cortina automáticamente cada ${value} video(s).`
          : 'Inserción automática de comerciales/cortinas desactivada.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar la frecuencia de comerciales.');
    } finally {
      setSavingCommercialRule(false);
    }
  };

  const commercialCount = contents.filter((c) => c.enabled && c.isCommercial).length;

  const moveItem = async (index: number, direction: -1 | 1) => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= contents.length) return;
    const ids = contents.map((c) => c.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(targetIndex, 0, moved);
    setError(null);
    try {
      await engineApi.reorderContents(ids);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo reordenar la lista.');
    }
  };

  const confirmDelete = async (id: string) => {
    setError(null);
    setBusyItemId(id);
    try {
      await engineApi.deleteContent(id);
      await deleteVideoFromVault(id);
      setConfirmDeleteId(null);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar el contenido.');
    } finally {
      setBusyItemId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-extrabold text-white">Contenidos</h2>
        <p className="text-sm text-[#94A3B8] mt-1">
          Agrega enlaces directos MP4 o M3U8, sube archivos de video al servidor o incorpora videos de YouTube mediante su enlace oficial.
        </p>
      </div>

      {error && (
        <div role="alert" className="rounded-lg bg-[#E11D48]/10 border border-[#E11D48]/40 px-4 py-3 text-sm text-[#FDA4AF]">
          {error}
        </div>
      )}

      {notice && (
        <div className="rounded-lg bg-[#10B981]/10 border border-[#10B981]/35 px-4 py-3 text-sm text-[#6EE7B7] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Add Video from YouTube Card */}
      <form
        onSubmit={handleAddYouTube}
        className="bg-[#111620] border border-[#222B3B] rounded-xl p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Youtube className="w-4 h-4 text-[#F43F5E]" />
            <h3>AGREGAR VIDEO DESDE YOUTUBE</h3>
          </div>
          <span className="text-[11px] text-[#94A3B8]">
            Reproducción integrada oficial · Sin descargar MP4
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
          <div className="lg:col-span-7">
            <label htmlFor="youtube-url" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
              Pegar enlace de YouTube
            </label>
            <input
              id="youtube-url"
              type="url"
              required
              value={ytUrl}
              onChange={(e) => {
                setYtUrl(e.target.value);
                setYtPreview(null);
              }}
              placeholder="https://www.youtube.com/watch?v=... · https://youtu.be/... · https://www.youtube.com/shorts/..."
              className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#E11D48] focus:outline-none px-3.5 text-sm font-mono-tabular text-white placeholder:text-[#475569]"
            />
          </div>

          <div className="lg:col-span-5">
            <label htmlFor="youtube-title" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
              Título del video (opcional)
            </label>
            <input
              id="youtube-title"
              type="text"
              maxLength={160}
              value={ytTitle}
              onChange={(e) => setYtTitle(e.target.value)}
              placeholder="Se detecta automáticamente al validar"
              className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#E11D48] focus:outline-none px-3.5 text-sm text-white placeholder:text-[#475569]"
            />
          </div>
        </div>

        {ytPreview && (
          <div className="rounded-xl bg-[#0A0D12] border border-[#10B981]/35 p-3.5 flex flex-col sm:flex-row items-start sm:items-center gap-4">
            <img
              src={ytPreview.thumbnailUrl}
              alt={ytTitle.trim() || ytPreview.title}
              className="w-full sm:w-40 aspect-video rounded-lg object-cover border border-[#222B3B] shrink-0 bg-black"
            />
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-[#E11D48]/15 text-[#FDA4AF] border border-[#E11D48]/40">
                  YouTube
                </span>
                <span className="text-[11px] font-mono-tabular text-[#94A3B8]">
                  ID: {ytPreview.videoId}
                </span>
              </div>
              <div className="text-sm font-bold text-white break-words">
                {ytTitle.trim() || ytPreview.title}
              </div>
              <p className="text-xs text-[#6EE7B7]">{ytPreview.message}</p>
            </div>
          </div>
        )}

        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            disabled={ytValidating || ytAdding}
            onClick={() => void handleValidateYouTube()}
            className="min-h-[44px] px-4 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] disabled:opacity-50 text-sm font-semibold text-white inline-flex items-center gap-2 transition-colors cursor-pointer"
          >
            <SearchCheck className="w-4 h-4 text-[#F43F5E]" />
            {ytValidating ? 'Validando video...' : 'VALIDAR VIDEO'}
          </button>

          <button
            type="submit"
            disabled={ytAdding || ytValidating}
            className="min-h-[44px] px-5 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] disabled:opacity-50 text-sm font-bold text-white inline-flex items-center gap-2 transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            {ytAdding ? 'Agregando...' : 'AGREGAR A LA BIBLIOTECA'}
          </button>
        </div>
      </form>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Add Direct URL Form */}
        <form
          onSubmit={handleAddUrl}
          className="lg:col-span-7 bg-[#111620] border border-[#222B3B] rounded-xl p-5 space-y-4"
        >
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Link2 className="w-4 h-4 text-[#38BDF8]" />
            <h3>Agregar video o flujo por enlace directo (MP4 / M3U8)</h3>
          </div>

          <div>
            <label htmlFor="media-url" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
              Enlace directo de video o transmisión HLS
            </label>
            <input
              id="media-url"
              type="url"
              required
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                setProbeResult(null);
              }}
              placeholder="https://servidor.com/video.mp4 o https://servidor.com/stream.m3u8"
              className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#38BDF8] focus:outline-none px-3.5 text-sm font-mono-tabular text-white placeholder:text-[#475569]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="media-title" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                Título (opcional)
              </label>
              <input
                id="media-title"
                type="text"
                maxLength={160}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Se sugiere al validar"
                className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#38BDF8] focus:outline-none px-3.5 text-sm text-white placeholder:text-[#475569]"
              />
            </div>

            <div>
              <label htmlFor="media-cover" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                URL de portada (opcional)
              </label>
              <input
                id="media-cover"
                type="url"
                maxLength={1000}
                value={coverUrl}
                onChange={(e) => setCoverUrl(e.target.value)}
                placeholder="https://servidor.com/portada.jpg"
                className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] focus:border-[#38BDF8] focus:outline-none px-3.5 text-sm font-mono-tabular text-white placeholder:text-[#475569]"
              />
            </div>
          </div>

          {probeResult && (
            <div className="rounded-lg bg-[#10B981]/10 border border-[#10B981]/30 p-3.5 text-xs text-[#A7F3D0] space-y-1">
              <div className="font-semibold text-white">{probeResult.message}</div>
              {probeResult.videoCodec === 'youtube' ? (
                <div className="text-[#6EE7B7]">
                  Video de YouTube detectado automáticamente · Se agregará con reproductor oficial integrado.
                </div>
              ) : (
                <div className="font-mono-tabular text-[#6EE7B7]">
                  {probeResult.width}×{probeResult.height} · Video: {probeResult.videoCodec.toUpperCase()} · Audio:{' '}
                  {probeResult.hasAudio ? probeResult.audioCodec.toUpperCase() : 'Sin pista (se inyectará silencio AAC)'} · Duración:{' '}
                  {formatDuration(probeResult.durationSec, probeResult.isLiveSource)}
                </div>
              )}
            </div>
          )}

          <label className="flex items-center gap-2.5 text-xs text-[#CBD5E1] cursor-pointer">
            <input
              type="checkbox"
              checked={urlIsBumper}
              onChange={(e) => setUrlIsBumper(e.target.checked)}
              className="w-4 h-4 accent-[#F59E0B]"
            />
            <span>Marcar como <strong className="text-[#FDE68A]">Comercial / Cortina</strong> (rotación automática)</span>
          </label>

          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled={validating || addingUrl}
              onClick={() => void handleValidate()}
              className="min-h-[44px] px-4 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] disabled:opacity-50 text-sm font-semibold text-white inline-flex items-center gap-2 transition-colors cursor-pointer"
            >
              <SearchCheck className="w-4 h-4 text-[#38BDF8]" />
              {validating ? 'Validando enlace...' : 'Validar enlace'}
            </button>

            <button
              type="submit"
              disabled={addingUrl || validating}
              className="min-h-[44px] px-5 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] disabled:opacity-50 text-sm font-bold text-white inline-flex items-center gap-2 transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              {addingUrl ? 'Agregando...' : 'Agregar a la biblioteca'}
            </button>
          </div>
        </form>

        {/* Optional Local File Upload */}
        <div className="lg:col-span-5 bg-[#111620] border border-[#222B3B] rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Upload className="w-4 h-4 text-[#10B981]" />
            <h3>Subida directa al servidor</h3>
          </div>

          {allowFileUploads ? (
            <div className="space-y-3">
              <p className="text-xs text-[#94A3B8] leading-relaxed">
                Sube archivos MP4, MKV, MOV o TS directo al disco local del motor (no utiliza almacenamiento de Firebase).
              </p>

              <div>
                <label htmlFor="upload-title" className="block text-xs font-semibold text-[#CBD5E1] mb-1.5">
                  Título personalizado (opcional)
                </label>
                <input
                  id="upload-title"
                  type="text"
                  maxLength={160}
                  disabled={uploading}
                  value={uploadTitle}
                  onChange={(e) => setUploadTitle(e.target.value)}
                  placeholder="Usa el nombre del archivo si se deja vacío"
                  className="w-full min-h-[44px] rounded-lg bg-[#0A0D12] border border-[#263042] px-3.5 text-sm text-white placeholder:text-[#475569]"
                />
              </div>

              <label className="flex items-center gap-2.5 text-xs text-[#CBD5E1] cursor-pointer">
                <input
                  type="checkbox"
                  disabled={uploading}
                  checked={uploadIsBumper}
                  onChange={(e) => setUploadIsBumper(e.target.checked)}
                  className="w-4 h-4 accent-[#F59E0B]"
                />
                <span>Marcar como <strong className="text-[#FDE68A]">Comercial / Cortina</strong></span>
              </label>

              <input
                ref={fileInputRef}
                type="file"
                accept=".mp4,.mkv,.mov,.webm,.ts,.m4v,.flv,.3gp,.avi,.mpeg,.mpg,.ogv,video/*"
                disabled={uploading}
                onChange={() => void handleFileChange()}
                className="block w-full text-xs text-[#94A3B8] file:mr-3 file:min-h-[44px] file:px-4 file:rounded-lg file:border file:border-[#2B374D] file:bg-[#1A2232] file:text-white file:font-semibold hover:file:bg-[#242F44] file:cursor-pointer cursor-pointer"
              />

              {uploading && (
                <div className="space-y-1.5 pt-1">
                  <div className="flex justify-between text-xs font-mono-tabular text-[#CBD5E1]">
                    <span>
                      {uploadProgress < 100
                        ? `Subiendo video${uploadFileSizeMb ? ` (${uploadFileSizeMb} MB)` : ''}...`
                        : 'Validando archivo con ffprobe...'}
                    </span>
                    <span>{uploadProgress}%</span>
                  </div>
                  <div className="h-2 rounded-full bg-[#0A0D12] overflow-hidden border border-[#1E2636]">
                    <div
                      className="h-full bg-[#10B981] transition-all duration-150"
                      style={{ width: `${uploadProgress}%` }}
                    />
                  </div>
                </div>
              )}
            </div>
          ) : (
            <p className="text-xs text-[#94A3B8] leading-relaxed">
              La subida directa de archivos está deshabilitada en este servidor (<code className="text-[#CBD5E1]">ALLOW_FILE_UPLOADS=false</code>). Usa enlaces directos MP4 o M3U8.
            </p>
          )}
        </div>
      </div>

      {/* Playlist Library */}
      <section className="bg-[#111620] border border-[#222B3B] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1E2636] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Film className="w-4 h-4 text-[#94A3B8]" />
            <h3 className="text-sm font-bold text-white">
              Lista circular de contenidos ({contents.length})
            </h3>
            <span className="text-xs text-[#64748B]">
              · El orden define la reproducción automática continua
            </span>
          </div>

          {/* Commercial / Bumper Auto-Insertion Control */}
          <div className="flex flex-wrap items-center gap-2.5 bg-[#0A0D12] border border-[#222B3B] rounded-lg px-3 py-2">
            <Clapperboard className="w-4 h-4 text-[#F59E0B] shrink-0" />
            <label htmlFor="commercial-cadence" className="text-xs font-semibold text-[#CBD5E1]">
              Comercial / Cortina automático:
            </label>
            <select
              id="commercial-cadence"
              disabled={savingCommercialRule}
              value={commercialEveryN}
              onChange={(e) => void handleCommercialCadenceChange(Number(e.target.value))}
              className="min-h-[34px] rounded-md bg-[#111620] border border-[#2B374D] px-2.5 text-xs font-semibold text-white focus:border-[#F59E0B] focus:outline-none cursor-pointer"
            >
              <option value={0}>Desactivado</option>
              <option value={1}>Cada 1 video</option>
              <option value={2}>Cada 2 videos</option>
              <option value={3}>Cada 3 videos</option>
              <option value={4}>Cada 4 videos</option>
              <option value={5}>Cada 5 videos</option>
              <option value={10}>Cada 10 videos</option>
            </select>
            <span className="text-[11px] font-mono-tabular text-[#FDE68A]">
              {commercialCount} marcada(s)
            </span>
          </div>
        </div>

        {contents.length === 0 ? (
          <div className="p-8 text-center text-sm text-[#94A3B8]">
            Todavía no hay contenidos en el canal. Agrega un enlace directo MP4/M3U8 o sube un archivo de video.
          </div>
        ) : (
          <ul className="divide-y divide-[#1C2433]">
            {contents.map((item, idx) => {
              const isCurrent = item.id === currentMediaId;
              const isEditing = editingId === item.id;
              const isConfirmingDelete = confirmDeleteId === item.id;

              return (
                <li
                  key={item.id}
                  className={`p-4 sm:px-5 transition-colors ${
                    isCurrent ? 'bg-[#E11D48]/8' : 'hover:bg-[#151C29]'
                  }`}
                >
                  {isEditing ? (
                    <div className="space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <input
                          type="text"
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          placeholder="Título del contenido"
                          className="min-h-[42px] rounded-lg bg-[#0A0D12] border border-[#2B374D] px-3 text-sm text-white"
                        />
                        <input
                          type="url"
                          value={editCoverUrl}
                          onChange={(e) => setEditCoverUrl(e.target.value)}
                          placeholder="URL de portada (opcional)"
                          className="min-h-[42px] rounded-lg bg-[#0A0D12] border border-[#2B374D] px-3 text-sm font-mono-tabular text-white"
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busyItemId === item.id}
                          onClick={() => void saveEdit(item.id)}
                          className="min-h-[40px] px-4 rounded-lg bg-[#10B981] text-[#04130D] text-xs font-bold cursor-pointer"
                        >
                          Guardar cambios
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="min-h-[40px] px-3 rounded-lg bg-[#1A2232] text-xs font-medium text-[#CBD5E1] inline-flex items-center gap-1 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                          Cancelar
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                      <div className="flex items-start gap-3 min-w-0">
                        <div className="w-8 h-8 rounded-lg bg-[#0A0D12] border border-[#222B3B] flex items-center justify-center text-xs font-mono-tabular text-[#94A3B8] shrink-0 mt-0.5">
                          {idx + 1}
                        </div>

                        {item.coverUrl && (
                          <img
                            src={item.coverUrl}
                            alt={item.title}
                            className="w-20 sm:w-24 aspect-video rounded-lg object-cover border border-[#222B3B] shrink-0 bg-black mt-0.5"
                          />
                        )}

                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            {(() => {
                              const badge = getSourceTypeBadge(item);
                              return (
                                <span
                                  className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider shrink-0 ${badge.className}`}
                                >
                                  {badge.label}
                                </span>
                              );
                            })()}
                            <span className="text-sm font-bold text-white break-words">
                              {item.title}
                            </span>
                            {item.isCommercial && (
                              <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-[#F59E0B]/15 text-[#FDE68A] border border-[#F59E0B]/40 shrink-0">
                                COMERCIAL / CORTINA
                              </span>
                            )}
                            {isCurrent && (
                              <span className="text-xs font-bold text-[#F43F5E]">
                                · EMITIENDO AHORA
                              </span>
                            )}
                            {item.fileMissing && (
                              <span className="text-xs font-semibold text-[#F59E0B]">
                                · Pendiente de restaurar archivo
                              </span>
                            )}
                            {!item.enabled && (
                              <span className="text-xs font-medium text-[#64748B]">
                                · Deshabilitado
                              </span>
                            )}
                          </div>

                          <div className="text-xs text-[#94A3B8] font-mono-tabular flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            {item.sourceType === 'youtube' ? (
                              <>
                                <span>Reproductor oficial YouTube en parrilla</span>
                                {item.durationSec > 0 && (
                                  <>
                                    <span className="text-[#475569]">·</span>
                                    <span>{formatDuration(item.durationSec, false)}</span>
                                  </>
                                )}
                                {item.youtubeVideoId && (
                                  <>
                                    <span className="text-[#475569]">·</span>
                                    <span>ID: {item.youtubeVideoId}</span>
                                  </>
                                )}
                              </>
                            ) : (
                              <>
                                <span>{formatDuration(item.durationSec, item.isLiveSource)}</span>
                                <span className="text-[#475569]">·</span>
                                <span>
                                  {item.width}×{item.height}
                                </span>
                                <span className="text-[#475569]">·</span>
                                <span>
                                  {item.videoCodec.toUpperCase()} / {item.hasAudio ? item.audioCodec.toUpperCase() : 'SIN AUDIO'}
                                </span>
                                <span className="text-[#475569]">·</span>
                                <span>{item.sourceType === 'upload' ? 'Archivo local' : 'URL directa'}</span>
                              </>
                            )}
                          </div>

                          <div className="text-[11px] font-mono-tabular text-[#64748B] truncate max-w-xl">
                            {item.url}
                          </div>
                        </div>
                      </div>

                      {/* Item Actions */}
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {item.fileMissing ? (
                          <button
                            type="button"
                            disabled={uploading || busyItemId === item.id}
                            onClick={() => {
                              setRestoreTargetItem(item);
                              restoreFileInputRef.current?.click();
                            }}
                            className="min-h-[40px] px-3 rounded-lg bg-[#F59E0B] hover:bg-[#D97706] disabled:opacity-40 text-xs font-bold text-[#090C11] inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Upload className="w-3.5 h-3.5" />
                            Restaurar archivo
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={!item.enabled || busyItemId === item.id}
                            onClick={() => void onPlayNow(item.id)}
                            className="min-h-[40px] px-3 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] disabled:opacity-40 text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Play className="w-3.5 h-3.5 fill-current" />
                            Emitir ahora
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={busyItemId === item.id}
                          onClick={() => void toggleEnabled(item)}
                          className="min-h-[40px] px-3 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-xs font-medium text-[#CBD5E1] cursor-pointer"
                        >
                          {item.enabled ? 'Pausar' : 'Activar'}
                        </button>

                        {item.sourceType !== 'youtube' && !item.isLiveSource && (
                          <button
                            type="button"
                            disabled={busyItemId === item.id}
                            onClick={() => void toggleCommercial(item)}
                            title="Marcar o desmarcar este video corto como Comercial / Cortina automática"
                            className={`min-h-[40px] px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                              item.isCommercial
                                ? 'bg-[#F59E0B]/20 hover:bg-[#F59E0B]/30 border-[#F59E0B]/50 text-[#FDE68A]'
                                : 'bg-[#1A2232] hover:bg-[#242F44] border-[#2B374D] text-[#94A3B8] hover:text-white'
                            }`}
                          >
                            <Clapperboard className="w-3.5 h-3.5" />
                            {item.isCommercial ? 'Comercial ✓' : 'Comercial'}
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => void moveItem(idx, -1)}
                          aria-label="Subir en la lista"
                          className="min-w-[40px] min-h-[40px] rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] disabled:opacity-30 text-[#CBD5E1] inline-flex items-center justify-center cursor-pointer"
                        >
                          <ArrowUp className="w-4 h-4" />
                        </button>

                        <button
                          type="button"
                          disabled={idx === contents.length - 1}
                          onClick={() => void moveItem(idx, 1)}
                          aria-label="Bajar en la lista"
                          className="min-w-[40px] min-h-[40px] rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] disabled:opacity-30 text-[#CBD5E1] inline-flex items-center justify-center cursor-pointer"
                        >
                          <ArrowDown className="w-4 h-4" />
                        </button>

                        <button
                          type="button"
                          onClick={() => startEdit(item)}
                          aria-label="Editar contenido"
                          className="min-w-[40px] min-h-[40px] rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-[#CBD5E1] inline-flex items-center justify-center cursor-pointer"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>

                        {isConfirmingDelete ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busyItemId === item.id}
                              onClick={() => void confirmDelete(item.id)}
                              className="min-h-[40px] px-3 rounded-lg bg-[#E11D48] text-xs font-bold text-white cursor-pointer"
                            >
                              Confirmar
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="min-h-[40px] px-2.5 rounded-lg bg-[#1A2232] text-xs text-[#CBD5E1] cursor-pointer"
                            >
                              No
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(item.id)}
                            aria-label="Eliminar contenido"
                            className="min-w-[40px] min-h-[40px] rounded-lg bg-[#1A2232] hover:bg-[#3A1923] border border-[#2B374D] text-[#FDA4AF] inline-flex items-center justify-center cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <input
        ref={restoreFileInputRef}
        type="file"
        accept="video/mp4,video/x-matroska,video/quicktime,video/mp2t,.mp4,.mkv,.mov,.ts"
        onChange={() => void handleRestoreFileChange()}
        className="sr-only"
      />
    </div>
  );
}
