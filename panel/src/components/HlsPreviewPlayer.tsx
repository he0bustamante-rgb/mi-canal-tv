import { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  AlertTriangle,
  Maximize2,
  Play,
  Radio,
  RefreshCw,
  SkipForward,
  Tv,
  Volume2,
  VolumeX,
  Youtube,
} from 'lucide-react';
import type { BroadcastModality, EnginePhase, MediaItem } from '../../../shared/types.ts';
import { engineApi } from '../lib/api.ts';
import {
  extractYouTubeVideoIdFromItem,
  loadYouTubeIframeApi,
  mapYouTubeErrorCode,
  type YTPlayerInstance,
} from '../lib/youtubeIframe.ts';

interface HlsPreviewPlayerProps {
  engineRunning: boolean;
  signalReady: boolean;
  m3u8Url: string | null;
  modality: BroadcastModality;
  phase: EnginePhase;
  rtmpConnected: boolean;
  currentMedia: MediaItem | null;
  currentMediaStartedAtIso: string | null;
  enabledCount: number;
  onYouTubeEnded: (mediaId: string) => void;
  onYouTubeDuration: (mediaId: string, durationSec: number) => void;
}

export function HlsPreviewPlayer({
  engineRunning,
  signalReady,
  m3u8Url,
  modality,
  phase,
  rtmpConnected,
  currentMedia,
  currentMediaStartedAtIso,
  enabledCount,
  onYouTubeEnded,
  onYouTubeDuration,
}: HlsPreviewPlayerProps) {
  const frameWrapperRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const ytContainerRef = useRef<HTMLDivElement | null>(null);
  const ytPlayerRef = useRef<YTPlayerInstance | null>(null);

  const [muted, setMuted] = useState(true);
  const mutedRef = useRef(true);
  mutedRef.current = muted;

  const [needsUserPlay, setNeedsUserPlay] = useState(false);
  const [playerState, setPlayerState] = useState<'idle' | 'loading' | 'playing' | 'error'>('idle');
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [ytReady, setYtReady] = useState(false);
  const [ytError, setYtError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const onYouTubeEndedRef = useRef(onYouTubeEnded);
  onYouTubeEndedRef.current = onYouTubeEnded;
  const onYouTubeDurationRef = useRef(onYouTubeDuration);
  onYouTubeDurationRef.current = onYouTubeDuration;

  const ytVideoId =
    engineRunning && modality === 'auto' && currentMedia?.sourceType === 'youtube'
      ? extractYouTubeVideoIdFromItem(currentMedia)
      : null;
  const isYouTubeOnAir = Boolean(ytVideoId && currentMedia);

  // Use same-origin relative path /live/index.m3u8 whenever panel & engine share host (avoids CORS / cookie / protocol issues)
  const engineBase = engineApi.getBaseUrl();
  const effectiveSrc =
    !isYouTubeOnAir && signalReady
      ? engineBase
        ? `${engineBase}/live/index.m3u8`
        : '/live/index.m3u8'
      : null;

  // HLS playback effect (active whenever NOT playing a YouTube slot)
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const cleanup = () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      video.pause();
      video.removeAttribute('src');
      video.load();
    };

    if (isYouTubeOnAir || !signalReady || !effectiveSrc) {
      cleanup();
      if (!isYouTubeOnAir) {
        setPlayerState('idle');
        setPlayerError(null);
        setNeedsUserPlay(false);
      }
      return;
    }

    setPlayerState('loading');
    setPlayerError(null);
    setNeedsUserPlay(false);
    video.muted = mutedRef.current;

    const tryPlay = () => {
      video.muted = mutedRef.current;
      video
        .play()
        .then(() => {
          setPlayerState('playing');
          setPlayerError(null);
          setNeedsUserPlay(false);
        })
        .catch(() => {
          video.muted = true;
          mutedRef.current = true;
          setMuted(true);
          video
            .play()
            .then(() => {
              setPlayerState('playing');
              setNeedsUserPlay(false);
            })
            .catch(() => {
              setNeedsUserPlay(true);
            });
        });
    };

    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: false,
        lowLatencyMode: false,
        liveSyncDurationCount: 3,
        liveMaxLatencyDurationCount: 10,
        maxBufferLength: 24,
        backBufferLength: 12,
        maxBufferHole: 0.8,
        nudgeOffset: 0.2,
        nudgeMaxRetry: 12,
        manifestLoadingMaxRetry: 8,
        fragLoadingMaxRetry: 8,
        levelLoadingMaxRetry: 8,
      });
      hlsRef.current = hls;

      hls.on(Hls.Events.MEDIA_ATTACHED, () => {
        hls.loadSource(effectiveSrc);
      });

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        tryPlay();
      });

      hls.on(Hls.Events.FRAG_BUFFERED, () => {
        setPlayerError(null);
        if (video.paused && !needsUserPlay) {
          tryPlay();
        }
      });

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          setPlayerError(`Reconectando señal HLS (${data.details})...`);
          hls.startLoad();
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
        } else {
          setPlayerState('error');
          setPlayerError(`Error en reproductor HLS (${data.details}). Pulsa Recargar.`);
        }
      });

      hls.attachMedia(video);
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = effectiveSrc;
      tryPlay();
    } else {
      setPlayerState('error');
      setPlayerError('Este navegador no soporta reproducción HLS.');
    }

    return cleanup;
  }, [isYouTubeOnAir, signalReady, effectiveSrc, m3u8Url, reloadNonce]);

  // Recover HLS playback automatically when returning online (e.g. cellular <-> WiFi switch) or waking tab
  useEffect(() => {
    const handleRecover = () => {
      if (document.visibilityState === 'hidden') return;
      if (isYouTubeOnAir || !signalReady) return;
      const hls = hlsRef.current;
      if (hls) {
        try {
          hls.startLoad();
        } catch {
          setReloadNonce((n) => n + 1);
        }
      }
      const video = videoRef.current;
      if (video && video.paused && !needsUserPlay) {
        video.play().catch(() => {});
      }
    };

    window.addEventListener('online', handleRecover);
    document.addEventListener('visibilitychange', handleRecover);
    return () => {
      window.removeEventListener('online', handleRecover);
      document.removeEventListener('visibilitychange', handleRecover);
    };
  }, [isYouTubeOnAir, signalReady, needsUserPlay]);

  // Integrated YouTube IFrame Player effect (inside the EXACT same 16:9 TV channel monitor!)
  const activeMediaId = currentMedia?.id || null;
  const activeMediaKnownDuration = currentMedia?.durationSec || 0;
  useEffect(() => {
    let cancelled = false;
    let errorSkipTimer: number | null = null;
    let endedNotified = false;
    let durationReported = false;

    const cleanupYt = () => {
      if (errorSkipTimer !== null) {
        window.clearTimeout(errorSkipTimer);
        errorSkipTimer = null;
      }
      if (ytPlayerRef.current) {
        try {
          ytPlayerRef.current.destroy();
        } catch {
          // ignore
        }
        ytPlayerRef.current = null;
      }
      if (ytContainerRef.current) {
        ytContainerRef.current.innerHTML = '';
      }
    };

    if (!isYouTubeOnAir || !ytVideoId || !activeMediaId) {
      cleanupYt();
      setYtReady(false);
      setYtError(null);
      return;
    }

    setYtReady(false);
    setYtError(null);
    setPlayerState('loading');

    const reportDurationIfValid = (player: YTPlayerInstance) => {
      if (durationReported || cancelled) return;
      try {
        const dur = player.getDuration();
        if (Number.isFinite(dur) && dur >= 2) {
          durationReported = true;
          onYouTubeDurationRef.current(activeMediaId, Math.round(dur));
        }
      } catch {
        // ignore
      }
    };

    const notifyEndedOnce = () => {
      if (endedNotified || cancelled) return;
      endedNotified = true;
      onYouTubeEndedRef.current(activeMediaId);
    };

    const mountYouTube = async () => {
      try {
        const YT = await loadYouTubeIframeApi();
        if (cancelled || !ytContainerRef.current) return;

        ytContainerRef.current.innerHTML = '';
        const hostEl = document.createElement('div');
        hostEl.className = 'w-full h-full';
        ytContainerRef.current.appendChild(hostEl);

        // Compute live broadcast offset if joining mid-video
        let startSeconds = 0;
        if (currentMediaStartedAtIso) {
          const startedMs = Date.parse(currentMediaStartedAtIso);
          if (Number.isFinite(startedMs)) {
            const elapsed = Math.floor((Date.now() - startedMs) / 1000);
            if (elapsed > 2) {
              if (activeMediaKnownDuration <= 0 || elapsed < activeMediaKnownDuration - 3) {
                startSeconds = elapsed;
              }
            }
          }
        }

        ytPlayerRef.current = new YT.Player(hostEl, {
          videoId: ytVideoId,
          width: '100%',
          height: '100%',
          playerVars: {
            autoplay: 1,
            controls: 1,
            fs: 1,
            rel: 0,
            modestbranding: 1,
            playsinline: 1,
            enablejsapi: 1,
            origin: window.location.origin,
            ...(startSeconds > 0 ? { start: startSeconds } : {}),
          },
          events: {
            onReady: (ev) => {
              if (cancelled) return;
              setYtReady(true);
              setYtError(null);
              try {
                if (mutedRef.current) {
                  ev.target.mute();
                } else {
                  ev.target.unMute();
                }
                ev.target.playVideo();
              } catch {
                // ignore
              }
              reportDurationIfValid(ev.target);
            },
            onStateChange: (ev) => {
              if (cancelled) return;
              if (ev.data === 1) {
                // PLAYING
                setYtReady(true);
                setYtError(null);
                setPlayerState('playing');
                reportDurationIfValid(ev.target);
              } else if (ev.data === 0) {
                // ENDED — advance automatically to the next content in channel schedule!
                notifyEndedOnce();
              }
            },
            onError: (ev) => {
              if (cancelled) return;
              setYtReady(false);
              setPlayerState('error');
              setYtError(mapYouTubeErrorCode(ev.data));
              if (enabledCount > 1) {
                errorSkipTimer = window.setTimeout(() => {
                  notifyEndedOnce();
                }, 4000);
              }
            },
          },
        });
      } catch (err) {
        if (!cancelled) {
          setPlayerState('error');
          setYtError(
            err instanceof Error
              ? err.message
              : 'No se pudo cargar el reproductor oficial de YouTube.'
          );
        }
      }
    };

    void mountYouTube();

    return () => {
      cancelled = true;
      cleanupYt();
    };
  }, [
    isYouTubeOnAir,
    ytVideoId,
    activeMediaId,
    currentMediaStartedAtIso,
    activeMediaKnownDuration,
    enabledCount,
    reloadNonce,
  ]);

  const toggleMute = () => {
    const nextMuted = !muted;
    mutedRef.current = nextMuted;
    setMuted(nextMuted);

    if (isYouTubeOnAir && ytPlayerRef.current) {
      try {
        if (nextMuted) {
          ytPlayerRef.current.mute();
        } else {
          ytPlayerRef.current.unMute();
          ytPlayerRef.current.playVideo();
        }
      } catch {
        // ignore
      }
      return;
    }

    const video = videoRef.current;
    if (!video) return;
    video.muted = nextMuted;
    if (!nextMuted) {
      video.play().catch(() => {});
    }
  };

  const handleManualPlay = () => {
    const video = videoRef.current;
    if (!video) return;
    video
      .play()
      .then(() => {
        setNeedsUserPlay(false);
        setPlayerState('playing');
      })
      .catch(() => {
        video.muted = true;
        mutedRef.current = true;
        setMuted(true);
        video
          .play()
          .then(() => {
            setNeedsUserPlay(false);
            setPlayerState('playing');
          })
          .catch(() => {});
      });
  };

  const handleFullscreen = () => {
    const el = frameWrapperRef.current as (HTMLDivElement & {
      webkitRequestFullscreen?: () => Promise<void> | void;
    }) | null;
    const video = videoRef.current as (HTMLVideoElement & {
      webkitEnterFullscreen?: () => void;
    }) | null;
    if (!el) return;

    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };

    if (doc.fullscreenElement || doc.webkitFullscreenElement) {
      if (typeof doc.exitFullscreen === 'function') {
        void doc.exitFullscreen().catch(() => {});
      } else if (typeof doc.webkitExitFullscreen === 'function') {
        void doc.webkitExitFullscreen();
      }
      return;
    }

    if (typeof el.requestFullscreen === 'function') {
      void el.requestFullscreen().catch(() => {
        if (!isYouTubeOnAir && video && typeof video.webkitEnterFullscreen === 'function') {
          video.webkitEnterFullscreen();
        }
      });
    } else if (typeof el.webkitRequestFullscreen === 'function') {
      void el.webkitRequestFullscreen();
    } else if (!isYouTubeOnAir && video && typeof video.webkitEnterFullscreen === 'function') {
      video.webkitEnterFullscreen();
    }
  };

  const modalityLabel =
    modality === 'rtmp'
      ? rtmpConnected
        ? 'EN VIVO (RTMP conectado)'
        : 'EN VIVO (esperando OBS / RTMP)'
      : isYouTubeOnAir
        ? 'Programación automática · YouTube integrado'
        : 'Programación automática';

  const hasActiveMonitor = isYouTubeOnAir || signalReady;

  return (
    <div className="bg-[#111620] border border-[#222B3B] rounded-xl overflow-hidden">
      <div className="px-4 py-3 border-b border-[#1E2636] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          {modality === 'rtmp' ? (
            <Radio className="w-4 h-4 text-[#E11D48]" />
          ) : isYouTubeOnAir ? (
            <Youtube className="w-4 h-4 text-[#F43F5E]" />
          ) : (
            <Tv className="w-4 h-4 text-[#38BDF8]" />
          )}
          <span>Monitor del canal</span>
          <span className="text-[#475569]">·</span>
          <span className="text-xs font-medium text-[#94A3B8]">{modalityLabel}</span>
        </div>

        <div className="flex items-center gap-2">
          {hasActiveMonitor && (
            <>
              <button
                type="button"
                onClick={toggleMute}
                className="min-h-[38px] px-3 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-xs font-semibold text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                {muted ? (
                  <>
                    <VolumeX className="w-4 h-4 text-[#F59E0B]" />
                    Activar sonido
                  </>
                ) : (
                  <>
                    <Volume2 className="w-4 h-4 text-[#10B981]" />
                    Silenciar
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={handleFullscreen}
                className="min-h-[38px] px-2.5 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-xs font-medium text-[#CBD5E1] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                title="Pantalla completa"
                aria-label="Pantalla completa"
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="min-h-[38px] px-3 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-xs font-medium text-[#CBD5E1] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                title="Recargar reproductor"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Recargar
              </button>
            </>
          )}
        </div>
      </div>

      <div
        ref={frameWrapperRef}
        className="relative aspect-video bg-[#06080C] flex items-center justify-center overflow-hidden"
      >
        {/* HLS Video Layer */}
        <video
          ref={videoRef}
          autoPlay
          playsInline
          controls={!isYouTubeOnAir && signalReady}
          muted={muted}
          onPlaying={() => {
            setPlayerState('playing');
            setPlayerError(null);
            setNeedsUserPlay(false);
          }}
          onCanPlay={() => {
            if (!isYouTubeOnAir && videoRef.current?.paused && !needsUserPlay) {
              videoRef.current.play().catch(() => setNeedsUserPlay(true));
            }
          }}
          className={`w-full h-full object-contain transition-opacity ${
            !isYouTubeOnAir && signalReady ? 'opacity-100' : 'opacity-0 pointer-events-none hidden'
          }`}
        />

        {/* Integrated YouTube IFrame Layer (same screen, zero popup window) */}
        <div
          ref={ytContainerRef}
          className={`w-full h-full ${isYouTubeOnAir ? 'block' : 'hidden'}`}
        />

        {isYouTubeOnAir && !ytReady && !ytError && (
          <div className="absolute inset-0 bg-[#06080C]/90 flex flex-col items-center justify-center px-6 text-center gap-3 pointer-events-none">
            {currentMedia?.coverUrl && (
              <img
                src={currentMedia.coverUrl}
                alt={currentMedia.title}
                className="w-44 max-w-full aspect-video rounded-lg object-cover border border-[#222B3B] opacity-75"
              />
            )}
            <p className="text-sm font-semibold text-white">
              Cargando "{currentMedia?.title}" en la transmisión...
            </p>
          </div>
        )}

        {isYouTubeOnAir && ytError && (
          <div className="absolute inset-0 bg-[#06080C]/95 flex flex-col items-center justify-center px-6 text-center gap-3">
            <div className="inline-flex items-center gap-2 text-sm font-bold text-[#FDA4AF]">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>Este video de YouTube no se pudo reproducir</span>
            </div>
            <p className="text-xs text-[#CBD5E1] max-w-md leading-relaxed">
              {ytError}
              {enabledCount > 1 ? ' Avanzando automáticamente al siguiente contenido...' : ''}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="min-h-[40px] px-3.5 rounded-lg bg-[#1A2232] hover:bg-[#242F44] border border-[#2B374D] text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Reintentar
              </button>
              {activeMediaId && enabledCount > 1 && (
                <button
                  type="button"
                  onClick={() => onYouTubeEndedRef.current(activeMediaId)}
                  className="min-h-[40px] px-3.5 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <SkipForward className="w-3.5 h-3.5" />
                  Pasar al siguiente
                </button>
              )}
            </div>
          </div>
        )}

        {!isYouTubeOnAir && signalReady && needsUserPlay && (
          <button
            type="button"
            onClick={handleManualPlay}
            className="absolute inset-0 bg-black/50 flex flex-col items-center justify-center gap-2 text-white cursor-pointer"
          >
            <span className="w-14 h-14 rounded-full bg-[#E11D48] flex items-center justify-center shadow-lg">
              <Play className="w-6 h-6 fill-current ml-0.5" />
            </span>
            <span className="text-sm font-bold">Toca para reproducir el canal</span>
          </button>
        )}

        {!hasActiveMonitor && (
          <div className="absolute inset-0 flex items-center justify-center px-6">
            <div className="text-center max-w-md space-y-2">
              <Tv className="w-10 h-10 text-[#334155] mx-auto" />
              <p className="text-sm font-semibold text-[#CBD5E1]">
                {phase === 'iniciando'
                  ? 'Preparando programación y generando señal continua...'
                  : phase === 'esperando_rtmp'
                    ? 'Motor armado en espera de señal RTMP desde OBS Studio o transmisor'
                    : 'Transmisión detenida'}
              </p>
              <p className="text-xs text-[#64748B] leading-relaxed">
                {phase === 'esperando_rtmp'
                  ? 'En cuanto conectes tu transmisión RTMP, este monitor reproducirá tu señal en vivo.'
                  : 'Pulsa Iniciar transmisión para reproducir en secuencia tu programación (MP4, M3U8 y YouTube) en este monitor.'}
              </p>
            </div>
          </div>
        )}

        {!isYouTubeOnAir && signalReady && playerError && (
          <div className="absolute bottom-3 left-3 right-3 bg-[#0A0D12]/90 border border-[#F59E0B]/40 rounded-lg px-3 py-2 text-xs text-[#FDE68A] flex items-center justify-between gap-2">
            <span>{playerError}</span>
            <button
              type="button"
              onClick={() => setReloadNonce((n) => n + 1)}
              className="text-white underline font-semibold shrink-0 cursor-pointer"
            >
              Reintentar
            </button>
          </div>
        )}
      </div>

      <div className="px-4 py-2.5 bg-[#0D1119] border-t border-[#1E2636] flex flex-wrap items-center justify-between gap-2 text-xs text-[#94A3B8]">
        <span className="truncate">
          {hasActiveMonitor
            ? currentMedia?.title
              ? `Emitiendo ahora: ${currentMedia.title}`
              : modality === 'rtmp'
                ? 'Emitiendo señal RTMP en vivo'
                : 'Emisión continua activa'
            : 'Estado del monitor: en espera de inicio'}
        </span>
        <span className="font-mono-tabular text-[#64748B]">
          {isYouTubeOnAir
            ? ytError
              ? 'Error YouTube'
              : ytReady
                ? 'YouTube en aire'
                : 'Cargando YouTube...'
            : playerState === 'playing'
              ? 'HLS reproduciendo'
              : playerState === 'loading'
                ? 'Cargando señal...'
                : playerState === 'error'
                  ? 'Error de reproducción'
                  : 'Sin flujo'}
        </span>
      </div>
    </div>
  );
}
