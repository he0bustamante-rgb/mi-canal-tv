import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  BroadcastModality,
  EnginePhase,
  EngineRunStatus,
  EngineTelemetry,
  MediaItem,
  OverlayPosition,
  ScheduleBlock,
} from '../../shared/types.ts';
import {
  ensurePathInsideDir,
  safeDownloadImageToFile,
  sanitizeFfmpegDrawtext,
} from './security.ts';
import type { EngineStateStore } from './stateStore.ts';
import { getChannelLocalClock, parseHHMMToMinutes } from './timeUtils.ts';

const execFileAsync = promisify(execFile);

export interface FfmpegEngineOptions {
  store: EngineStateStore;
  hlsDir: string;
  rtmpPort?: number;
  rtmpApp?: string;
  hlsTimeSec?: number;
  hlsListSize?: number;
  watchdogIntervalMs?: number;
  watchdogStaleMs?: number;
  allowLoopbackForTests?: boolean;
  /** Video dimensions for encoding (default 1280x720) */
  videoWidth?: number;
  videoHeight?: number;
}

interface HlsWindowSegment {
  filename: string;
  duration: number;
  discontinuity: boolean;
  addedAtMs: number;
}

const FONT_CANDIDATES = [
  '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
  '/usr/share/fonts/truetype/liberation2/LiberationSans-Bold.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
  '/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
];

