import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import type { FfmpegBroadcastEngine } from './ffmpegEngine.ts';
import { buildChannelM3u, buildXmltvEpg } from './m3uAndEpg.ts';
import type { EngineStateStore } from './stateStore.ts';

export type PublicTunnelStatus = 'off' | 'connecting' | 'active' | 'error';

export interface PublicIptvTunnelOptions {
  engine: FfmpegBroadcastEngine;
  store: EngineStateStore;
  binDir: string;
}

const TRY_CLOUDFLARE_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

function resolveCloudflaredDownloadUrl(): string | null {
  if (process.platform !== 'linux') return null;
  if (process.arch === 'x64') {
    return 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64';
  }
  if (process.arch === 'arm64') {
    return 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64';
  }
  return null;
}

function findExistingBinary(binDir: string): string | null {
  const candidates = [
    path.join(binDir, 'cloudflared'),
    '/usr/local/bin/cloudflared',
    '/usr/bin/cloudflared',
  ];
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // keep looking
    }
  }
  return null;
}

async function downloadFileFollowingRedirects(url: string, destPath: string): Promise<void> {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const resp = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(45000),
  });
  if (!resp.ok || !resp.body) {
    throw new Error(`HTTP ${resp.status} descargando cloudflared`);
  }
  const tmpPath = `${destPath}.tmp.${process.pid}`;
  const arrayBuffer = await resp.arrayBuffer();
  fs.writeFileSync(tmpPath, Buffer.from(arrayBuffer));
  fs.chmodSync(tmpPath, 0o755);
  fs.renameSync(tmpPath, destPath);
}

/**
 * Exposes ONLY read-only IPTV broadcast endpoints (/live/*, /canal.m3u, /epg.xml, /health)
 * over an automatic public HTTPS Cloudflare Quick Tunnel so external players like VLC,
 * Kodi, Smart TVs, and IPTV Smarters can connect directly without Google session cookies.
 * Admin routes (/api/*) and the web panel are NEVER exposed through this listener.
 */
export class PublicIptvTunnel {
  private readonly engine: FfmpegBroadcastEngine;
  private readonly store: EngineStateStore;
  private readonly binDir: string;

  private server: http.Server | null = null;
  private localPort: number | null = null;
  private proc: ChildProcess | null = null;
  private status: PublicTunnelStatus = 'off';
  private publicUrl: string | null = null;
  private lastError: string | null = null;
  private destroyed = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private verifyGeneration = 0;

  constructor(options: PublicIptvTunnelOptions) {
    this.engine = options.engine;
    this.store = options.store;
    this.binDir = options.binDir;
  }

  getStatus(): PublicTunnelStatus {
    return this.status;
  }

  getPublicUrl(): string | null {
    return this.status === 'active' ? this.publicUrl : null;
  }

  getLastError(): string | null {
    return this.lastError;
  }

