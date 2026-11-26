import type { YouTubeValidationResult } from '../../shared/types.ts';

const YOUTUBE_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

const ALLOWED_YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

/**
 * Extracts a strictly validated 11-character YouTube video ID from standard,
 * short (youtu.be), Shorts, Embed, or Live YouTube URLs.
 */
export function extractYouTubeVideoId(rawUrl: string): string | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 1000) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_YOUTUBE_HOSTS.has(host)) {
    return null;
  }

  let candidate: string | null = null;

  if (host === 'youtu.be' || host === 'www.youtu.be') {
    const seg = parsed.pathname.split('/').filter(Boolean)[0] || '';
    candidate = seg;
  } else {
    const pathParts = parsed.pathname.split('/').filter(Boolean);
    if (pathParts[0] === 'watch' || pathParts.length === 0) {
      candidate = parsed.searchParams.get('v');
    } else if (
      (pathParts[0] === 'shorts' ||
        pathParts[0] === 'embed' ||
        pathParts[0] === 'live' ||
        pathParts[0] === 'v') &&
      pathParts[1]
    ) {
      candidate = pathParts[1];
    } else if (parsed.searchParams.get('v')) {
      candidate = parsed.searchParams.get('v');
    }
  }

  if (!candidate) return null;
  const cleanId = candidate.trim();
  return YOUTUBE_ID_RE.test(cleanId) ? cleanId : null;
}

export function buildYouTubeThumbnailUrl(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

export function buildYouTubeCanonicalUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

export function buildYouTubeEmbedUrl(videoId: string): string {
  return `https://www.youtube.com/embed/${videoId}`;
}

interface YouTubeOEmbedResponse {
  title?: string;
  author_name?: string;
  thumbnail_url?: string;
}

function normalizeThumbnailUrl(raw: string | undefined, videoId: string): string {
  if (raw && typeof raw === 'string') {
    try {
      const parsed = new URL(raw);
      if (
        (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
        (parsed.hostname === 'i.ytimg.com' || parsed.hostname === 'i9.ytimg.com')
      ) {
        return parsed.toString();
      }
    } catch {
      // fallback below
    }
  }
  return buildYouTubeThumbnailUrl(videoId);
}

/**
 * Validates a YouTube video URL using YouTube's official oEmbed API.
 * Never downloads video files or extracts internal stream URLs.
 */
export async function validateYouTubeVideo(
  rawUrl: string,
  options: { fetchImpl?: typeof fetch } = {}
): Promise<YouTubeValidationResult> {
  const videoId = extractYouTubeVideoId(rawUrl);
  if (!videoId) {
    throw new Error(
      'Enlace de YouTube inválido. Usa un formato como https://www.youtube.com/watch?v=ID, https://youtu.be/ID o https://www.youtube.com/shorts/ID.'
    );
  }

  const canonicalUrl = buildYouTubeCanonicalUrl(videoId);
  const embedUrl = buildYouTubeEmbedUrl(videoId);
  const defaultThumb = buildYouTubeThumbnailUrl(videoId);
  const fetchFn = options.fetchImpl || fetch;

  const oembedEndpoint = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`;

  try {
    const resp = await fetchFn(oembedEndpoint, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'MiCanalTV-YouTubeValidator/1.0',
      },
      signal: AbortSignal.timeout(8000),
    });

    if (resp.status === 401 || resp.status === 403) {
      throw new Error(
        'Este video de YouTube es privado, restringido o no permite reproducción integrada.'
      );
    }

    if (resp.status === 404 || resp.status === 400) {
      throw new Error(
        'No se encontró el video en YouTube. Puede haber sido eliminado o el enlace es incorrecto.'
      );
    }

    if (!resp.ok) {
      throw new Error(`YouTube devolvió un error al validar el video (HTTP ${resp.status}).`);
    }

    const data = (await resp.json()) as YouTubeOEmbedResponse;
    const title = String(data.title || '').trim() || `Video de YouTube (${videoId})`;
    const authorName = String(data.author_name || '').trim();
    const thumbnailUrl = normalizeThumbnailUrl(data.thumbnail_url, videoId);

    return {
      valid: true,
      videoId,
      canonicalUrl,
      embedUrl,
      title: title.slice(0, 160),
      authorName: authorName.slice(0, 100),
      thumbnailUrl,
      embeddable: true,
      message: authorName
        ? `Video de YouTube válido · Canal: ${authorName}`
        : 'Video de YouTube válido y listo para reproducirse en el reproductor integrado.',
    };
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Este video de YouTube')) {
      throw err;
    }
    if (err instanceof Error && err.message.startsWith('No se encontró el video')) {
      throw err;
    }
    if (err instanceof Error && err.message.startsWith('YouTube devolvió')) {
      throw err;
    }
    // Transient network error reaching oEmbed: allow saving with canonical metadata & official thumbnail
    return {
      valid: true,
      videoId,
      canonicalUrl,
      embedUrl,
      title: `Video de YouTube (${videoId})`,
      authorName: '',
      thumbnailUrl: defaultThumb,
      embeddable: true,
      message:
        'ID de YouTube reconocido. No se pudo consultar el título automático en este momento; puedes escribirlo manualmente.',
    };
  }
}