function findSystemFont(): string | null {
  for (const candidate of FONT_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function getLogoOverlayCoords(pos: OverlayPosition): string {
  switch (pos) {
    case 'top-left':
      return '24:24';
    case 'bottom-left':
      return '24:H-h-72';
    case 'bottom-right':
      return 'W-w-24:H-h-72';
    case 'top-right':
    default:
      return 'W-w-24:24';
  }
}

function escapeFfconcatPath(filePath: string): string {
  return filePath.replace(/'/g, "'\\''");
}

function parseFfmpegRunPlaylist(
  manifestPath: string
): Array<{ filename: string; duration: number }> {
  if (!fs.existsSync(manifestPath)) return [];
  let text = '';
  try {
    text = fs.readFileSync(manifestPath, 'utf-8');
  } catch {
    return [];
  }

  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const out: Array<{ filename: string; duration: number }> = [];
  let pendingDuration: number | null = null;

  for (const line of lines) {
    if (line.startsWith('#EXTINF:')) {
      const numStr = line.slice('#EXTINF:'.length).split(',')[0];
      const parsed = Number(numStr);
      pendingDuration = Number.isFinite(parsed) && parsed > 0 ? parsed : 2;
    } else if (/^seg_\d{6}\.ts$/.test(line)) {
      out.push({
        filename: line,
        duration: pendingDuration ?? 2,
      });
      pendingDuration = null;
    }
  }
  return out;
}

export class FfmpegBroadcastEngine {
  private readonly store: EngineStateStore;
  public readonly hlsDir: string;
  public readonly rtmpPort: number;
  public readonly rtmpApp: string;
  private readonly hlsTimeSec: number;
  private readonly hlsListSize: number;
  private readonly watchdogIntervalMs: number;
  private readonly watchdogStaleMs: number;
  private readonly allowLoopbackForTests: boolean;
  private readonly videoWidth: number;
  private readonly videoHeight: number;
  private readonly fontPath: string | null;
  private readonly tickerFilePath: string;

  private proc: ChildProcess | null = null;
  private processGeneration = 0;
  private currentRunManifestPath: string | null = null;
  private activeConcatPlaylist: MediaItem[] | null = null;
  private activeConcatStartedAtMs = 0;
  private isLoopingSingleItem = false;

  // Clean RFC 8216 Node-managed HLS rolling window (avoids FFmpeg 4.4.2 append_list corruption)
  private hlsWindow: HlsWindowSegment[] = [];
  private seenRunSegments = new Set<string>();
  private pendingDiscontinuityForRun = false;
  private mediaSequence = 0;
  private discontinuitySequence = 0;
  private expiredSegmentsQueue: Array<{ filename: string; deleteAfterMs: number }> = [];

  private engineRunning = false;
  private status: EngineRunStatus = 'DETENIDO';
  private phase: EnginePhase = 'detenido';
  private modality: BroadcastModality = 'auto';
  private rtmpConnected = false;

  private playlistIndex = 0;
  private currentMedia: MediaItem | null = null;
  private currentItemStartedAtMs = 0;
  private activeScheduleBlock: ScheduleBlock | null = null;
  private firedScheduleKeys = new Set<string>();
  private blockEndTimer: ReturnType<typeof setTimeout> | null = null;
  private youtubeEndTimer: ReturnType<typeof setTimeout> | null = null;

  private lastError: string | null = null;
  private watchdogRecoveries = 0;
  private lastSegmentMtimeMs = 0;
  private lastSegmentName: string | null = null;
  private phaseStartedAtMs = 0;
  private processStartedAtMs = 0;

  private telemetry: EngineTelemetry = {
    frame: null,
    fps: null,
    bitrate: null,
    speed: null,
    outTime: null,
    lastSegmentName: null,
    lastSegmentUpdatedAt: null,
    segmentCount: 0,
  };

  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private hlsSyncTimer: ReturnType<typeof setInterval> | null = null;
  private cachedLogoPath: string | null = null;
  private cachedLogoSourceUrl = '';
  private normalizingInFlight = new Map<string, Promise<string>>();

  constructor(options: FfmpegEngineOptions) {
    this.store = options.store;
    this.hlsDir = path.resolve(options.hlsDir);
    const parsedRtmpPort = Number(options.rtmpPort ?? process.env.RTMP_PORT ?? 1935);
    this.rtmpPort = Number.isFinite(parsedRtmpPort) && parsedRtmpPort > 0 ? parsedRtmpPort : 1935;
    const rawRtmpApp = (options.rtmpApp ?? process.env.RTMP_APP ?? 'live')
      .trim()
      .replace(/^\/+|\/+$/g, '')
      .replace(/[^a-zA-Z0-9_-]/g, '');
    this.rtmpApp = rawRtmpApp || 'live';
    this.hlsTimeSec = options.hlsTimeSec ?? 2;
    this.hlsListSize = options.hlsListSize ?? 6;
    this.watchdogIntervalMs = options.watchdogIntervalMs ?? 5000;
    this.watchdogStaleMs = options.watchdogStaleMs ?? 24000;
    this.allowLoopbackForTests = Boolean(options.allowLoopbackForTests);
    this.videoWidth = options.videoWidth ?? 1280;
    this.videoHeight = options.videoHeight ?? 720;
    this.fontPath = findSystemFont();
    this.tickerFilePath = path.join(this.store.dataDir, 'ticker.txt');

    fs.mkdirSync(this.hlsDir, { recursive: true });
    this.writeTickerTextFileAtomic(this.store.getState().channel.overlay.tickerText || '');
    this.clearHlsDirectory();
    this.startBackgroundLoops();
  }

  public writeTickerTextFileAtomic(rawText: string): string {
    const clean = String(rawText || '')
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 140);
    try {
      fs.mkdirSync(this.store.dataDir, { recursive: true });
      const tmpPath = `${this.tickerFilePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, clean, 'utf-8');
      fs.renameSync(tmpPath, this.tickerFilePath);
    } catch {
      // ignore transient write errors
    }
    return this.tickerFilePath;
  }

  public updateLiveTickerText(rawText: string): void {
    this.writeTickerTextFileAtomic(rawText);
  }

  private startBackgroundLoops(): void {
    this.hlsSyncTimer = setInterval(() => {
      this.syncRunManifestToPublicIndex();
      this.cleanupExpiredSegments();
    }, 250);
    this.hlsSyncTimer.unref?.();

    this.schedulerTimer = setInterval(() => {
      this.tickScheduler().catch(() => {});
    }, 1000);
    this.schedulerTimer.unref?.();

    this.watchdogTimer = setInterval(() => {
      this.tickWatchdog().catch(() => {});
    }, this.watchdogIntervalMs);
    this.watchdogTimer.unref?.();
  }

  public async autoResumeIfNeeded(): Promise<void> {
    const state = this.store.getState();
    if (!state.channel.autoResumeOnBoot || !state.desiredState.running) return;
    if (state.desiredState.modality === 'rtmp') {
      this.store.addEvent('info', 'engine', 'Reanudando receptor RTMP en vivo tras reinicio del motor.');
      await this.startRtmpLive();
      return;
    }
    if (this.store.getEnabledContents().length > 0) {
      this.store.addEvent('info', 'engine', 'Reanudando programación automática tras reinicio del motor.');
      await this.startAuto(state.desiredState.currentMediaId || undefined);
    }
  }

  public destroy(): void {
    if (this.hlsSyncTimer) clearInterval(this.hlsSyncTimer);
    if (this.schedulerTimer) clearInterval(this.schedulerTimer);
    if (this.watchdogTimer) clearInterval(this.watchdogTimer);
    if (this.blockEndTimer) clearTimeout(this.blockEndTimer);
    this.clearYoutubeEndTimer();
    this.killActiveProcess();
  }

  private clearYoutubeEndTimer(): void {
    if (this.youtubeEndTimer) {
      clearTimeout(this.youtubeEndTimer);
      this.youtubeEndTimer = null;
    }
  }

  public getManifestPath(): string {
    return path.join(this.hlsDir, 'index.m3u8');
  }

  public resolveSegmentPath(filename: string): string | null {
    if (!/^seg_\d{6}\.ts$/.test(filename)) return null;
    try {
      return ensurePathInsideDir(this.hlsDir, path.join(this.hlsDir, filename));
    } catch {
      return null;
    }
  }

  private getNormalizedClipPath(mediaId: string): string {
    return path.join(this.store.cacheDir, `norm_${mediaId}_${this.videoWidth}x${this.videoHeight}.ts`);
  }

  public removeNormalizedCacheForMedia(mediaId: string): void {
    try {
      if (!fs.existsSync(this.store.cacheDir)) return;
      for (const entry of fs.readdirSync(this.store.cacheDir)) {
        if (entry.startsWith(`norm_${mediaId}_`) && entry.endsWith('.ts')) {
          try {
            fs.unlinkSync(path.join(this.store.cacheDir, entry));
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
  }

  prewarmUploadClip(item: MediaItem): void {
    if (item.sourceType !== 'upload' || !item.filePath) return;
    void this.ensureNormalizedUploadClip(item).catch(() => {
      // ignore background prewarm errors; playback will retry if needed
    });
  }

  private async ensureNormalizedUploadClip(item: MediaItem): Promise<string> {
    if (item.sourceType !== 'upload' || !item.filePath || !fs.existsSync(item.filePath)) {
      throw new Error(`El archivo local de "${item.title}" no existe en disco.`);
    }

    const outPath = this.getNormalizedClipPath(item.id);
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
      return outPath;
    }

    const existingPromise = this.normalizingInFlight.get(outPath);
    if (existingPromise) return existingPromise;

    const promise = (async () => {
      fs.mkdirSync(this.store.cacheDir, { recursive: true });
      const tmpPath = `${outPath}.${process.pid}.tmp.ts`;
      const w = this.videoWidth;
      const h = this.videoHeight;
      const gop = Math.max(30, this.hlsTimeSec * 30);

      const args: string[] = ['-y', '-hide_banner', '-loglevel', 'error', '-i', item.filePath!];
      if (!item.hasAudio) {
        args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
      }

      args.push(
        '-vf',
        `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black,fps=30,format=yuv420p`,
        '-map',
        '0:v:0'
      );

      if (!item.hasAudio) {
        args.push('-map', '1:a:0', '-shortest');
      } else {
        args.push('-map', '0:a:0?');
      }

      args.push(
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-profile:v',
        'main',
        '-level',
        '3.1',
        '-pix_fmt',
        'yuv420p',
        '-b:v',
        '1800k',
        '-maxrate',
        '2200k',
        '-bufsize',
        '3600k',
        '-g',
        String(gop),
        '-keyint_min',
        String(gop),
        '-sc_threshold',
        '0',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-ar',
        '44100',
        '-ac',
        '2',
        '-f',
        'mpegts',
        tmpPath
      );

      try {
        await execFileAsync('ffmpeg', args, { timeout: 600000 });
        fs.renameSync(tmpPath, outPath);
        return outPath;
      } catch (err) {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // ignore
        }
        throw err;
      }
    })();

    this.normalizingInFlight.set(outPath, promise);
    try {
      return await promise;
    } finally {
      this.normalizingInFlight.delete(outPath);
    }
  }

  private writePublicManifestAtomic(): void {
    if (this.hlsWindow.length === 0) return;

    const maxDur = Math.max(
      this.hlsTimeSec,
      ...this.hlsWindow.map((seg) => Math.ceil(seg.duration))
    );

    const lines: string[] = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      `#EXT-X-TARGETDURATION:${maxDur}`,
      `#EXT-X-MEDIA-SEQUENCE:${this.mediaSequence}`,
      `#EXT-X-DISCONTINUITY-SEQUENCE:${this.discontinuitySequence}`,
      '#EXT-X-INDEPENDENT-SEGMENTS',
    ];

    for (const seg of this.hlsWindow) {
      if (seg.discontinuity) {
        lines.push('#EXT-X-DISCONTINUITY');
      }
      lines.push(`#EXTINF:${seg.duration.toFixed(6)},`);
      lines.push(seg.filename);
    }

    const manifestPath = this.getManifestPath();
    const tmpPath = `${manifestPath}.tmp`;
    try {
      fs.writeFileSync(tmpPath, `${lines.join('\n')}\n`, 'utf-8');
      fs.renameSync(tmpPath, manifestPath);
    } catch {
      // ignore transient write collision
    }
  }

  private syncRunManifestToPublicIndex(): void {
    if (!this.engineRunning || !this.currentRunManifestPath) return;

    const parsed = parseFfmpegRunPlaylist(this.currentRunManifestPath);
    if (parsed.length === 0) return;

    let changed = false;
    let highestNum = 0;

    for (const entry of parsed) {
      if (this.seenRunSegments.has(entry.filename)) continue;

      const segPath = path.join(this.hlsDir, entry.filename);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(segPath);
        if (stat.size <= 0) continue;
      } catch {
        continue;
      }

      this.seenRunSegments.add(entry.filename);

      const segNum = Number(entry.filename.slice(4, 10));
      if (segNum > highestNum) highestNum = segNum;

      if (entry.duration < 0.15 && this.hlsWindow.length > 0) {
        this.expiredSegmentsQueue.push({
          filename: entry.filename,
          deleteAfterMs: Date.now() + 5000,
        });
        continue;
      }

      const applyDiscontinuity = this.pendingDiscontinuityForRun && this.hlsWindow.length > 0;
      this.pendingDiscontinuityForRun = false;

      this.hlsWindow.push({
        filename: entry.filename,
        duration: entry.duration,
        discontinuity: applyDiscontinuity,
        addedAtMs: stat.mtimeMs || Date.now(),
      });

      this.lastSegmentName = entry.filename;
      this.lastSegmentMtimeMs = stat.mtimeMs || Date.now();
      changed = true;

      while (this.hlsWindow.length > this.hlsListSize) {
        const dropped = this.hlsWindow.shift()!;
        this.mediaSequence++;
        if (dropped.discontinuity) {
          this.discontinuitySequence++;
        }
        this.expiredSegmentsQueue.push({
          filename: dropped.filename,
          deleteAfterMs: Date.now() + Math.max(12000, this.hlsTimeSec * 4 * 1000),
        });
      }
    }

    if (highestNum >= this.store.getState().segmentCounter) {
      this.store.bumpSegmentCounter(highestNum + 1);
    }

    if (changed) {
      this.writePublicManifestAtomic();
    }
  }

  private cleanupExpiredSegments(): void {
    const now = Date.now();
    if (this.expiredSegmentsQueue.length === 0) return;

    const activeNames = new Set(this.hlsWindow.map((s) => s.filename));
    const remaining: Array<{ filename: string; deleteAfterMs: number }> = [];

    for (const item of this.expiredSegmentsQueue) {
      if (now < item.deleteAfterMs) {
        remaining.push(item);
        continue;
      }
      if (!activeNames.has(item.filename)) {
        try {
          const p = path.join(this.hlsDir, item.filename);
          if (fs.existsSync(p)) fs.unlinkSync(p);
        } catch {
          // ignore
        }
      }
    }
    this.expiredSegmentsQueue = remaining;
  }

  private resolveCurrentAndNextMedia(): { current: MediaItem | null; next: MediaItem | null } {
    if (this.modality !== 'auto') {
      return { current: null, next: this.getNextMedia() };
    }

    if (this.activeConcatPlaylist && this.activeConcatPlaylist.length > 0) {
      const list = this.activeConcatPlaylist;
      const totalDurationSec = list.reduce((sum, item) => sum + Math.max(1, item.durationSec || 5), 0);
      const elapsedSec = Math.max(0, (Date.now() - this.activeConcatStartedAtMs) / 1000);
      let cursor = totalDurationSec > 0 ? elapsedSec % totalDurationSec : 0;

      for (let i = 0; i < list.length; i++) {
        const dur = Math.max(1, list[i].durationSec || 5);
        if (cursor < dur || i === list.length - 1) {
          const nextIdx = (i + 1) % list.length;
          return { current: list[i], next: list[nextIdx] };
        }
        cursor -= dur;
      }
    }

    return { current: this.currentMedia, next: this.getNextMedia() };
  }

  private scanHlsDiskState(): {
    manifestExists: boolean;
    segmentCount: number;
    highestSegmentNum: number;
    latestSegmentName: string | null;
    latestSegmentMtimeMs: number;
    manifestFresh: boolean;
  } {
    this.syncRunManifestToPublicIndex();

    const manifestPath = this.getManifestPath();
    if (!fs.existsSync(manifestPath)) {
      return {
        manifestExists: false,
        segmentCount: 0,
        highestSegmentNum: 0,
        latestSegmentName: null,
        latestSegmentMtimeMs: 0,
        manifestFresh: false,
      };
    }

    let manifestStat: fs.Stats;
    try {
      manifestStat = fs.statSync(manifestPath);
    } catch {
      return {
        manifestExists: false,
        segmentCount: 0,
        highestSegmentNum: 0,
        latestSegmentName: null,
        latestSegmentMtimeMs: 0,
        manifestFresh: false,
      };
    }

    let existingCount = 0;
    let highestNum = 0;
    let latestName: string | null = null;
    let latestMtime = 0;

    for (const seg of this.hlsWindow) {
      const segPath = path.join(this.hlsDir, seg.filename);
      try {
        const st = fs.statSync(segPath);
        if (st.size > 0) {
          existingCount++;
          const num = Number(seg.filename.slice(4, 10));
          if (num > highestNum) highestNum = num;
          if (st.mtimeMs >= latestMtime) {
            latestMtime = st.mtimeMs;
            latestName = seg.filename;
          }
        }
      } catch {
        // ignore
      }
    }

    const freshnessWindowMs = Math.max(30000, this.hlsTimeSec * 12 * 1000);
    const manifestFresh = Date.now() - manifestStat.mtimeMs <= freshnessWindowMs;

    return {
      manifestExists: true,
      segmentCount: existingCount,
      highestSegmentNum: highestNum,
      latestSegmentName: latestName,
      latestSegmentMtimeMs: latestMtime,
      manifestFresh,
    };
  }

  public isSignalReady(): boolean {
    if (!this.engineRunning) return false;
    const disk = this.scanHlsDiskState();
    return disk.manifestExists && disk.segmentCount >= 1 && disk.manifestFresh;
  }

  public getProcessStats(): {
    running: boolean;
    pid: number | null;
    status: EngineRunStatus;
    phase: EnginePhase;
    uptimeSec: number;
  } {
    const alive = Boolean(this.proc && !this.proc.killed && this.proc.exitCode === null);
    const uptimeSec =
      alive && this.processStartedAtMs > 0
        ? Math.max(0, Math.floor((Date.now() - this.processStartedAtMs) / 1000))
        : 0;
    return {
      running: alive,
      pid: alive ? (this.proc?.pid ?? null) : null,
      status: this.status,
      phase: this.phase,
      uptimeSec,
    };
  }

  public getNextMedia(): MediaItem | null {
    const enabled = this.store.getEffectiveLinearPlaylist();
    if (enabled.length === 0) return null;
    if (enabled.length === 1) return enabled[0];
    const currentIdx =
      this.playlistIndex >= 0 &&
      this.playlistIndex < enabled.length &&
      (!this.currentMedia || enabled[this.playlistIndex]?.id === this.currentMedia.id)
        ? this.playlistIndex
        : this.currentMedia
          ? enabled.findIndex((m) => m.id === this.currentMedia?.id)
          : 0;
    const nextIdx = currentIdx >= 0 ? (currentIdx + 1) % enabled.length : 0;
    return enabled[nextIdx] || enabled[0];
  }

  public getRuntimeSnapshot() {
    const disk = this.scanHlsDiskState();
    if (disk.latestSegmentName) {
      this.lastSegmentName = disk.latestSegmentName;
      this.lastSegmentMtimeMs = disk.latestSegmentMtimeMs;
    }

    const signalReady =
      this.engineRunning && disk.manifestExists && disk.segmentCount >= 1 && disk.manifestFresh;

    if (this.engineRunning && signalReady && this.modality === 'auto' && this.phase === 'iniciando') {
      this.phase = 'activo';
      this.status = 'ACTIVO';
    }
    if (this.engineRunning && this.modality === 'rtmp' && this.rtmpConnected && signalReady) {
      this.phase = 'en_vivo';
      this.status = 'ACTIVO';
    }

    const resolved = this.resolveCurrentAndNextMedia();

    return {
      status: this.status,
      phase: this.phase,
      modality: this.modality,
      engineRunning: this.engineRunning,
      signalReady,
      rtmpConnected: this.rtmpConnected,
      currentMedia: resolved.current,
      currentMediaStartedAtIso:
        this.currentItemStartedAtMs > 0 && resolved.current
          ? new Date(this.currentItemStartedAtMs).toISOString()
          : null,
      nextMedia: resolved.next,
      activeScheduleBlock: this.activeScheduleBlock,
      playlistIndex: this.playlistIndex,
      lastError: this.lastError,
      watchdogRecoveries: this.watchdogRecoveries,
      telemetry: {
        ...this.telemetry,
        lastSegmentName: disk.latestSegmentName || this.lastSegmentName,
        lastSegmentUpdatedAt:
          disk.latestSegmentMtimeMs > 0 ? new Date(disk.latestSegmentMtimeMs).toISOString() : null,
        segmentCount: disk.segmentCount,
      },
    };
  }

  private clearHlsDirectory(): void {
    this.hlsWindow = [];
    this.seenRunSegments.clear();
    this.expiredSegmentsQueue = [];
    this.pendingDiscontinuityForRun = false;
    this.mediaSequence = 0;
    this.discontinuitySequence = 0;
    this.currentRunManifestPath = null;
    this.activeConcatPlaylist = null;

    try {
      if (!fs.existsSync(this.hlsDir)) {
        fs.mkdirSync(this.hlsDir, { recursive: true });
        return;
      }
      for (const entry of fs.readdirSync(this.hlsDir)) {
        if (entry.endsWith('.ts') || entry.endsWith('.m3u8') || entry.endsWith('.tmp')) {
          try {
            fs.unlinkSync(path.join(this.hlsDir, entry));
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
  }

  private removeRunManifest(manifestPath: string | null): void {
    if (!manifestPath) return;
    try {
      if (fs.existsSync(manifestPath)) fs.unlinkSync(manifestPath);
      if (fs.existsSync(`${manifestPath}.tmp`)) fs.unlinkSync(`${manifestPath}.tmp`);
    } catch {
      // ignore
    }
  }

  private killActiveProcess(): void {
    this.syncRunManifestToPublicIndex();
    this.processGeneration++;
    const prevManifest = this.currentRunManifestPath;
    this.currentRunManifestPath = null;
    this.activeConcatPlaylist = null;
    this.removeRunManifest(prevManifest);

    const p = this.proc;
    this.proc = null;
    this.processStartedAtMs = 0;
    if (!p) return;
    try {
      p.removeAllListeners();
      p.kill('SIGTERM');
      setTimeout(() => {
        try {
          if (p.exitCode === null && !p.killed) {
            p.kill('SIGKILL');
          }
        } catch {
          // ignore
        }
      }, 1500).unref?.();
    } catch {
      // ignore
    }
  }

  private async resolveLogoCachePath(): Promise<string | null> {
    const channel = this.store.getState().channel;
    if (!channel.overlay.enabled || !channel.overlay.showLogo || !channel.logoUrl.trim()) {
      return null;
    }

    const logoUrl = channel.logoUrl.trim();
    const targetPath = path.join(this.store.cacheDir, 'channel-logo.img');
    if (
      this.cachedLogoSourceUrl === logoUrl &&
      this.cachedLogoPath &&
      fs.existsSync(this.cachedLogoPath)
    ) {
      return this.cachedLogoPath;
    }

    try {
      const saved = await safeDownloadImageToFile(logoUrl, targetPath, {
        allowLoopbackForTests: this.allowLoopbackForTests,
      });
      this.cachedLogoPath = saved;
      this.cachedLogoSourceUrl = logoUrl;
      return saved;
    } catch (err) {
      this.store.addEvent(
        'warn',
        'engine',
        `No se pudo cargar el logotipo para superposición FFmpeg: ${err instanceof Error ? err.message : 'error'}`
      );
      return null;
    }
  }

  private buildFfmpegArgs(options: {
    inputSource: string;
    isConcatManifest?: boolean;
    isYoutubeStandby?: boolean;
    standbyTitle?: string;
    isRtmpListener: boolean;
    isLiveHttp: boolean;
    loopInfinitely: boolean;
    hasAudio: boolean;
    logoFilePath: string | null;
    startNumber: number;
    runManifestPath: string;
  }): string[] {
    const channel = this.store.getState().channel;
    const overlay = channel.overlay;
    const w = this.videoWidth;
    const h = this.videoHeight;

    const args: string[] = ['-hide_banner', '-loglevel', 'info', '-nostdin', '-fflags', '+genpts'];

    if (options.isYoutubeStandby) {
      args.push('-re', '-f', 'lavfi', '-i', `color=c=0x0A0D12:s=${w}x${h}:r=30`);
    } else if (options.isRtmpListener) {
      args.push('-listen', '1', '-timeout', '600', '-f', 'flv', '-i', options.inputSource);
    } else if (options.isConcatManifest) {
      args.push('-stream_loop', '-1', '-re', '-f', 'concat', '-safe', '0', '-i', options.inputSource);
    } else if (options.isLiveHttp) {
      args.push(
        '-reconnect',
        '1',
        '-reconnect_streamed',
        '1',
        '-reconnect_delay_max',
        '5',
        '-i',
        options.inputSource
      );
    } else {
      if (options.loopInfinitely) {
        args.push('-stream_loop', '-1');
      }
      args.push('-re', '-i', options.inputSource);
    }

    let nextInputIndex = 1;
    let silentAudioIdx: number | null = null;
    if (options.isYoutubeStandby || (!options.hasAudio && !options.isRtmpListener && !options.isConcatManifest)) {
      args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
      silentAudioIdx = nextInputIndex++;
    }

    let logoInputIdx: number | null = null;
    if (options.logoFilePath && fs.existsSync(options.logoFilePath)) {
      args.push('-i', options.logoFilePath);
      logoInputIdx = nextInputIndex++;
    }

    const filterSteps: string[] = [];
    let currentVideoLabel = '[vbase]';

    filterSteps.push(
      `[0:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black,fps=30,format=yuv420p${currentVideoLabel}`
    );

    if (overlay.enabled && logoInputIdx !== null) {
      const logoScaledLabel = '[vlogo]';
      const nextLabel = '[vwithlogo]';
      const logoHeight = Math.max(32, Math.round(h * 0.09));
      const coords = getLogoOverlayCoords(overlay.logoPosition);
      filterSteps.push(`[${logoInputIdx}:v]scale=-1:${logoHeight}${logoScaledLabel}`);
      filterSteps.push(`${currentVideoLabel}${logoScaledLabel}overlay=${coords}${nextLabel}`);
      currentVideoLabel = nextLabel;
    }

    const drawFilters: string[] = [];
    if (options.isYoutubeStandby && this.fontPath) {
      const chName = sanitizeFfmpegDrawtext(channel.name || 'MI CANAL TV').slice(0, 48);
      const vidTitle = sanitizeFfmpegDrawtext(options.standbyTitle || 'Video de YouTube').slice(0, 60);
      const titleFontSize = Math.max(22, Math.round(h * 0.048));
      const subFontSize = Math.max(16, Math.round(h * 0.032));
      drawFilters.push(
        `drawtext=fontfile=${this.fontPath}:text='${chName}':fontcolor=white:fontsize=${titleFontSize}:x=(w-text_w)/2:y=${Math.round(h * 0.36)}`
      );
      drawFilters.push(
        `drawtext=fontfile=${this.fontPath}:text='Reproduciendo video de YouTube en el monitor web':fontcolor=0x94A3B8:fontsize=${subFontSize}:x=(w-text_w)/2:y=${Math.round(h * 0.47)}`
      );
      if (vidTitle) {
        drawFilters.push(
          `drawtext=fontfile=${this.fontPath}:text='${vidTitle}':fontcolor=0x38BDF8:fontsize=${subFontSize}:x=(w-text_w)/2:y=${Math.round(h * 0.56)}`
        );
      }
    }

    if (overlay.enabled && options.isRtmpListener && overlay.showLiveBadge && this.fontPath) {
      const boxW = Math.round(w * 0.115);
      const boxH = Math.round(h * 0.055);
      const fontSize = Math.max(14, Math.round(h * 0.03));
      drawFilters.push(`drawbox=x=24:y=24:w=${boxW}:h=${boxH}:color=0xDC2626@0.92:t=fill`);
      drawFilters.push(
        `drawtext=fontfile=${this.fontPath}:text='EN VIVO':fontcolor=white:fontsize=${fontSize}:x=36:y=${24 + Math.round((boxH - fontSize) / 2)}`
      );
    }

    if (overlay.tickerEnabled && overlay.tickerText.trim() && this.fontPath) {
      const safeText = sanitizeFfmpegDrawtext(overlay.tickerText);
      if (safeText) {
        const tickerPath = this.writeTickerTextFileAtomic(overlay.tickerText);
        const escapedTickerPath = tickerPath
          .replace(/\\/g, '/')
          .replace(/:/g, '\\:')
          .replace(/'/g, "\\'");
        const barH = Math.max(38, Math.round(h * 0.075));
        const fontSize = Math.max(16, Math.round(h * 0.032));
        const barY = Math.max(0, h - barH);
        const textY = Math.max(0, h - Math.round((barH + fontSize) / 2) + 1);
        drawFilters.push(`drawbox=x=0:y=${barY}:w=${w}:h=2:color=0xE11D48@0.95:t=fill`);
        drawFilters.push(`drawbox=x=0:y=${barY + 2}:w=${w}:h=${Math.max(1, barH - 2)}:color=black@0.78:t=fill`);
        drawFilters.push(
          `drawtext=fontfile=${this.fontPath}:textfile=${escapedTickerPath}:reload=1:fontcolor=white:fontsize=${fontSize}:x=w-mod(t*95\\,w+tw):y=${textY}`
        );
      }
    }

    if (drawFilters.length > 0) {
      filterSteps.push(`${currentVideoLabel}${drawFilters.join(',')}[vout]`);
      currentVideoLabel = '[vout]';
    }

    args.push('-filter_complex', filterSteps.join(';'));
    args.push('-map', currentVideoLabel);

    if (silentAudioIdx !== null) {
      args.push('-map', `${silentAudioIdx}:a:0`);
      if (!options.isYoutubeStandby) {
        args.push('-shortest');
      }
    } else {
      args.push('-map', '0:a:0?');
    }

    const gop = Math.max(30, this.hlsTimeSec * 30);
    args.push(
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-tune',
      'zerolatency',
      '-profile:v',
      'main',
      '-level',
      '3.1',
      '-pix_fmt',
      'yuv420p',
      '-b:v',
      '1800k',
      '-maxrate',
      '2200k',
      '-bufsize',
      '3600k',
      '-g',
      String(gop),
      '-keyint_min',
      String(gop),
      '-sc_threshold',
      '0',
      '-force_key_frames',
      `expr:gte(t,n_forced*${this.hlsTimeSec})`
    );

    // Real-time low-CPU dynamic audio volume normalization across all videos/streams
    const normEnabled = channel.audioNormalizationEnabled ?? channel.audioNormalization;
    if (normEnabled && silentAudioIdx === null && !options.isYoutubeStandby) {
      args.push('-af', 'dynaudnorm=f=150:g=15:p=0.90:m=10.0');
    }

    args.push(
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-ar',
      '44100',
      '-ac',
      '2',
      '-f',
      'hls',
      '-hls_time',
      String(this.hlsTimeSec),
      '-hls_list_size',
      String(this.hlsListSize + 2),
      '-start_number',
      String(options.startNumber),
      '-hls_flags',
      'omit_endlist+temp_file',
      '-hls_segment_filename',
      path.join(this.hlsDir, 'seg_%06d.ts'),
      options.runManifestPath
    );

    return args;
  }

  private parseTelemetryLine(line: string): void {
    const frameMatch = line.match(/frame=\s*(\d+)/);
    const fpsMatch = line.match(/fps=\s*([\d.]+)/);
    const bitrateMatch = line.match(/bitrate=\s*([^\s]+)/);
    const speedMatch = line.match(/speed=\s*([^\s]+)/);
    const timeMatch = line.match(/time=\s*([0-9:.]+)/);

    if (frameMatch) {
      this.telemetry.frame = Number(frameMatch[1]);
      if (this.modality === 'rtmp' && !this.rtmpConnected) {
        this.rtmpConnected = true;
        this.phase = 'en_vivo';
        this.status = 'ACTIVO';
        this.store.addEvent('info', 'rtmp', 'Señal RTMP conectada en vivo (OBS Studio / encoder).');
      }
    }
    if (fpsMatch) this.telemetry.fps = Number(fpsMatch[1]);
    if (bitrateMatch) this.telemetry.bitrate = bitrateMatch[1];
    if (speedMatch) this.telemetry.speed = speedMatch[1];
    if (timeMatch) this.telemetry.outTime = timeMatch[1];
  }

  private prepareNextRun(): { startNumber: number; runManifestPath: string } {
    const highestWindow = this.hlsWindow.reduce(
      (max, seg) => Math.max(max, Number(seg.filename.slice(4, 10))),
      0
    );
    const persisted = this.store.getState().segmentCounter;
    const startNumber = Math.max(persisted, highestWindow + 1, 1);
    this.store.bumpSegmentCounter(startNumber);

    this.pendingDiscontinuityForRun = this.hlsWindow.length > 0;
    const runManifestPath = path.join(this.hlsDir, `run_${this.processGeneration}.m3u8`);
    this.currentRunManifestPath = runManifestPath;
    return { startNumber, runManifestPath };
  }

  public notifyPlaylistUpdated(): void {
    if (!this.engineRunning || this.modality !== 'auto') return;
    const enabled = this.store.getEffectiveLinearPlaylist();
    if (enabled.length === 0) {
      this.stop().catch(() => {});
      return;
    }

    const active = this.resolveCurrentAndNextMedia().current || this.currentMedia;
    const activeIdx = active ? enabled.findIndex((m) => m.id === active.id) : -1;
    if (activeIdx < 0) {
      this.spawnAutoItem(enabled[0], 0).catch(() => {});
      return;
    }
    this.playlistIndex = activeIdx;

    // Rebuild continuous concat loop or exit single-item loop if playlist changed
    if (this.activeConcatPlaylist || (this.isLoopingSingleItem && enabled.length > 1)) {
      this.spawnAutoItem(enabled[activeIdx], activeIdx).catch(() => {});
    }
  }

  /**
   * Seamlessly reloads the active FFmpeg pipeline when live broadcast settings change
   * (e.g., scrolling ticker text/toggle, audio normalization, logo overlay, or commercial cadence).
   */
  public applyChannelConfigChange(): void {
    if (!this.engineRunning || this.modality !== 'auto') return;
    const enabled = this.store.getEffectiveLinearPlaylist();
    if (enabled.length === 0) return;

    const active = this.resolveCurrentAndNextMedia().current || this.currentMedia;
    const activeIdx = active ? enabled.findIndex((m) => m.id === active.id) : 0;
    const safeIdx = activeIdx >= 0 ? activeIdx : 0;
    this.spawnAutoItem(enabled[safeIdx], safeIdx).catch(() => {});
  }

  private armYoutubeAutoAdvanceTimer(itemId: string, remainingSec: number, gen: number): void {
    this.clearYoutubeEndTimer();
    if (!Number.isFinite(remainingSec) || remainingSec <= 0) return;
    const delayMs = Math.max(3000, Math.min(86400 * 1000, Math.round((remainingSec + 2) * 1000)));
    this.youtubeEndTimer = setTimeout(() => {
      if (
        gen !== this.processGeneration ||
        !this.engineRunning ||
        this.modality !== 'auto' ||
        this.currentMedia?.id !== itemId
      ) {
        return;
      }
      this.handleItemEnded(itemId).catch(() => {});
    }, delayMs);
    this.youtubeEndTimer.unref?.();
  }

  public reportMediaDuration(mediaId: string, durationSec: number): void {
    const clean = Math.round(durationSec);
    if (!Number.isFinite(clean) || clean < 2 || clean > 86400) return;

    const list = this.store.getState().contents;
    const idx = list.findIndex((c) => c.id === mediaId);
    if (idx >= 0) {
      const existing = list[idx];
      if (Math.abs((existing.durationSec || 0) - clean) >= 2) {
        const nextList = [...list];
        nextList[idx] = {
          ...existing,
          durationSec: clean,
          updatedAt: new Date().toISOString(),
        };
        this.store.setContents(nextList);
        if (this.currentMedia?.id === mediaId) {
          this.currentMedia = nextList[idx];
        }
      }
    }

    if (
      this.engineRunning &&
      this.modality === 'auto' &&
      this.currentMedia?.id === mediaId &&
      this.currentMedia.sourceType === 'youtube'
    ) {
      const elapsedSec = this.currentItemStartedAtMs > 0
        ? Math.max(0, (Date.now() - this.currentItemStartedAtMs) / 1000)
        : 0;
      const remainingSec = Math.max(2, clean - elapsedSec);
      this.armYoutubeAutoAdvanceTimer(mediaId, remainingSec, this.processGeneration);
    }
  }

  public async handleItemEnded(mediaId: string): Promise<MediaItem | null> {
    if (!this.engineRunning || this.modality !== 'auto') return this.currentMedia;
    if (!this.currentMedia || this.currentMedia.id !== mediaId) {
      return this.currentMedia;
    }

    const enabled = this.store.getEffectiveLinearPlaylist();
    if (enabled.length === 0) {
      await this.stop();
      return null;
    }

    const currentIdx =
      this.playlistIndex >= 0 &&
      this.playlistIndex < enabled.length &&
      enabled[this.playlistIndex]?.id === mediaId
        ? this.playlistIndex
        : enabled.findIndex((m) => m.id === mediaId);
    const nextIdx = currentIdx >= 0 ? (currentIdx + 1) % enabled.length : 0;
    const nextItem = enabled[nextIdx];
    this.activeScheduleBlock = null;
    await this.spawnAutoItem(nextItem, nextIdx);
    return nextItem;
  }

  private async spawnAutoItem(item: MediaItem, index: number): Promise<void> {
    this.clearYoutubeEndTimer();
    this.killActiveProcess();
    const gen = this.processGeneration;

    const enabled = this.store.getEffectiveLinearPlaylist();
    const isYoutube = item.sourceType === 'youtube';
    const allLocalUploads =
      !isYoutube &&
      enabled.length > 1 &&
      !this.activeScheduleBlock &&
      enabled.every((m) => m.sourceType === 'upload' && Boolean(m.filePath) && fs.existsSync(m.filePath!));

    const loopInfinitely =
      !isYoutube && enabled.length === 1 && !item.isLiveSource && !this.activeScheduleBlock;
    this.isLoopingSingleItem = loopInfinitely;

    this.currentMedia = item;
    this.currentItemStartedAtMs = Date.now();
    this.playlistIndex = index;
    this.modality = 'auto';
    this.rtmpConnected = false;
    this.engineRunning = true;
    this.lastError = null;
    this.phaseStartedAtMs = Date.now();
    this.store.setDesiredState({ running: true, modality: 'auto', currentMediaId: item.id });

    if (isYoutube) {
      this.phase = 'activo';
      this.status = 'ACTIVO';
      if (item.durationSec && item.durationSec > 1) {
        this.armYoutubeAutoAdvanceTimer(item.id, item.durationSec, gen);
      }
    } else if (this.hlsWindow.length === 0) {
      this.phase = 'iniciando';
      this.status = 'ACTIVO';
    } else {
      this.phase = 'activo';
      this.status = 'ACTIVO';
    }

    // Seamless zero-discontinuity multi-video concat loop for uploaded clips
    let concatManifestPath: string | null = null;
    let rotatedPlaylist: MediaItem[] | null = null;
    if (allLocalUploads) {
      try {
        rotatedPlaylist = [...enabled.slice(index), ...enabled.slice(0, index)];
        const normPaths: string[] = [];
        for (const clip of rotatedPlaylist) {
          if (gen !== this.processGeneration || !this.engineRunning) return;
          const normPath = await this.ensureNormalizedUploadClip(clip);
          normPaths.push(normPath);
        }
        if (gen !== this.processGeneration || !this.engineRunning) return;
        fs.mkdirSync(this.store.cacheDir, { recursive: true });
        concatManifestPath = path.join(this.store.cacheDir, `playlist_${gen}.ffconcat`);
        const lines = normPaths.map((p) => `file '${escapeFfconcatPath(p)}'`);
        fs.writeFileSync(concatManifestPath, `${lines.join('\n')}\n`, 'utf-8');
      } catch (err) {
        this.store.addEvent(
          'warn',
          'engine',
          `No se pudo preparar lista continua concat (${err instanceof Error ? err.message : 'error'}), usando reproducción directa.`
        );
        concatManifestPath = null;
        rotatedPlaylist = null;
      }
    }

    const logoFilePath = await this.resolveLogoCachePath();
    if (gen !== this.processGeneration || !this.engineRunning) return;

    const { startNumber, runManifestPath } = this.prepareNextRun();
    this.phaseStartedAtMs = Date.now();

    if (concatManifestPath && rotatedPlaylist) {
      this.activeConcatPlaylist = rotatedPlaylist;
      this.activeConcatStartedAtMs = Date.now();
    } else {
      this.activeConcatPlaylist = null;
    }

    const inputSource =
      concatManifestPath ||
      (item.sourceType === 'upload' && item.filePath ? item.filePath : item.url);

    const args = this.buildFfmpegArgs({
      inputSource,
      isConcatManifest: Boolean(concatManifestPath),
      isYoutubeStandby: isYoutube,
      standbyTitle: isYoutube ? item.title : undefined,
      isRtmpListener: false,
      isLiveHttp: !isYoutube && !concatManifestPath && item.isLiveSource,
      loopInfinitely: !isYoutube && !concatManifestPath && loopInfinitely,
      hasAudio: isYoutube ? false : Boolean(concatManifestPath) || item.hasAudio,
      logoFilePath,
      startNumber,
      runManifestPath,
    });

    const child = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    this.proc = child;
    this.processStartedAtMs = Date.now();
    let stderrTail = '';

    child.stderr?.on('data', (chunk: Buffer) => {
      if (gen !== this.processGeneration) return;
      const text = chunk.toString('utf-8');
      stderrTail = (stderrTail + text).slice(-1200);
      for (const line of text.split(/[\r\n]+/)) {
        if (line.includes('frame=') || line.includes('time=')) {
          this.parseTelemetryLine(line);
        }
      }
    });

    child.on('error', (err) => {
      if (gen !== this.processGeneration) return;
      if (isYoutube) {
        this.store.addEvent('warn', 'engine', `Placa HLS auxiliar no disponible durante YouTube: ${err.message}`);
        return;
      }
      this.lastError = `Error al iniciar FFmpeg: ${err.message}`;
      this.status = 'ERROR';
      this.phase = 'error';
      this.store.addEvent('error', 'engine', this.lastError);
    });

    child.on('close', (code) => {
      if (gen !== this.processGeneration) return;
      this.syncRunManifestToPublicIndex();
      this.removeRunManifest(runManifestPath);
      if (concatManifestPath) {
        try {
          if (fs.existsSync(concatManifestPath)) fs.unlinkSync(concatManifestPath);
        } catch {
          // ignore
        }
      }
      this.proc = null;
      this.processStartedAtMs = 0;

      if (!this.engineRunning || this.modality !== 'auto') return;

      // YouTube slots advance via player ENDED event, duration timer, or manual Next (not standby slate close)
      if (isYoutube) return;

      const currentEnabled = this.store.getEffectiveLinearPlaylist();
      if (currentEnabled.length === 0) {
        this.lastError = 'No quedan contenidos activos para continuar la transmisión.';
        this.status = 'ERROR';
        this.phase = 'error';
        this.engineRunning = false;
        this.store.addEvent('error', 'engine', this.lastError);
        return;
      }

      if (code !== 0) {
        const msg = stderrTail.trim().split('\n').pop() || `Código de salida ${code}`;
        this.store.addEvent(
          'warn',
          'engine',
          `FFmpeg finalizó "${item.title}" con error (${code}): ${msg.slice(0, 140)}. Avanzando al siguiente contenido.`
        );
      }

      const nextIdx = (this.playlistIndex + 1) % currentEnabled.length;
      const delayMs = code === 0 ? 0 : 1200;
      const launchNext = () => {
        if (gen !== this.processGeneration || !this.engineRunning || this.modality !== 'auto') return;
        const freshEnabled = this.store.getEffectiveLinearPlaylist();
        if (freshEnabled.length === 0) return;
        const targetIdx = nextIdx % freshEnabled.length;
        this.spawnAutoItem(freshEnabled[targetIdx], targetIdx).catch(() => {});
      };

      if (delayMs === 0) {
        launchNext();
      } else {
        setTimeout(launchNext, delayMs).unref?.();
      }
    });
  }

  public async startAuto(targetMediaId?: string): Promise<void> {
    const enabled = this.store.getEffectiveLinearPlaylist();
    if (enabled.length === 0) {
      throw new Error(
        'Agrega y activa al menos un contenido antes de iniciar la programación automática.'
      );
    }

    if (this.blockEndTimer) {
      clearTimeout(this.blockEndTimer);
      this.blockEndTimer = null;
    }

    let idx = 0;
    if (targetMediaId) {
      const found = enabled.findIndex((m) => m.id === targetMediaId);
      if (found >= 0) idx = found;
    }

    this.store.addEvent(
      'info',
      'engine',
      `Iniciando Programación Automática con "${enabled[idx].title}".`
    );
    await this.spawnAutoItem(enabled[idx], idx);
  }

  public async playNow(mediaId: string): Promise<void> {
    const enabled = this.store.getEffectiveLinearPlaylist();
    const idx = enabled.findIndex((m) => m.id === mediaId);
    if (idx < 0) {
      throw new Error('El contenido seleccionado no existe o está desactivado.');
    }
    this.activeScheduleBlock = null;
    this.store.addEvent('info', 'content', `Emitir ahora: "${enabled[idx].title}".`);
    await this.spawnAutoItem(enabled[idx], idx);
  }

  public async nextContent(): Promise<MediaItem> {
    const enabled = this.store.getEffectiveLinearPlaylist();
    if (enabled.length === 0) {
      throw new Error('No hay contenidos activos en la lista.');
    }
    const active = this.resolveCurrentAndNextMedia().current || this.currentMedia;
    const currentIdx =
      this.playlistIndex >= 0 &&
      this.playlistIndex < enabled.length &&
      (!active || enabled[this.playlistIndex]?.id === active.id)
        ? this.playlistIndex
        : active
          ? enabled.findIndex((m) => m.id === active.id)
          : 0;
    const nextIdx = currentIdx >= 0 ? (currentIdx + 1) % enabled.length : 0;
    const nextItem = enabled[nextIdx];
    this.activeScheduleBlock = null;
    this.store.addEvent('info', 'content', `Salto manual al siguiente contenido: "${nextItem.title}".`);
    await this.spawnAutoItem(nextItem, nextIdx);
    return nextItem;
  }

  public async startRtmpLive(): Promise<void> {
    this.clearYoutubeEndTimer();
    this.killActiveProcess();
    const gen = this.processGeneration;

    if (this.blockEndTimer) {
      clearTimeout(this.blockEndTimer);
      this.blockEndTimer = null;
    }

    this.isLoopingSingleItem = false;
    this.activeConcatPlaylist = null;
    this.modality = 'rtmp';
    this.engineRunning = true;
    this.rtmpConnected = false;
    this.currentMedia = null;
    this.currentItemStartedAtMs = 0;
    this.activeScheduleBlock = null;
    this.lastError = null;
    this.phase = 'esperando_rtmp';
    this.status = 'ACTIVO';
    this.phaseStartedAtMs = Date.now();
    this.store.setDesiredState({ running: true, modality: 'rtmp', currentMediaId: null });

    const { startNumber, runManifestPath } = this.prepareNextRun();
    const streamKey = this.store.getState().rtmpStreamKey;
    const rtmpListenUrl = `rtmp://0.0.0.0:${this.rtmpPort}/${this.rtmpApp}/${streamKey}`;
    const logoFilePath = await this.resolveLogoCachePath();

    if (gen !== this.processGeneration || !this.engineRunning) return;

    this.store.addEvent(
      'info',
      'rtmp',
      `Receptor RTMP armado en puerto ${this.rtmpPort}/${this.rtmpApp}. Esperando señal en vivo (OBS Studio).`
    );

    const args = this.buildFfmpegArgs({
      inputSource: rtmpListenUrl,
      isRtmpListener: true,
      isLiveHttp: true,
      loopInfinitely: false,
      hasAudio: true,
      logoFilePath,
      startNumber,
      runManifestPath,
    });

    const child = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    this.proc = child;
    this.processStartedAtMs = Date.now();
    let stderrTail = '';

    child.stderr?.on('data', (chunk: Buffer) => {
      if (gen !== this.processGeneration) return;
      const text = chunk.toString('utf-8');
      stderrTail = (stderrTail + text).slice(-1200);
      for (const line of text.split(/[\r\n]+/)) {
        if (line.includes('frame=') || line.includes('time=')) {
          this.parseTelemetryLine(line);
        }
      }
    });

    child.on('error', (err) => {
      if (gen !== this.processGeneration) return;
      this.lastError = `Error en receptor RTMP FFmpeg: ${err.message}`;
      this.status = 'ERROR';
      this.phase = 'error';
      this.store.addEvent('error', 'rtmp', this.lastError);
    });

    child.on('close', (code) => {
      if (gen !== this.processGeneration) return;
      this.syncRunManifestToPublicIndex();
      this.removeRunManifest(runManifestPath);
      this.proc = null;
      this.processStartedAtMs = 0;
      const wasConnected = this.rtmpConnected;
      this.rtmpConnected = false;

      if (!this.engineRunning || this.modality !== 'rtmp') return;

      const channel = this.store.getState().channel;
      const enabled = this.store.getEnabledContents();

      if (wasConnected && channel.returnToAutoAfterLive && enabled.length > 0) {
        this.store.addEvent(
          'info',
          'rtmp',
          'Transmisión en vivo RTMP finalizada. Regresando automáticamente a Programación Automática en la misma URL M3U8.'
        );
        this.startAuto().catch((err) => {
          this.lastError = err instanceof Error ? err.message : 'Error al volver a Automático';
          this.status = 'ERROR';
          this.phase = 'error';
        });
        return;
      }

      if (!wasConnected && code !== 0) {
        const msg = stderrTail.trim().split('\n').pop() || `código ${code}`;
        if (/Address already in use|Permission denied/i.test(stderrTail)) {
          this.lastError = `No se pudo abrir el puerto RTMP ${this.rtmpPort}: ${msg.slice(0, 140)}`;
          this.status = 'ERROR';
          this.phase = 'error';
          this.engineRunning = false;
          this.store.setDesiredState({ running: false });
          this.store.addEvent('error', 'rtmp', this.lastError);
          return;
        }
      }

      if (this.engineRunning && this.modality === 'rtmp') {
        this.store.addEvent('info', 'rtmp', 'Receptor RTMP re-armado a la espera de nueva conexión.');
        setTimeout(() => {
          if (gen !== this.processGeneration || !this.engineRunning || this.modality !== 'rtmp') return;
          this.startRtmpLive().catch(() => {});
        }, 600).unref?.();
      }
    });
  }

  public async rotateRtmpKeyHot(): Promise<string> {
    const newKey = this.store.rotateRtmpStreamKey();
    this.store.addEvent('warn', 'security', 'Clave privada RTMP rotada por el administrador.');
    if (this.engineRunning && this.modality === 'rtmp') {
      this.store.addEvent('info', 'rtmp', 'Reiniciando receptor RTMP en caliente con la nueva clave.');
      await this.startRtmpLive();
    }
    return newKey;
  }

  public async stop(): Promise<void> {
    this.clearYoutubeEndTimer();
    this.engineRunning = false;
    this.isLoopingSingleItem = false;
    this.activeConcatPlaylist = null;
    this.rtmpConnected = false;
    this.status = 'DETENIDO';
    this.phase = 'detenido';
    this.currentMedia = null;
    this.currentItemStartedAtMs = 0;
    this.activeScheduleBlock = null;
    this.lastError = null;
    this.telemetry = {
      frame: null,
      fps: null,
      bitrate: null,
      speed: null,
      outTime: null,
      lastSegmentName: null,
      lastSegmentUpdatedAt: null,
      segmentCount: 0,
    };

    if (this.blockEndTimer) {
      clearTimeout(this.blockEndTimer);
      this.blockEndTimer = null;
    }

    this.killActiveProcess();
    this.clearHlsDirectory();
    this.store.setDesiredState({ running: false, currentMediaId: null });
    this.store.addEvent('info', 'engine', 'Transmisión detenida y señal HLS retirada del disco.');
  }

  public async stopAll(): Promise<void> {
    await this.stop();
  }

  private async tickScheduler(): Promise<void> {
    if (!this.engineRunning || this.modality !== 'auto') return;

    const state = this.store.getState();
    const clock = getChannelLocalClock(state.channel.timezone);

    for (const block of state.schedule) {
      if (!block.enabled) continue;
      if (block.date !== clock.date) continue;

      const blockMin = parseHHMMToMinutes(block.startTime);
      if (blockMin !== clock.totalMinutes) continue;

      const fireKey = `${block.id}:${block.date}:${block.startTime}`;
      if (this.firedScheduleKeys.has(fireKey)) continue;
      this.firedScheduleKeys.add(fireKey);

      const enabled = this.store.getEffectiveLinearPlaylist();
      if (enabled.length === 0) continue;

      this.activeScheduleBlock = block;
      if (this.blockEndTimer) {
        clearTimeout(this.blockEndTimer);
        this.blockEndTimer = null;
      }

      if (block.targetType === 'item' && block.mediaId) {
        const idx = enabled.findIndex((m) => m.id === block.mediaId);
        if (idx >= 0) {
          this.store.addEvent(
            'info',
            'schedule',
            `Ejecutando bloque programado "${block.title}" (${block.startTime}) → "${enabled[idx].title}".`
          );
          await this.spawnAutoItem(enabled[idx], idx);
        }
      } else {
        this.store.addEvent(
          'info',
          'schedule',
          `Ejecutando bloque programado "${block.title}" (${block.startTime}) → Lista completa desde el inicio.`
        );
        await this.spawnAutoItem(enabled[0], 0);
      }

      if (block.durationMin && block.durationMin > 0) {
        this.blockEndTimer = setTimeout(() => {
          if (
            this.engineRunning &&
            this.modality === 'auto' &&
            this.activeScheduleBlock?.id === block.id
          ) {
            this.activeScheduleBlock = null;
            this.nextContent().catch(() => {});
          }
        }, block.durationMin * 60 * 1000);
        this.blockEndTimer.unref?.();
      }
      break;
    }
  }

  private async tickWatchdog(): Promise<void> {
    if (!this.engineRunning || this.modality !== 'auto') return;
    if (this.normalizingInFlight.size > 0) return;
    if (this.currentMedia?.sourceType === 'youtube') return;

    const now = Date.now();
    if (now - this.phaseStartedAtMs < this.watchdogStaleMs) return;

    const disk = this.scanHlsDiskState();
    const lastWrite = disk.latestSegmentMtimeMs || this.lastSegmentMtimeMs || this.phaseStartedAtMs;
    const staleForMs = now - lastWrite;

    if (staleForMs > this.watchdogStaleMs) {
      this.watchdogRecoveries++;
      const state = this.store.getState();
      const enabled = this.store.getEffectiveLinearPlaylist();
      if (enabled.length === 0) return;

      const fallbackId = state.channel.fallbackMediaId;
      let targetIdx = (this.playlistIndex + 1) % enabled.length;
      if (fallbackId) {
        const fbIdx = enabled.findIndex((m) => m.id === fallbackId);
        if (fbIdx >= 0 && this.currentMedia?.id !== fallbackId) {
          targetIdx = fbIdx;
        }
      }

      const target = enabled[targetIdx];
      this.store.addEvent(
        'warn',
        'watchdog',
        `Watchdog detectó flujo congelado (${Math.round(staleForMs / 1000)}s sin segmentos nuevos). Recuperando automáticamente con "${target.title}".`
      );
      await this.spawnAutoItem(target, targetIdx);
    }
  }
}
