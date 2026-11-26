import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import type { MediaValidationResult } from '../../shared/types.ts';

const execFileAsync = promisify(execFile);

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: {
    duration?: string;
    format_name?: string;
  };
}

function suggestTitleFromInput(source: string): string {
  try {
    if (/^https?:\/\//i.test(source)) {
      const parsed = new URL(source);
      const seg = parsed.pathname.split('/').filter(Boolean).pop() || parsed.hostname;
      return decodeURIComponent(seg)
        .replace(/\.[a-z0-9]{2,5}$/i, '')
        .replace(/[-_]+/g, ' ')
        .trim()
        .slice(0, 120) || 'Contenido directo';
    }
    const base = path.basename(source, path.extname(source));
    return base.replace(/[-_]+/g, ' ').trim().slice(0, 120) || 'Video subido';
  } catch {
    return 'Contenido de video';
  }
}

export async function probeMediaWithFfprobe(
  inputPathOrUrl: string,
  options: { timeoutMs?: number } = {}
): Promise<MediaValidationResult> {
  const isHttp = /^https?:\/\//i.test(inputPathOrUrl);
  const timeoutMs = options.timeoutMs ?? (isHttp ? 15000 : 30000);

  const args: string[] = [
    '-v',
    'error',
    ...(isHttp ? ['-rw_timeout', '8000000', '-user_agent', 'MiCanalTV-Probe/1.0'] : []),
    '-show_entries',
    'format=duration,format_name:stream=codec_type,codec_name,width,height',
    '-of',
    'json',
    inputPathOrUrl,
  ];

  let stdout = '';
  try {
    const res = await execFileAsync('ffprobe', args, {
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
    });
    stdout = res.stdout;
  } catch (err: unknown) {
    const stderr =
      err && typeof err === 'object' && 'stderr' in err
        ? String((err as { stderr?: string }).stderr || '')
        : '';
    const detail = stderr.trim().split('\n').pop() || 'No se pudo acceder o decodificar el archivo/enlace.';
    throw new Error(`Validación ffprobe fallida: ${detail.slice(0, 220)}`);
  }

  let parsed: FfprobeOutput;
  try {
    parsed = JSON.parse(stdout) as FfprobeOutput;
  } catch {
    throw new Error('ffprobe no devolvió metadatos legibles.');
  }

  const streams = parsed.streams || [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');

  if (!videoStream) {
    throw new Error('El origen no contiene ninguna pista de video válida.');
  }

  const rawDuration = Number(parsed.format?.duration);
  const durationSec = Number.isFinite(rawDuration) && rawDuration > 0 ? Math.round(rawDuration) : 0;
  const formatName = String(parsed.format?.format_name || '').toLowerCase();
  const isLiveSource =
    isHttp &&
    (formatName.includes('hls') ||
      inputPathOrUrl.toLowerCase().includes('.m3u8')) &&
    durationSec === 0;

  const width = Number(videoStream.width) || 0;
  const height = Number(videoStream.height) || 0;
  const videoCodec = String(videoStream.codec_name || 'desconocido');
  const audioCodec = audioStream ? String(audioStream.codec_name || 'desconocido') : 'sin audio';

  return {
    valid: true,
    durationSec,
    videoCodec,
    audioCodec,
    hasAudio: Boolean(audioStream),
    width,
    height,
    isLiveSource,
    suggestedTitle: suggestTitleFromInput(inputPathOrUrl),
    message: `Video válido (${videoCodec}${width && height ? ` ${width}x${height}` : ''}${durationSec ? ` · ${durationSec}s` : ' · flujo continuo'}).`,
  };
}
