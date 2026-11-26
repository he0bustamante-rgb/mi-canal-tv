import type { MediaItem } from '../../../shared/types.ts';

export interface YTPlayerInstance {
  destroy: () => void;
  playVideo: () => void;
  pauseVideo: () => void;
  mute: () => void;
  unMute: () => void;
  isMuted: () => boolean;
  getDuration: () => number;
  getCurrentTime: () => number;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
}

export interface YTNamespace {
  PlayerState?: {
    UNSTARTED: number;
    ENDED: number;
    PLAYING: number;
    PAUSED: number;
    BUFFERING: number;
    CUED: number;
  };
  Player: new (
    element: HTMLElement,
    options: {
      videoId: string;
      width?: string | number;
      height?: string | number;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: (event: { target: YTPlayerInstance }) => void;
        onStateChange?: (event: { data: number; target: YTPlayerInstance }) => void;
        onError?: (event: { data: number }) => void;
      };
    }
  ) => YTPlayerInstance;
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiPromise: Promise<YTNamespace> | null = null;

export function loadYouTubeIframeApi(): Promise<YTNamespace> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Entorno sin navegador.'));
  }
  if (window.YT && typeof window.YT.Player === 'function') {
    return Promise.resolve(window.YT);
  }
  if (ytApiPromise) {
    return ytApiPromise;
  }

  ytApiPromise = new Promise<YTNamespace>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      ytApiPromise = null;
      reject(new Error('No se pudo cargar la API oficial del reproductor de YouTube.'));
    }, 12000);

    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      window.clearTimeout(timeout);
      if (typeof prevReady === 'function') {
        try {
          prevReady();
        } catch {
          // ignore
        }
      }
      if (window.YT && typeof window.YT.Player === 'function') {
        resolve(window.YT);
      } else {
        ytApiPromise = null;
        reject(new Error('La API de YouTube no inicializó correctamente.'));
      }
    };

    const existing = document.querySelector('script[src="https://www.youtube.com/iframe_api"]');
    if (!existing) {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      script.onerror = () => {
        window.clearTimeout(timeout);
        ytApiPromise = null;
        reject(new Error('No se pudo descargar el reproductor oficial de YouTube.'));
      };
      document.head.appendChild(script);
    }
  });

  return ytApiPromise;
}

export function mapYouTubeErrorCode(code: number): string {
  switch (code) {
    case 2:
      return 'El identificador del video de YouTube no es válido.';
    case 5:
      return 'El reproductor HTML5 de YouTube encontró un problema al reproducir este video.';
    case 100:
      return 'Este video fue eliminado o está configurado como privado en YouTube.';
    case 101:
    case 150:
      return 'El propietario de este video en YouTube deshabilitó la reproducción integrada fuera de YouTube.';
    default:
      return `YouTube no pudo reproducir este video en este momento (código ${code}).`;
  }
}

export function extractYouTubeVideoIdFromItem(item: MediaItem | null | undefined): string | null {
  if (!item) return null;
  if (item.youtubeVideoId && /^[a-zA-Z0-9_-]{11}$/.test(item.youtubeVideoId)) {
    return item.youtubeVideoId;
  }
  try {
    const parsed = new URL(item.url);
    const v = parsed.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
    const parts = parsed.pathname.split('/').filter(Boolean);
    const candidate = parts[parts.length - 1];
    if (candidate && /^[a-zA-Z0-9_-]{11}$/.test(candidate)) return candidate;
  } catch {
    // ignore
  }
  return null;
}