  async start(): Promise<void> {
    if (this.destroyed) return;
    if (this.status === 'connecting' || this.status === 'active') return;

    this.status = 'connecting';
    this.lastError = null;

    try {
      await this.ensureReadOnlyServer();
      const binPath = await this.ensureCloudflaredBinary();
      if (this.destroyed || !this.localPort) return;
      this.spawnCloudflared(binPath, this.localPort);
    } catch (err) {
      this.status = 'error';
      this.lastError =
        err instanceof Error ? err.message : 'No se pudo iniciar el túnel público IPTV.';
      this.store.addEvent(
        'warn',
        'engine',
        `No se pudo abrir el enlace público directo para VLC: ${this.lastError}`
      );
      this.scheduleReconnect(15000);
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.verifyGeneration++;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.proc) {
      try {
        this.proc.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.proc = null;
    }
    if (this.server) {
      try {
        this.server.close();
      } catch {
        // ignore
      }
      this.server = null;
    }
    this.publicUrl = null;
    this.status = 'off';
  }

  private async ensureReadOnlyServer(): Promise<void> {
    if (this.server && this.localPort) return;

    const app = express();
    app.disable('x-powered-by');

    // Read-only CORS + non-indexing headers for IPTV players
    app.use((_req, res, next) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      next();
    });

    app.options('*', (_req, res) => {
      res.status(204).end();
    });

    const handleHealth = (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      if (req.method === 'HEAD') {
        res.status(200).end();
        return;
      }
      res.status(200).json({ ok: true, service: 'MI CANAL TV Public IPTV Relay' });
    };
    app.get('/health', handleHealth);
    app.head('/health', handleHealth);

    const serveManifest = (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      if (!this.engine.isSignalReady()) {
        if (req.method === 'HEAD') {
          res.status(503).end();
          return;
        }
        res.status(503).json({
          error: 'El canal no está transmitiendo una señal HLS activa en este momento.',
        });
        return;
      }
      const manifestPath = this.engine.getManifestPath();
      if (!fs.existsSync(manifestPath)) {
        res.status(503).json({ error: 'Manifiesto HLS aún no disponible en disco.' });
        return;
      }
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      if (req.method === 'HEAD') {
        res.status(200).end();
        return;
      }
      res.status(200).send(fs.readFileSync(manifestPath, 'utf-8'));
    };
    app.get('/live/index.m3u8', serveManifest);
    app.head('/live/index.m3u8', serveManifest);

    const serveSegment = (req: Request, res: Response) => {
      if (!this.engine.getRuntimeSnapshot().engineRunning) {
        res.status(503).end();
        return;
      }
      const segName = String(req.params.segment || '');
      const resolved = this.engine.resolveSegmentPath(segName);
      if (!resolved || !fs.existsSync(resolved)) {
        res.status(404).end();
        return;
      }
      res.setHeader('Content-Type', 'video/mp2t');
      res.setHeader('Cache-Control', 'public, max-age=15');
      if (req.method === 'HEAD') {
        const stat = fs.statSync(resolved);
        res.setHeader('Content-Length', String(stat.size));
        res.setHeader('Accept-Ranges', 'bytes');
        res.status(200).end();
        return;
      }
      res.sendFile(resolved);
    };
    app.get('/live/:segment', serveSegment);
    app.head('/live/:segment', serveSegment);

    const serveM3u = (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      if (!this.engine.isSignalReady()) {
        if (req.method === 'HEAD') {
          res.status(503).end();
          return;
        }
        res.status(503).json({
          error: 'La lista M3U no está disponible mientras no exista una señal HLS activa.',
        });
        return;
      }
      const base = this.publicUrl || `http://127.0.0.1:${this.localPort}`;
      const m3u = buildChannelM3u(this.store.getState().channel, base);
      res.setHeader('Content-Type', 'audio/x-mpegurl; charset=utf-8');
      if (req.query.download === '1') {
        res.setHeader('Content-Disposition', 'attachment; filename="mi-canal-tv.m3u"');
      }
      if (req.method === 'HEAD') {
        res.setHeader('Content-Length', String(Buffer.byteLength(m3u, 'utf-8')));
        res.status(200).end();
        return;
      }
      res.status(200).send(m3u);
    };
    app.get('/canal.m3u', serveM3u);
    app.head('/canal.m3u', serveM3u);

    const serveEpg = (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      const state = this.store.getState();
      const snap = this.engine.getRuntimeSnapshot();
      const xml = buildXmltvEpg({
        channel: state.channel,
        contents: state.contents,
        schedule: state.schedule,
        currentMedia: snap.currentMedia,
        activeBlock: snap.activeScheduleBlock,
        isLiveRtmp: snap.modality === 'rtmp' && snap.rtmpConnected,
      });
      if (req.method === 'HEAD') {
        res.setHeader('Content-Length', String(Buffer.byteLength(xml, 'utf-8')));
        res.status(200).end();
        return;
      }
      res.status(200).send(xml);
    };
    app.get('/epg.xml', serveEpg);
    app.head('/epg.xml', serveEpg);

    // Block every other path explicitly (never expose /api or admin UI)
    app.use((_req, res) => {
      res.status(404).type('text/plain').send('Not Found');
    });

    await new Promise<void>((resolve, reject) => {
      const srv = app.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        if (addr && typeof addr === 'object') {
          this.server = srv;
          this.localPort = addr.port;
          resolve();
        } else {
          reject(new Error('No se pudo obtener el puerto local del relay IPTV.'));
        }
      });
      srv.on('error', reject);
    });
  }

  private async ensureCloudflaredBinary(): Promise<string> {
    const existing = findExistingBinary(this.binDir);
    if (existing) return existing;

    const downloadUrl = resolveCloudflaredDownloadUrl();
    if (!downloadUrl) {
      throw new Error('Plataforma no compatible para descarga automática de cloudflared.');
    }
    const targetPath = path.join(this.binDir, 'cloudflared');
    await downloadFileFollowingRedirects(downloadUrl, targetPath);
    return targetPath;
  }

  private spawnCloudflared(binPath: string, port: number): void {
    if (this.destroyed) return;
    const gen = ++this.verifyGeneration;
    let discoveredUrl: string | null = null;

    const namedToken = (process.env.CLOUDFLARE_TUNNEL_TOKEN || '').trim();
    const fixedPublicUrl = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
    const isNamedTunnel = Boolean(namedToken);

    const args = isNamedTunnel
      ? ['tunnel', '--no-autoupdate', 'run', '--token', namedToken]
      : [
          'tunnel',
          '--url',
          `http://127.0.0.1:${port}`,
          '--no-autoupdate',
          '--protocol',
          'http2',
        ];

    const child = spawn(binPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc = child;

    if (isNamedTunnel && fixedPublicUrl && /^https?:\/\//i.test(fixedPublicUrl)) {
      discoveredUrl = fixedPublicUrl;
      void this.verifyAndActivateUrl(fixedPublicUrl, gen);
    }

    const handleLine = (chunk: Buffer) => {
      if (this.destroyed || gen !== this.verifyGeneration) return;
      const text = chunk.toString('utf-8');
      if (!discoveredUrl && !isNamedTunnel) {
        const match = text.match(TRY_CLOUDFLARE_RE);
        if (match && match[0]) {
          discoveredUrl = match[0].replace(/\/+$/, '');
          void this.verifyAndActivateUrl(discoveredUrl, gen);
        }
      }
    };

    child.stdout?.on('data', handleLine);
    child.stderr?.on('data', handleLine);

    child.on('error', (err) => {
      if (this.destroyed || gen !== this.verifyGeneration) return;
      this.proc = null;
      this.publicUrl = null;
      this.status = 'error';
      this.lastError = err.message;
      this.scheduleReconnect(10000);
    });

    child.on('exit', () => {
      if (this.destroyed || gen !== this.verifyGeneration) return;
      this.proc = null;
      this.publicUrl = null;
      this.status = 'connecting';
      this.scheduleReconnect(4000);
    });
  }

  private async verifyAndActivateUrl(candidateUrl: string, gen: number): Promise<void> {
    const hostname = new URL(candidateUrl).hostname;

    // Wait briefly so Cloudflare finishes registering the quick-tunnel edge before querying DNS
    await new Promise((r) => setTimeout(r, 3500));

    // Step 1: Confirm public DNS A record exists via 1.1.1.1 DoH (avoids negative NXDOMAIN caching)
    for (let attempt = 0; attempt < 15; attempt++) {
      if (this.destroyed || gen !== this.verifyGeneration) return;
      try {
        const doh = await fetch(
          `https://1.1.1.1/dns-query?name=${encodeURIComponent(hostname)}&type=A`,
          {
            headers: { accept: 'application/dns-json' },
            signal: AbortSignal.timeout(4000),
          }
        );
        if (doh.ok) {
          const json = (await doh.json()) as { Status?: number; Answer?: Array<{ data?: string }> };
          if (json.Status === 0 && Array.isArray(json.Answer) && json.Answer.length > 0) {
            break;
          }
        }
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 1000));
    }

    // Step 2: Confirm our read-only /health endpoint responds HTTP 200 through Cloudflare
    for (let attempt = 0; attempt < 15; attempt++) {
      if (this.destroyed || gen !== this.verifyGeneration) return;
      try {
        const resp = await fetch(`${candidateUrl}/health`, {
          signal: AbortSignal.timeout(4000),
        });
        if (resp.ok) {
          if (this.destroyed || gen !== this.verifyGeneration) return;
          this.publicUrl = candidateUrl;
          this.status = 'active';
          this.lastError = null;
          this.store.addEvent(
            'info',
            'engine',
            `Enlace público directo para VLC e IPTV activado: ${candidateUrl}`
          );
          return;
        }
      } catch {
        // tunnel edge still warming up
      }
      await new Promise((r) => setTimeout(r, 1000));
    }

    if (!this.destroyed && gen === this.verifyGeneration && this.proc) {
      this.publicUrl = candidateUrl;
      this.status = 'active';
      this.lastError = null;
      this.store.addEvent(
        'info',
        'engine',
        `Enlace público directo para VLC e IPTV disponible: ${candidateUrl}`
      );
    }
  }

  private scheduleReconnect(delayMs: number): void {
    if (this.destroyed) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.destroyed) {
        this.status = 'off';
        void this.start();
      }
    }, delayMs);
  }
}
