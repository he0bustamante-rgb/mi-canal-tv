import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import multer from 'multer';
import { z } from 'zod';
import type {
  EngineStatusResponse,
  MediaItem,
  RtmpConfigResponse,
  ScheduleBlock,
  SystemStatsResponse,
  UserRole,
} from '../../shared/types.ts';
import { planScheduleWithGemini } from './aiPlanner.ts';
import { FfmpegBroadcastEngine } from './ffmpegEngine.ts';
import { generateAutoInstaller } from './installerGenerator.ts';
import { buildChannelM3u, buildXmltvEpg } from './m3uAndEpg.ts';
import { probeMediaWithFfprobe } from './mediaProbe.ts';
import { PublicIptvTunnel } from './publicTunnel.ts';
import {
  ADMIN_SESSION_COOKIE_NAME,
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  createAdminSessionToken,
  decodeAndVerifySessionToken,
  ensurePathInsideDir,
  getSessionCookieName,
  hashAdminPassword,
  hashPasswordWithSalt,
  parseCookieHeader,
  sanitizeInstanceId,
  timingSafeSecretEquals,
  validateExternalMediaUrl,
  verifyAdminPassword,
  verifyFirebaseIdToken,
  verifyPasswordWithSalt,
  type CertProvider,
  type DnsResolver,
} from './security.ts';
import { EngineStateStore, generateRecordId } from './stateStore.ts';
import { getChannelLocalClock, normalizeTimeZone } from './timeUtils.ts';
import { extractYouTubeVideoId, validateYouTubeVideo } from './youtube.ts';

interface AuthenticatedRequest extends Request {
  authRole?: UserRole;
  authUsername?: string;
}

export interface CreateEngineAppOptions {
  dataDir?: string;
  uploadsDir?: string;
  hlsDir?: string;
  httpPort?: number;
  instanceId?: string;
  rtmpPort?: number;
  rtmpApp?: string;
  rtmpHost?: string;
  adminApiKey?: string;
  sessionSecret?: string;
  geminiApiKey?: string;
  allowFileUploads?: boolean;
  maxUploadMb?: number;
  clientMaxStorageMb?: number;
  hlsTimeSec?: number;
  watchdogIntervalMs?: number;
  watchdogStaleMs?: number;
  videoWidth?: number;
  videoHeight?: number;
  disableRateLimit?: boolean;
  allowLoopbackForTests?: boolean;
  dnsResolver?: DnsResolver;
  certProvider?: CertProvider;
  firebaseProjectId?: string;
  geminiFetchImpl?: typeof fetch;
  youtubeFetchImpl?: typeof fetch;
  enablePublicTunnel?: boolean;
}

const CLIENT_FORBIDDEN_CHANNEL_FIELDS = [
  'publicStreamBaseUrl',
  'rtmpPublicHost',
  'rtmpPort',
  'rtmpApp',
  'videoWidth',
  'videoHeight',
  'videoBitrateKbps',
  'audioBitrateKbps',
  'hlsSegmentSeconds',
  'audioNormalizationEnabled',
  'audioNormalization',
] as const;

const ChannelUpdateSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().max(300).optional(),
  timezone: z.string().trim().min(2).max(64).optional(),
  logoUrl: z.string().trim().max(1000).optional(),
  tvgId: z.string().trim().min(1).max(64).optional(),
  groupTitle: z.string().trim().min(1).max(80).optional(),
  fallbackMediaId: z.string().trim().max(64).nullable().optional(),
  autoResumeOnBoot: z.boolean().optional(),
  returnToAutoAfterLive: z.boolean().optional(),
  audioNormalization: z.boolean().optional(),
  audioNormalizationEnabled: z.boolean().optional(),
  commercialEveryN: z.number().int().min(0).max(20).optional(),
  bumperEnabled: z.boolean().optional(),
  bumperEveryN: z.number().int().min(0).max(20).optional(),
  overlay: z
    .object({
      enabled: z.boolean().optional(),
      showLogo: z.boolean().optional(),
      logoPosition: z.enum(['top-left', 'top-right', 'bottom-left', 'bottom-right']).optional(),
      showLiveBadge: z.boolean().optional(),
      tickerEnabled: z.boolean().optional(),
      tickerText: z.string().trim().max(140).optional(),
    })
    .optional(),
});

const TickerUpdateSchema = z.object({
  tickerEnabled: z.boolean().optional(),
  tickerText: z.string().trim().max(140).optional(),
  enabled: z.boolean().optional(),
  text: z.string().trim().max(140).optional(),
});

const ClientAccessSaveSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, 'El usuario debe tener al menos 3 caracteres.')
    .max(64, 'El usuario no puede superar 64 caracteres.')
    .regex(/^[a-zA-Z0-9._@-]+$/, 'El usuario solo admite letras, números y . _ @ -'),
  password: z.string().max(128).optional().default(''),
  expiresAt: z.string().trim().nullable().optional(),
  purgeOnExpire: z.boolean().optional().default(false),
});

const ClientAccessToggleSchema = z.object({
  enabled: z.boolean().optional(),
});

const RevokeSessionsSchema = z.object({
  scope: z.enum(['all', 'client', 'owner']).optional().default('all'),
});

const ValidateUrlSchema = z.object({
  url: z.string().trim().min(8).max(1000),
});

const AddContentUrlSchema = z.object({
  url: z.string().trim().min(8).max(1000),
  title: z.string().trim().max(160).optional().default(''),
  coverUrl: z.string().trim().max(1000).optional().default(''),
  enabled: z.boolean().optional().default(true),
  isCommercial: z.boolean().optional(),
  isBumper: z.boolean().optional(),
});

const PatchContentSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  coverUrl: z.string().trim().max(1000).optional(),
  enabled: z.boolean().optional(),
  isCommercial: z.boolean().optional(),
  isBumper: z.boolean().optional(),
});

const ReorderSchema = z.object({
  orderedIds: z.array(z.string().min(1).max(128)).min(1).max(500),
});

const ScheduleBlockInputSchema = z.object({
  title: z.string().trim().min(1).max(120),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startTime: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/),
  targetType: z.enum(['item', 'playlist']),
  mediaId: z.string().trim().max(128).nullable().optional().default(null),
  durationMin: z.number().int().min(1).max(1440).nullable().optional().default(null),
  enabled: z.boolean().optional().default(true),
});

const ScheduleBlockPatchSchema = ScheduleBlockInputSchema.partial();

const AiKeySchema = z.object({
  apiKey: z.string().trim().max(300),
});

const AiPlanInputSchema = z.object({
  instruction: z.string().trim().min(4).max(600),
});

const AiApplyScheduleSchema = z.object({
  replaceExisting: z.boolean().optional().default(false),
  blocks: z.array(ScheduleBlockInputSchema).min(1).max(30),
});

const BootstrapAdminSchema = z.object({
  adminKey: z.string().trim().min(8).max(128),
});

function resolvePublicBaseUrl(req: Request, tunnelUrl?: string | null): string {
  const explicit = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (explicit && /^https?:\/\//i.test(explicit) && !explicit.includes('MY_APP_URL')) {
    return explicit;
  }
  if (tunnelUrl && /^https?:\/\//i.test(tunnelUrl)) {
    return tunnelUrl.replace(/\/+$/, '');
  }
  const forwardedHost = (req.headers['x-forwarded-host'] as string | undefined)
    ?.split(',')[0]
    ?.trim();
  const host = forwardedHost || req.get('host');
  if (host) {
    const forwardedProto = (req.headers['x-forwarded-proto'] as string | undefined)
      ?.split(',')[0]
      ?.trim();
    const isLocal = host.startsWith('localhost') || host.startsWith('127.0.0.1');
    const proto = forwardedProto || (isLocal ? req.protocol || 'http' : 'https');
    return `${proto}://${host}`;
  }
  const fallbackAppUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (fallbackAppUrl && /^https?:\/\//i.test(fallbackAppUrl) && !fallbackAppUrl.includes('MY_APP_URL')) {
    return fallbackAppUrl;
  }
  return `http://127.0.0.1:${process.env.PORT || 3000}`;
}

function isPrivateDevPreviewUrl(urlStr: string): boolean {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    return host.startsWith('ais-dev-') && host.endsWith('.run.app');
  } catch {
    return false;
  }
}

function cleanOriginalFilenameTitle(originalname: string): string {
  const base = path.basename(String(originalname || ''), path.extname(String(originalname || '')));
  return base.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function computeDirectoryUsage(dirPath: string): { bytes: number; fileCount: number } {
  let bytes = 0;
  let fileCount = 0;
  try {
    if (!fs.existsSync(dirPath)) return { bytes: 0, fileCount: 0 };
    const stack = [dirPath];
    while (stack.length > 0) {
      const current = stack.pop()!;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const full = path.join(current, entry.name);
        try {
          if (entry.isSymbolicLink()) continue;
          if (entry.isDirectory()) {
            stack.push(full);
          } else if (entry.isFile()) {
            const st = fs.statSync(full);
            bytes += st.size;
            fileCount += 1;
          }
        } catch {
          // ignore transient files rotating in HLS/uploads
        }
      }
    }
  } catch {
    // ignore
  }
  return { bytes, fileCount };
}

function readLinuxMemAvailableBytes(): number | null {
  try {
    if (process.platform !== 'linux' || !fs.existsSync('/proc/meminfo')) return null;
    const raw = fs.readFileSync('/proc/meminfo', 'utf-8');
    const match = raw.match(/^MemAvailable:\s+(\d+)\s+kB$/m);
    if (!match) return null;
    const kb = Number(match[1]);
    return Number.isFinite(kb) && kb >= 0 ? kb * 1024 : null;
  } catch {
    return null;
  }
}

function clearDirectoryContents(dirPath: string): void {
  try {
    if (!fs.existsSync(dirPath)) return;
    for (const entry of fs.readdirSync(dirPath)) {
      const target = path.join(dirPath, entry);
      try {
        fs.rmSync(target, { recursive: true, force: true });
      } catch {
        // ignore individual unlink failures
      }
    }
  } catch {
    // ignore
  }
}

export function createEngineApp(options: CreateEngineAppOptions = {}) {
  const explicitDataDir = options.dataDir || process.env.DATA_DIR || process.env.ENGINE_DATA_DIR;
  const dataDir = path.resolve(explicitDataDir || path.join(process.cwd(), 'data', 'engine'));
  const uploadsDirOption = options.uploadsDir || process.env.UPLOAD_STORAGE_DIR || undefined;
  const hlsDir = path.resolve(
    options.hlsDir ||
      process.env.HLS_OUTPUT_DIR ||
      (explicitDataDir ? path.join(dataDir, 'hls') : path.join(process.cwd(), 'data', 'hls'))
  );
  const allowFileUploads =
    options.allowFileUploads ??
    (process.env.ALLOW_FILE_UPLOADS ? process.env.ALLOW_FILE_UPLOADS === 'true' : true);
  const maxUploadMb = options.maxUploadMb ?? Math.max(10, Number(process.env.MAX_UPLOAD_MB || 2048));
  const rawQuotaMb =
    options.clientMaxStorageMb ??
    (process.env.CLIENT_MAX_STORAGE_MB ? Number(process.env.CLIENT_MAX_STORAGE_MB) : 0);
  const clientMaxStorageMb =
    Number.isFinite(rawQuotaMb) && rawQuotaMb > 0 ? rawQuotaMb : 0;
  const clientMaxStorageBytes =
    clientMaxStorageMb > 0 ? Math.round(clientMaxStorageMb * 1024 * 1024) : 0;

  const rtmpHost = (options.rtmpHost || process.env.RTMP_HOST || '127.0.0.1').trim();
  const instanceId = sanitizeInstanceId(
    options.instanceId ||
      process.env.INSTANCE_ID ||
      String(options.httpPort || process.env.PORT || process.env.ENGINE_PORT || 3000)
  );
  const sessionCookieName = getSessionCookieName(instanceId);

  const store = new EngineStateStore(dataDir, { uploadsDir: uploadsDirOption });
  const engine = new FfmpegBroadcastEngine({
    store,
    hlsDir,
    rtmpPort: options.rtmpPort,
    rtmpApp: options.rtmpApp,
    hlsTimeSec: options.hlsTimeSec,
    watchdogIntervalMs: options.watchdogIntervalMs,
    watchdogStaleMs: options.watchdogStaleMs,
    allowLoopbackForTests: options.allowLoopbackForTests,
    videoWidth: options.videoWidth,
    videoHeight: options.videoHeight,
  });

  const publicTunnel = options.enablePublicTunnel
    ? new PublicIptvTunnel({
        engine,
        store,
        binDir: path.join(path.dirname(dataDir), 'bin'),
      })
    : null;
  if (publicTunnel) {
    void publicTunnel.start();
  }

  const app = express();
  app.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      contentSecurityPolicy: false,
    })
  );

  // Scoped CORS for separate panel origin if configured (never wildcard on admin routes)
  const panelOrigin = (process.env.PANEL_ORIGIN || '').trim();
  if (panelOrigin) {
    app.use('/api', (req: Request, res: Response, next: NextFunction) => {
      const origin = req.headers.origin;
      if (origin && origin === panelOrigin) {
        res.setHeader('Access-Control-Allow-Origin', panelOrigin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type, Authorization, X-Admin-Key, X-Engine-Secret, X-Requested-With'
        );
      }
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
      next();
    });
  }

  app.use(express.json({ limit: '512kb' }));

  if (!options.disableRateLimit) {
    const adminLimiter = rateLimit({
      windowMs: 60 * 1000,
      max: 240,
      standardHeaders: true,
      legacyHeaders: false,
      skip: (req) => req.path === '/admin/contents/upload/chunk',
      message: { error: 'Demasiadas solicitudes. Espera unos segundos.' },
    });
    const chunkLimiter = rateLimit({
      windowMs: 60 * 1000,
      max: 2000,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: 'Demasiados fragmentos enviados simultáneamente.' },
    });
    const mediaLimiter = rateLimit({
      windowMs: 60 * 1000,
      max: 1200,
      standardHeaders: true,
      legacyHeaders: false,
    });
    app.use('/api/admin/contents/upload/chunk', chunkLimiter);
    app.use('/api', adminLimiter);
    app.use(['/live', '/canal.m3u', '/epg.xml'], mediaLimiter);
  }

  const loginLimiter = options.disableRateLimit
    ? (_req: Request, _res: Response, next: NextFunction) => next()
    : rateLimit({
        windowMs: 15 * 60 * 1000,
        max: 15,
        standardHeaders: true,
        legacyHeaders: false,
        message: {
          error: 'Demasiados intentos de inicio de sesión. Espera 15 minutos antes de volver a intentar.',
        },
      });

  const getEnvAdminKey = (): string =>
    (
      options.adminApiKey ??
      process.env.OWNER_PASSWORD ??
      process.env.ADMIN_API_KEY ??
      process.env.ENGINE_API_SECRET ??
      ''
    ).trim();

  const getAuthMode = (): 'env' | 'claimed' | 'unclaimed' => {
    if (getEnvAdminKey()) return 'env';
    if (store.getState().claimedAdminHash) return 'claimed';
    return 'unclaimed';
  };

  const getEffectiveGeminiKey = (): string => {
    const fromOptionOrEnv = (options.geminiApiKey ?? process.env.GEMINI_API_KEY ?? '').trim();
    if (fromOptionOrEnv && fromOptionOrEnv !== 'MY_GEMINI_API_KEY') return fromOptionOrEnv;
    return (store.getState().runtimeGeminiKey || '').trim();
  };

  const isHttpsRequest = (req: Request): boolean => {
    if (req.secure) return true;
    const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    return forwardedProto === 'https';
  };

  const getSessionSecretMaterial = (): string => {
    const explicitSessionSecret = (options.sessionSecret ?? process.env.SESSION_SECRET ?? '').trim();
    const persistedSigningKey = (store.getState().sessionSigningKey || '').trim();
    const envKey = getEnvAdminKey();
    const claimedHash = store.getState().claimedAdminHash || '';
    const projectId = options.firebaseProjectId || process.env.FIREBASE_PROJECT_ID || '';
    return [explicitSessionSecret, persistedSigningKey, envKey, claimedHash, projectId]
      .filter(Boolean)
      .join('|');
  };

  const hasValidCsrfCheck = (req: Request): boolean => {
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      return true;
    }
    const requestedWith = String(req.headers['x-requested-with'] || '').trim();
    if (requestedWith === 'MiCanalTV-Panel') {
      return true;
    }
    const expectedHost = (
      String(req.headers['x-forwarded-host'] || '').split(',')[0].trim() ||
      String(req.get('host') || '').trim()
    ).toLowerCase();
    const origin = String(req.headers.origin || '').trim();
    if (origin && expectedHost) {
      try {
        if (new URL(origin).host.toLowerCase() === expectedHost) {
          return true;
        }
      } catch {
        // invalid origin
      }
      return false;
    }
    const referer = String(req.headers.referer || '').trim();
    if (referer && expectedHost) {
      try {
        if (new URL(referer).host.toLowerCase() === expectedHost) {
          return true;
        }
      } catch {
        // invalid referer
      }
      return false;
    }
    return false;
  };

  const verifyDirectOwnerCredentials = async (
    req: Request,
    bodyAdminKey?: string
  ): Promise<'key' | 'firebase' | null> => {
    const envKey = getEnvAdminKey();
    const claimedHash = store.getState().claimedAdminHash;

    const headerKey = String(req.headers['x-admin-key'] || req.headers['x-engine-secret'] || '').trim();
    const authHeader = String(req.headers.authorization || '').trim();
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

    // 1. Check secret key / passcode
    const candidateSecret =
      String(bodyAdminKey || '').trim() ||
      headerKey ||
      (bearer && !bearer.includes('.') ? bearer : '');
    if (candidateSecret) {
      if (envKey && timingSafeSecretEquals(candidateSecret, envKey)) {
        return 'key';
      }
      if (!envKey && claimedHash && verifyAdminPassword(candidateSecret, claimedHash)) {
        return 'key';
      }
    }

    // 2. Optional Firebase RS256 ID Token check
    if (bearer && bearer.split('.').length === 3) {
      const verified = await verifyFirebaseIdToken(bearer, {
        projectId: options.firebaseProjectId,
        certProvider: options.certProvider,
      });
      if (verified) {
        if (!envKey || verified.email === 'he0bustamante@gmail.com') {
          return 'firebase';
        }
      }
    }

    return null;
  };

  let expirationCheckInFlight: Promise<void> | null = null;

  const purgeClientAndAllData = async (reason: string): Promise<void> => {
    await engine.stopAll();
    for (const [id, session] of chunkSessions.entries()) {
      chunkSessions.delete(id);
      try {
        if (fs.existsSync(session.partPath)) fs.unlinkSync(session.partPath);
      } catch {
        // ignore
      }
    }
    clearDirectoryContents(store.uploadsDir);
    clearDirectoryContents(store.cacheDir);
    store.resetChannelForClientPurge();
    engine.writeTickerTextFileAtomic('');
    store.addEvent(
      'warn',
      'security',
      `Purga total ejecutada (${reason}): emisión detenida, videos eliminados del disco, biblioteca/parrilla/cintillo limpiados, clave RTMP rotada y acceso de cliente borrado.`
    );
  };

  const checkAndEnforceClientExpiration = async (): Promise<void> => {
    if (expirationCheckInFlight) return expirationCheckInFlight;
    const run = (async () => {
      const ca = store.getState().clientAccess;
      if (!ca || !ca.enabled || !ca.expiresAt) return;
      const expMs = Date.parse(ca.expiresAt);
      if (!Number.isFinite(expMs) || Date.now() < expMs) return;

      if (ca.purgeOnExpire) {
        await purgeClientAndAllData('vencimiento automático con borrado');
      } else {
        store.setClientAccess({
          ...ca,
          enabled: false,
          updatedAt: new Date().toISOString(),
        });
        store.bumpClientSessionVersion();
        await engine.stopAll();
        store.addEvent(
          'warn',
          'security',
          'Acceso de cliente suspendido automáticamente por fecha de vencimiento. La emisión se detuvo conservando sus videos y parrilla intactos.'
        );
      }
    })();
    expirationCheckInFlight = run;
    try {
      await run;
    } finally {
      expirationCheckInFlight = null;
    }
  };

  const expirationTimer = setInterval(() => {
    checkAndEnforceClientExpiration().catch(() => {});
  }, 30000);
  expirationTimer.unref?.();

  const originalDestroy = engine.destroy.bind(engine);
  engine.destroy = () => {
    clearInterval(expirationTimer);
    originalDestroy();
  };

  const resolveRequestSession = async (
    req: Request
  ): Promise<{ role: UserRole; username: string; viaCookie: boolean } | null> => {
    await checkAndEnforceClientExpiration();

    const directKind = await verifyDirectOwnerCredentials(req);
    if (directKind) {
      return { role: 'owner', username: 'propietario', viaCookie: false };
    }

    const cookies = parseCookieHeader(req.headers.cookie);
    const sessionToken = cookies[sessionCookieName] || cookies[ADMIN_SESSION_COOKIE_NAME];
    if (!sessionToken) return null;

    const payload = decodeAndVerifySessionToken(sessionToken, getSessionSecretMaterial());
    if (!payload) return null;

    const state = store.getState();
    if (payload.role === 'owner') {
      if (payload.sv !== state.ownerSessionVersion) return null;
      return { role: 'owner', username: payload.username || 'propietario', viaCookie: true };
    }

    // Client session validation
    if (payload.role === 'client') {
      const ca = state.clientAccess;
      if (!ca || !ca.enabled) return null;
      if (payload.sv !== state.clientSessionVersion) return null;
      return { role: 'client', username: ca.username, viaCookie: true };
    }

    return null;
  };

  // Strict Auth Middleware (owner OR enabled non-expired client via signed HttpOnly cookie / owner secret / Firebase JWT)
  const requireAdmin = async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    const resolved = await resolveRequestSession(req);
    if (!resolved) {
      res.status(401).json({
        error:
          getAuthMode() === 'unclaimed'
            ? 'Acceso privado pendiente de configuración inicial. Define tu clave de propietario.'
            : 'Acceso denegado. Inicia sesión nuevamente para continuar.',
        authMode: getAuthMode(),
      });
      return;
    }

    if (resolved.viaCookie && !hasValidCsrfCheck(req)) {
      res.status(403).json({
        error: 'Solicitud bloqueada por validación de origen de sesión.',
      });
      return;
    }

    req.authRole = resolved.role;
    req.authUsername = resolved.username;
    next();
  };

  const requireOwner = (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): void => {
    if (req.authRole !== 'owner') {
      res.status(403).json({
        error: 'Acceso restringido. Esta acción solo está permitida para el Propietario.',
      });
      return;
    }
    next();
  };

  const checkStorageQuota = (
    additionalBytes = 0
  ): { exceeded: boolean; usedBytes: number; maxBytes: number } => {
    if (clientMaxStorageBytes <= 0) {
      return { exceeded: false, usedBytes: 0, maxBytes: 0 };
    }
    const usage = computeDirectoryUsage(store.uploadsDir);
    return {
      exceeded: usage.bytes + additionalBytes > clientMaxStorageBytes,
      usedBytes: usage.bytes,
      maxBytes: clientMaxStorageBytes,
    };
  };

  const ALLOWED_VIDEO_EXTS = new Set([
    '.mp4',
    '.mkv',
    '.mov',
    '.webm',
    '.ts',
    '.m4v',
    '.flv',
    '.3gp',
    '.avi',
    '.mpeg',
    '.mpg',
    '.ogv',
  ]);

  const sanitizeVideoExt = (filename: string): string => {
    const ext = path.extname(filename || '').toLowerCase().replace(/[^.a-z0-9]/g, '') || '.mp4';
    return ALLOWED_VIDEO_EXTS.has(ext) ? ext : '.mp4';
  };

  // Multer disk storage for direct single-shot uploads (small files / API tests)
  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => {
        fs.mkdirSync(store.uploadsDir, { recursive: true });
        cb(null, store.uploadsDir);
      },
      filename: (_req, file, cb) => {
        cb(null, `${generateRecordId('vid')}${sanitizeVideoExt(file.originalname || '')}`);
      },
    }),
    limits: {
      fileSize: maxUploadMb * 1024 * 1024,
      files: 1,
    },
  });

  // Chunked upload session registry (bypasses Cloud Run 32MB & Cloudflare 100MB single-request caps)
  interface ChunkUploadSession {
    uploadId: string;
    partPath: string;
    originalName: string;
    safeExt: string;
    totalSize: number;
    receivedBytes: number;
    nextChunkIndex: number;
    title: string;
    coverUrl: string;
    isBumper: boolean;
    restoreMediaId?: string;
    createdAt: number;
    updatedAt: number;
  }

  const chunkSessions = new Map<string, ChunkUploadSession>();
  const tmpUploadsDir = path.join(store.uploadsDir, '.tmp_uploads');
  const maxUploadBytes = maxUploadMb * 1024 * 1024;
  const CHUNK_SIZE_BYTES = 4 * 1024 * 1024;

  const cleanupStaleChunkSessions = () => {
    const now = Date.now();
    for (const [id, session] of chunkSessions.entries()) {
      if (now - session.updatedAt > 60 * 60 * 1000) {
        chunkSessions.delete(id);
        try {
          if (fs.existsSync(session.partPath)) fs.unlinkSync(session.partPath);
        } catch {
          // ignore
        }
      }
    }
  };

  // ============================================================
  // PUBLIC HEALTH & AUTH BOOTSTRAP ROUTES
  // ============================================================
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'MI CANAL TV Engine', instanceId });
  });

  app.get('/api/auth/mode', async (_req, res) => {
    await checkAndEnforceClientExpiration();
    const ca = store.getState().clientAccess;
    res.json({
      authMode: getAuthMode(),
      allowFileUploads,
      clientEnabled: Boolean(ca && ca.enabled),
      hasClientConfigured: Boolean(ca),
      instanceId,
    });
  });

  const handleLogin = async (req: Request, res: Response) => {
    await checkAndEnforceClientExpiration();
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const requestedRole = typeof body.role === 'string' ? body.role.trim().toLowerCase() : '';
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const adminKey =
      typeof body.adminKey === 'string'
        ? body.adminKey
        : typeof body.secret === 'string'
          ? body.secret
          : requestedRole === 'owner' && password
            ? password
            : !username && password
              ? password
              : undefined;

    // Client role login flow
    if (requestedRole === 'client' || (username && requestedRole !== 'owner')) {
      const ca = store.getState().clientAccess;
      if (!ca) {
        res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
        return;
      }
      const userMatches = timingSafeSecretEquals(username.toLowerCase(), ca.username.toLowerCase());
      const passMatches = verifyPasswordWithSalt(password, ca.passwordHash, ca.passwordSalt);
      if (!userMatches || !passMatches) {
        res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
        return;
      }
      if (!ca.enabled) {
        res.status(403).json({
          error: 'Tu acceso de cliente está suspendido o vencido. Contacta al propietario.',
        });
        return;
      }
      const token = createAdminSessionToken(getSessionSecretMaterial(), {
        role: 'client',
        sessionVersion: store.getState().clientSessionVersion,
        username: ca.username,
        authKind: 'client',
      });
      res.setHeader(
        'Set-Cookie',
        buildSessionCookieHeader(token, isHttpsRequest(req), sessionCookieName)
      );
      res.json({
        ok: true,
        role: 'client',
        username: ca.username,
        authKind: 'client',
      });
      return;
    }

    // Owner role login flow (master key / env key / claimed password / Firebase token)
    const verifiedKind = await verifyDirectOwnerCredentials(req, adminKey);
    if (!verifiedKind) {
      res.status(401).json({
        error:
          getAuthMode() === 'unclaimed'
            ? 'Acceso privado pendiente de configuración inicial. Define tu clave de propietario.'
            : 'Acceso denegado. Clave privada o sesión de propietario inválida.',
        authMode: getAuthMode(),
      });
      return;
    }

    const sessionToken = createAdminSessionToken(getSessionSecretMaterial(), {
      role: 'owner',
      sessionVersion: store.getState().ownerSessionVersion,
      username: 'propietario',
      authKind: verifiedKind,
    });
    res.setHeader(
      'Set-Cookie',
      buildSessionCookieHeader(sessionToken, isHttpsRequest(req), sessionCookieName)
    );
    res.json({
      ok: true,
      role: 'owner',
      username: 'propietario',
      authKind: verifiedKind,
    });
  };

  app.post('/api/auth/login', loginLimiter, handleLogin);

  app.get('/api/auth/me', async (req, res) => {
    const resolved = await resolveRequestSession(req);
    const ca = store.getState().clientAccess;
    if (!resolved) {
      res.status(401).json({
        authenticated: false,
        authMode: getAuthMode(),
        clientEnabled: Boolean(ca && ca.enabled),
      });
      return;
    }
    res.json({
      authenticated: true,
      role: resolved.role,
      username: resolved.username,
      authMode: getAuthMode(),
      clientEnabled: Boolean(ca && ca.enabled),
      ...(resolved.role === 'owner' ? { instanceId, cookieName: sessionCookieName } : {}),
    });
  });

  const handleLogout = (req: Request, res: Response) => {
    const https = isHttpsRequest(req);
    const cookiesToClear = [buildClearSessionCookieHeader(https, sessionCookieName)];
    if (sessionCookieName !== ADMIN_SESSION_COOKIE_NAME) {
      cookiesToClear.push(buildClearSessionCookieHeader(https, ADMIN_SESSION_COOKIE_NAME));
    }
    res.setHeader('Set-Cookie', cookiesToClear);
    res.json({ ok: true });
  };

  app.post('/api/auth/logout', handleLogout);

  app.post('/api/admin/bootstrap', (req, res) => {
    if (getAuthMode() !== 'unclaimed') {
      res.status(409).json({
        error: 'El acceso privado ya está configurado en el servidor.',
      });
      return;
    }
    const parsed = BootstrapAdminSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'La clave privada debe tener al menos 8 caracteres.',
      });
      return;
    }
    const hashed = hashAdminPassword(parsed.data.adminKey);
    store.setClaimedAdminHash(hashed);
    store.addEvent('info', 'security', 'Clave privada inicial del propietario registrada con éxito.');
    const sessionToken = createAdminSessionToken(getSessionSecretMaterial(), {
      role: 'owner',
      sessionVersion: store.getState().ownerSessionVersion,
      username: 'propietario',
      authKind: 'key',
    });
    res.setHeader(
      'Set-Cookie',
      buildSessionCookieHeader(sessionToken, isHttpsRequest(req), sessionCookieName)
    );
    res.status(201).json({ ok: true, authMode: 'claimed', role: 'owner' });
  });

  // Backward-compatible session endpoints
  app.post('/api/admin/session/login', loginLimiter, handleLogin);
  app.post('/api/admin/session/logout', handleLogout);

  // ============================================================
  // PUBLIC REAL BROADCAST OUTPUT ROUTES (HLS, M3U, XMLTV EPG)
  // ============================================================
  const serveManifest = (req: Request, res: Response) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

    if (!engine.isSignalReady()) {
      if (req.method === 'HEAD') {
        res.status(503).end();
        return;
      }
      res.status(503).json({
        error: 'El canal no está transmitiendo una señal HLS activa en este momento.',
      });
      return;
    }

    const manifestPath = engine.getManifestPath();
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
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (!engine.getRuntimeSnapshot().engineRunning) {
      res.status(503).json({ error: 'Motor detenido.' });
      return;
    }
    const segName = String(req.params.segment || '');
    const resolved = engine.resolveSegmentPath(segName);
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
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-store');

    if (!engine.isSignalReady()) {
      if (req.method === 'HEAD') {
        res.status(503).end();
        return;
      }
      res.status(503).json({
        error: 'La lista M3U no está disponible mientras no exista una señal HLS activa.',
      });
      return;
    }

    const baseUrl = resolvePublicBaseUrl(req, publicTunnel?.getPublicUrl());
    const m3u = buildChannelM3u(store.getState().channel, baseUrl);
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
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');

    const state = store.getState();
    const snap = engine.getRuntimeSnapshot();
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

  // ============================================================
  // PROTECTED ADMIN ROUTES (/api/admin/*)
  // ============================================================
  app.get('/api/admin/status', requireAdmin, (req: AuthenticatedRequest, res) => {
    const state = store.getState();
    const snap = engine.getRuntimeSnapshot();
    const clock = getChannelLocalClock(state.channel.timezone);
    const tunnelUrl = publicTunnel?.getPublicUrl() || null;
    const baseUrl = resolvePublicBaseUrl(req, tunnelUrl);
    const isOwner = req.authRole === 'owner';
    const visibleEvents = isOwner
      ? state.events.slice(0, 30)
      : state.events.filter((e) => e.category !== 'security' && e.category !== 'ai').slice(0, 30);

    const response: EngineStatusResponse = {
      status: snap.status,
      phase: snap.phase,
      modality: snap.modality,
      engineRunning: snap.engineRunning,
      signalReady: snap.signalReady,
      rtmpConnected: snap.rtmpConnected,
      serverTimeIso: new Date().toISOString(),
      channelLocalTime: clock.time,
      channelLocalDate: clock.date,
      channel: state.channel,
      currentMedia: snap.currentMedia,
      currentMediaStartedAtIso: snap.currentMediaStartedAtIso,
      nextMedia: snap.nextMedia,
      activeScheduleBlock: snap.activeScheduleBlock,
      playlistIndex: snap.playlistIndex,
      enabledCount: store.getEnabledContents().length,
      hlsEnabledCount: store.getBroadcastableEnabledContents().length,
      // Strict rule: expose M3U8/M3U ONLY when signalReady === true
      m3u8Url: snap.signalReady ? `${baseUrl}/live/index.m3u8` : null,
      m3uUrl: snap.signalReady ? `${baseUrl}/canal.m3u` : null,
      epgUrl: `${baseUrl}/epg.xml`,
      lastError: snap.lastError,
      telemetry: snap.telemetry,
      watchdogRecoveries: snap.watchdogRecoveries,
      allowFileUploads,
      aiConfigured: isOwner ? Boolean(getEffectiveGeminiKey()) : false,
      authMode: getAuthMode(),
      publicBaseUrl: baseUrl,
      isPrivateDevPreview: isPrivateDevPreviewUrl(baseUrl),
      publicTunnelStatus: publicTunnel ? publicTunnel.getStatus() : 'off',
      publicTunnelUrl: tunnelUrl,
      role: req.authRole || 'owner',
      username: req.authUsername,
      recentEvents: visibleEvents,
      ...(isOwner
        ? {
            geminiConfigured: Boolean(getEffectiveGeminiKey()),
            instanceId,
            cookieName: sessionCookieName,
          }
        : {}),
    };

    res.json(response);
  });

  // Channel Profile & FFmpeg Graphics
  app.get('/api/admin/channel', requireAdmin, (_req, res) => {
    res.json(store.getState().channel);
  });

  app.get('/api/admin/system-stats', requireAdmin, requireOwner, (_req, res) => {
    let totalBytes = 0;
    let availableBytes = 0;
    let usedBytes = 0;
    let usedPercent = 0;

    try {
      const statfs = fs.statfsSync(store.uploadsDir);
      const bsize = Number(statfs.bsize || 4096);
      const blocks = Number(statfs.blocks || 0);
      const bavail = Number(statfs.bavail || 0);
      const bfree = Number(statfs.bfree || bavail);
      totalBytes = Math.max(0, blocks * bsize);
      availableBytes = Math.max(0, bavail * bsize);
      usedBytes = Math.max(0, (blocks - bfree) * bsize);
      usedPercent =
        totalBytes > 0 ? Math.min(100, Math.round((usedBytes / totalBytes) * 1000) / 10) : 0;
    } catch {
      // Fallback if statfsSync unavailable
    }

    const uploadsUsage = computeDirectoryUsage(store.uploadsDir);
    const cacheUsage = computeDirectoryUsage(store.cacheDir);
    const hlsUsage = computeDirectoryUsage(hlsDir);

    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const linuxAvailMem = readLinuxMemAvailableBytes();
    const effectiveAvailMem = linuxAvailMem !== null ? linuxAvailMem : freeMem;
    const usedMem = Math.max(0, totalMem - effectiveAvailMem);
    const memUsedPercent =
      totalMem > 0 ? Math.min(100, Math.round((usedMem / totalMem) * 1000) / 10) : 0;
    const processRssBytes = process.memoryUsage().rss;
    const quotaUsedPercent =
      clientMaxStorageBytes > 0
        ? Math.min(100, Math.round((uploadsUsage.bytes / clientMaxStorageBytes) * 1000) / 10)
        : null;

    const payload: SystemStatsResponse = {
      timestampIso: new Date().toISOString(),
      disk: {
        totalBytes,
        usedBytes,
        availableBytes,
        usedPercent,
        uploadsBytes: uploadsUsage.bytes,
        uploadsCount: uploadsUsage.fileCount,
        uploadsDir: store.uploadsDir,
        cacheBytes: cacheUsage.bytes,
        hlsBytes: hlsUsage.bytes,
        alertHighUsage: usedPercent >= 85,
        diskWarning: usedPercent >= 85,
        quotaMaxBytes: clientMaxStorageBytes > 0 ? clientMaxStorageBytes : null,
        quotaUsedPercent,
      },
      memory: {
        totalBytes: totalMem,
        usedBytes: usedMem,
        freeBytes: freeMem,
        availableBytes: effectiveAvailMem,
        usedPercent: memUsedPercent,
        processRssBytes,
      },
      cpu: {
        loadAvg: (() => {
          const [l1 = 0, l5 = 0, l15 = 0] = os.loadavg().map((v) => Math.round(v * 100) / 100);
          return [l1, l5, l15] as [number, number, number];
        })(),
        cores: os.cpus().length || 1,
      },
      ffmpeg: engine.getProcessStats(),
    };

    res.json(payload);
  });

  app.put('/api/admin/channel', requireAdmin, async (req: AuthenticatedRequest, res) => {
    if (req.authRole === 'client' && req.body && typeof req.body === 'object') {
      const rawBody = req.body as Record<string, unknown>;
      for (const forbidden of CLIENT_FORBIDDEN_CHANNEL_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(rawBody, forbidden) && rawBody[forbidden] !== undefined) {
          res.status(403).json({
            error: `Acceso denegado. El cliente no puede modificar el parámetro técnico "${forbidden}".`,
          });
          return;
        }
      }
    }

    const parsed = ChannelUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Datos de canal inválidos.',
        details: parsed.error.issues[0]?.message,
      });
      return;
    }

    const data = parsed.data;
    if (data.logoUrl && data.logoUrl.length > 0) {
      try {
        await validateExternalMediaUrl(data.logoUrl, {
          dnsResolver: options.dnsResolver,
          allowLoopbackForTests: options.allowLoopbackForTests,
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'URL de logotipo inválida.',
        });
        return;
      }
    }

    const current = store.getState().channel;
    const updated = store.updateChannel({
      ...data,
      timezone: data.timezone ? normalizeTimeZone(data.timezone) : current.timezone,
      overlay: data.overlay ? { ...current.overlay, ...data.overlay } : current.overlay,
    });

    const tickerTextChangedOnly =
      current.audioNormalization === updated.audioNormalization &&
      current.commercialEveryN === updated.commercialEveryN &&
      current.logoUrl === updated.logoUrl &&
      current.overlay.enabled === updated.overlay.enabled &&
      current.overlay.showLogo === updated.overlay.showLogo &&
      current.overlay.logoPosition === updated.overlay.logoPosition &&
      current.overlay.showLiveBadge === updated.overlay.showLiveBadge &&
      current.overlay.tickerEnabled === updated.overlay.tickerEnabled &&
      current.overlay.tickerText !== updated.overlay.tickerText &&
      updated.overlay.tickerEnabled &&
      Boolean(current.overlay.tickerText.trim()) &&
      Boolean(updated.overlay.tickerText.trim());

    if (tickerTextChangedOnly) {
      engine.updateLiveTickerText(updated.overlay.tickerText);
    } else {
      const pipelineChanged =
        current.audioNormalization !== updated.audioNormalization ||
        current.commercialEveryN !== updated.commercialEveryN ||
        current.logoUrl !== updated.logoUrl ||
        current.overlay.enabled !== updated.overlay.enabled ||
        current.overlay.showLogo !== updated.overlay.showLogo ||
        current.overlay.logoPosition !== updated.overlay.logoPosition ||
        current.overlay.showLiveBadge !== updated.overlay.showLiveBadge ||
        current.overlay.tickerEnabled !== updated.overlay.tickerEnabled ||
        current.overlay.tickerText !== updated.overlay.tickerText;

      if (pipelineChanged) {
        engine.updateLiveTickerText(updated.overlay.tickerText);
        engine.applyChannelConfigChange();
      }
    }

    store.addEvent('info', 'engine', `Configuración del canal "${updated.name}" actualizada.`);
    res.json(updated);
  });

  // Live Hot-Reloadable Ticker Endpoint (Owner & Client)
  app.put('/api/admin/ticker', requireAdmin, (req, res) => {
    const parsed = TickerUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Datos del cintillo inválidos (máximo 140 caracteres).',
      });
      return;
    }

    const current = store.getState().channel;
    const prevEnabled = current.overlay.tickerEnabled;
    const prevText = current.overlay.tickerText;

    const nextEnabled =
      parsed.data.tickerEnabled ?? parsed.data.enabled ?? current.overlay.tickerEnabled;
    const nextText =
      parsed.data.tickerText ?? parsed.data.text ?? current.overlay.tickerText;

    const updated = store.updateChannel({
      overlay: {
        ...current.overlay,
        tickerEnabled: nextEnabled,
        tickerText: nextText,
      },
    });

    engine.updateLiveTickerText(updated.overlay.tickerText);

    const needsPipelineReload =
      prevEnabled !== updated.overlay.tickerEnabled ||
      (updated.overlay.tickerEnabled &&
        Boolean(prevText.trim()) !== Boolean(updated.overlay.tickerText.trim()));

    if (needsPipelineReload) {
      engine.applyChannelConfigChange();
    }

    store.addEvent(
      'info',
      'engine',
      updated.overlay.tickerEnabled
        ? `Cintillo en vivo actualizado: "${updated.overlay.tickerText || '(vacío)'}".`
        : 'Cintillo en vivo desactivado.'
    );

    res.json({
      ok: true,
      tickerEnabled: updated.overlay.tickerEnabled,
      tickerText: updated.overlay.tickerText,
      hotReloaded: !needsPipelineReload,
      overlay: updated.overlay,
    });
  });

  // ============================================================
  // OWNER-ONLY CLIENT ACCESS, SESSION REVOCATION & BACKUP ROUTES
  // ============================================================
  app.get('/api/admin/client-access', requireAdmin, requireOwner, async (_req, res) => {
    await checkAndEnforceClientExpiration();
    const state = store.getState();
    res.json({
      clientAccess: store.getClientAccessPublic(),
      clientSessionVersion: state.clientSessionVersion,
      ownerSessionVersion: state.ownerSessionVersion,
    });
  });

  app.put('/api/admin/client-access', requireAdmin, requireOwner, async (req, res) => {
    await checkAndEnforceClientExpiration();
    const parsed = ClientAccessSaveSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Credenciales de cliente inválidas.',
      });
      return;
    }

    const existing = store.getState().clientAccess;
    const rawPassword = parsed.data.password || '';
    if (!existing && rawPassword.length < 6) {
      res.status(400).json({
        error: 'Define una contraseña de al menos 6 caracteres para crear el acceso de cliente.',
      });
      return;
    }
    if (existing && rawPassword.length > 0 && rawPassword.length < 6) {
      res.status(400).json({
        error: 'La nueva contraseña del cliente debe tener al menos 6 caracteres.',
      });
      return;
    }

    let normalizedExpiresAt: string | null = null;
    if (parsed.data.expiresAt && parsed.data.expiresAt.trim()) {
      const ms = Date.parse(parsed.data.expiresAt.trim());
      if (!Number.isFinite(ms)) {
        res.status(400).json({ error: 'Fecha de vencimiento inválida.' });
        return;
      }
      normalizedExpiresAt = new Date(ms).toISOString();
    }

    let passwordHash = existing?.passwordHash || '';
    let passwordSalt = existing?.passwordSalt || '';
    if (rawPassword.length >= 6) {
      const hashed = hashPasswordWithSalt(rawPassword);
      passwordHash = hashed.hash;
      passwordSalt = hashed.salt;
    }

    const nowIso = new Date().toISOString();
    // Spec: first-time creation auto-enables client; updating existing client preserves its enabled state
    const nextEnabled = existing ? existing.enabled : true;
    store.setClientAccess({
      username: parsed.data.username,
      passwordHash,
      passwordSalt,
      enabled: nextEnabled,
      expiresAt: normalizedExpiresAt,
      purgeOnExpire: Boolean(parsed.data.purgeOnExpire),
      updatedAt: nowIso,
    });

    if (rawPassword.length >= 6 && existing) {
      store.bumpClientSessionVersion();
    }

    store.addEvent(
      'info',
      'security',
      existing
        ? `Credenciales del cliente "${parsed.data.username}" actualizadas.`
        : `Acceso de cliente "${parsed.data.username}" creado y habilitado automáticamente.`
    );

    res.json({
      ok: true,
      clientAccess: store.getClientAccessPublic(),
    });
  });

  app.post('/api/admin/client-access/toggle', requireAdmin, requireOwner, async (req, res) => {
    await checkAndEnforceClientExpiration();
    const existing = store.getState().clientAccess;
    if (!existing) {
      res.status(400).json({ error: 'Primero crea las credenciales del cliente.' });
      return;
    }

    const parsed = ClientAccessToggleSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Parámetro inválido.' });
      return;
    }

    const nextEnabled = parsed.data.enabled ?? !existing.enabled;
    store.setClientAccess({
      ...existing,
      enabled: nextEnabled,
      updatedAt: new Date().toISOString(),
    });

    let broadcastStopped = false;
    if (!nextEnabled) {
      store.bumpClientSessionVersion();
      await engine.stopAll();
      broadcastStopped = true;
      store.addEvent(
        'warn',
        'security',
        `Acceso del cliente "${existing.username}" suspendido. Sesiones cerradas y emisión detenida conservando videos y parrilla.`
      );
    } else {
      store.addEvent(
        'info',
        'security',
        `Acceso del cliente "${existing.username}" reactivado.`
      );
    }

    res.json({
      ok: true,
      clientAccess: store.getClientAccessPublic(),
      broadcastStopped,
    });
  });

  app.post('/api/admin/client-access/purge', requireAdmin, requireOwner, async (_req, res) => {
    await purgeClientAndAllData('borrado manual por el propietario');
    res.json({
      ok: true,
      purged: true,
      clientAccess: null,
    });
  });

  app.post('/api/admin/sessions/revoke-all', requireAdmin, requireOwner, (req, res) => {
    const parsed = RevokeSessionsSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Alcance de revocación inválido.' });
      return;
    }
    const scope = parsed.data.scope;
    if (scope === 'client' || scope === 'all') {
      store.bumpClientSessionVersion();
    }
    if (scope === 'owner' || scope === 'all') {
      store.bumpOwnerSessionVersion();
    }
    const state = store.getState();
    store.addEvent(
      'warn',
      'security',
      scope === 'client'
        ? 'Todas las sesiones del cliente fueron revocadas sin detener la transmisión.'
        : 'Todas las sesiones activas (propietario y cliente) fueron revocadas sin detener la transmisión.'
    );
    res.json({
      ok: true,
      scope,
      ownerSessionVersion: state.ownerSessionVersion,
      clientSessionVersion: state.clientSessionVersion,
    });
  });

  app.get('/api/admin/backup', requireAdmin, requireOwner, (_req, res) => {
    const state = store.getState();
    // Sanitized export: zero secrets (no rtmpStreamKey, runtimeGeminiKey, claimedAdminHash, passwordHash/Salt, sessionSigningKey)
    const backup = {
      exportedAt: new Date().toISOString(),
      schemaVersion: 2,
      instanceId,
      channel: state.channel,
      contents: state.contents.map(({ filePath: _fp, ...rest }) => rest),
      schedule: state.schedule,
    };
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="mi-canal-tv-respaldo.json"');
    res.json(backup);
  });

  const annotateMediaItem = (item: MediaItem): MediaItem => ({
    ...item,
    fileMissing:
      item.sourceType === 'upload'
        ? !item.filePath || !fs.existsSync(item.filePath)
        : false,
  });

  // Restore saved library/channel/schedule metadata cleanly after ephemeral container restarts
  const RestoreContentItemSchema = z.object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
    title: z.string().trim().min(1).max(160),
    sourceType: z.enum(['url', 'upload', 'youtube']),
    url: z.string().trim().min(1).max(1000),
    youtubeVideoId: z.string().trim().max(32).optional(),
    coverUrl: z.string().trim().max(1000).optional().default(''),
    enabled: z.boolean().optional().default(true),
    order: z.number().int().min(0).max(10000).optional().default(0),
    durationSec: z.number().min(0).max(864000).optional().default(0),
    videoCodec: z.string().trim().max(40).optional().default('h264'),
    audioCodec: z.string().trim().max(40).optional().default('aac'),
    hasAudio: z.boolean().optional(),
    width: z.number().min(0).max(16384).optional().default(1280),
    height: z.number().min(0).max(16384).optional().default(720),
    isLiveSource: z.boolean().optional(),
    isCommercial: z.boolean().optional().default(false),
    isBumper: z.boolean().optional(),
  });

  const RestoreScheduleItemSchema = z.object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
    title: z.string().trim().min(1).max(120),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    startTime: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/),
    targetType: z.enum(['item', 'playlist']),
    mediaId: z.string().trim().max(128).nullable().optional().default(null),
    durationMin: z.number().int().min(1).max(1440).nullable().optional().default(null),
    enabled: z.boolean().optional().default(true),
  });

  const RestoreStateSchema = z.object({
    channel: ChannelUpdateSchema.optional(),
    contents: z.array(RestoreContentItemSchema).max(500).optional().default([]),
    schedule: z.array(RestoreScheduleItemSchema).max(500).optional().default([]),
  });

  app.post('/api/admin/state/restore', requireAdmin, requireOwner, async (req, res) => {
    const parsed = RestoreStateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Datos de restauración inválidos.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const state = store.getState();

    // 1. Restore channel metadata if provided
    if (parsed.data.channel) {
      const ch = parsed.data.channel;
      let safeLogoUrl = ch.logoUrl;
      if (safeLogoUrl && safeLogoUrl.length > 0) {
        try {
          await validateExternalMediaUrl(safeLogoUrl, {
            dnsResolver: options.dnsResolver,
            allowLoopbackForTests: options.allowLoopbackForTests,
          });
        } catch {
          safeLogoUrl = '';
        }
      }
      store.updateChannel({
        ...ch,
        logoUrl: safeLogoUrl,
        timezone: ch.timezone ? normalizeTimeZone(ch.timezone) : state.channel.timezone,
        overlay: ch.overlay ? { ...state.channel.overlay, ...ch.overlay } : state.channel.overlay,
      });
    }

    // 2. Restore missing content items (preserving existing items already on disk!)
    const existingById = new Map(store.getState().contents.map((c) => [c.id, c]));
    const mergedContents: MediaItem[] = [];
    const seenIds = new Set<string>();
    let restoredContents = 0;

    const sortedIncoming = [...parsed.data.contents].sort((a, b) => a.order - b.order);
    for (const incoming of sortedIncoming) {
      if (seenIds.has(incoming.id)) continue;
      seenIds.add(incoming.id);

      const existing = existingById.get(incoming.id);
      if (existing) {
        mergedContents.push(existing);
        continue;
      }

      let safeCover = incoming.coverUrl || '';
      if (safeCover) {
        try {
          await validateExternalMediaUrl(safeCover, {
            dnsResolver: options.dnsResolver,
            allowLoopbackForTests: options.allowLoopbackForTests,
          });
        } catch {
          safeCover = '';
        }
      }

      if (incoming.sourceType === 'youtube') {
        const videoId = incoming.youtubeVideoId || extractYouTubeVideoId(incoming.url);
        if (!videoId) continue;
        mergedContents.push({
          id: incoming.id,
          title: incoming.title,
          sourceType: 'youtube',
          url: `https://www.youtube.com/watch?v=${videoId}`,
          youtubeVideoId: videoId,
          coverUrl: safeCover || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
          enabled: incoming.enabled,
          order: mergedContents.length,
          durationSec: incoming.durationSec || 0,
          videoCodec: 'youtube',
          audioCodec: 'youtube',
          hasAudio: true,
          width: incoming.width || 1280,
          height: incoming.height || 720,
          isLiveSource: false,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        restoredContents++;
      } else if (incoming.sourceType === 'url') {
        try {
          await validateExternalMediaUrl(incoming.url, {
            dnsResolver: options.dnsResolver,
            allowLoopbackForTests: options.allowLoopbackForTests,
          });
        } catch {
          continue;
        }
        const isLive =
          incoming.isLiveSource ??
          (incoming.url.toLowerCase().includes('.m3u8') || incoming.durationSec === 0);
        mergedContents.push({
          id: incoming.id,
          title: incoming.title,
          sourceType: 'url',
          url: incoming.url,
          coverUrl: safeCover,
          enabled: incoming.enabled,
          order: mergedContents.length,
          durationSec: incoming.durationSec || 0,
          videoCodec: incoming.videoCodec || 'h264',
          audioCodec: incoming.audioCodec || 'aac',
          hasAudio: incoming.hasAudio ?? (incoming.audioCodec !== 'ninguno'),
          width: incoming.width || 1280,
          height: incoming.height || 720,
          isLiveSource: isLive,
          isCommercial: Boolean(incoming.isCommercial),
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        restoredContents++;
      } else {
        // Upload placeholder — keeps exact ID, order, and schedule reference until binary re-hydrates
        mergedContents.push({
          id: incoming.id,
          title: incoming.title,
          sourceType: 'upload',
          url: incoming.url,
          coverUrl: safeCover,
          enabled: incoming.enabled,
          order: mergedContents.length,
          durationSec: incoming.durationSec || 0,
          videoCodec: incoming.videoCodec || 'h264',
          audioCodec: incoming.audioCodec || 'aac',
          hasAudio: incoming.hasAudio ?? (incoming.audioCodec !== 'ninguno'),
          width: incoming.width || 1280,
          height: incoming.height || 720,
          isLiveSource: false,
          isCommercial: Boolean(incoming.isCommercial),
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        restoredContents++;
      }
    }

    for (const existing of store.getState().contents) {
      if (!seenIds.has(existing.id)) {
        mergedContents.push(existing);
      }
    }

    if (restoredContents > 0) {
      store.setContents(mergedContents);
      engine.notifyPlaylistUpdated();
    }

    // 3. Restore schedule blocks if missing
    const existingSchedIds = new Set(store.getState().schedule.map((b) => b.id));
    const mergedSchedule = [...store.getState().schedule];
    let restoredSchedule = 0;
    for (const b of parsed.data.schedule) {
      if (existingSchedIds.has(b.id)) continue;
      existingSchedIds.add(b.id);
      mergedSchedule.push({
        id: b.id,
        title: b.title,
        date: b.date,
        startTime: b.startTime,
        targetType: b.targetType,
        mediaId: b.targetType === 'item' ? b.mediaId || null : null,
        durationMin: b.durationMin ?? null,
        enabled: b.enabled,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      restoredSchedule++;
    }
    if (restoredSchedule > 0) {
      store.setSchedule(mergedSchedule);
    }

    if (restoredContents > 0 || restoredSchedule > 0) {
      store.addEvent(
        'info',
        'content',
        `Biblioteca restaurada automáticamente desde respaldo (${restoredContents} contenido(s), ${restoredSchedule} bloque(s)).`
      );
    }

    res.json({
      ok: true,
      restoredContents,
      restoredSchedule,
      contents: store.getState().contents.map(annotateMediaItem),
    });
  });

  // Contents CRUD + Real ffprobe Validation
  app.get('/api/admin/contents', requireAdmin, (_req, res) => {
    res.json(store.getState().contents.map(annotateMediaItem));
  });

  app.post('/api/admin/contents/validate', requireAdmin, async (req, res) => {
    const parsed = ValidateUrlSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Introduce una URL válida (http:// o https://).' });
      return;
    }

    try {
      if (extractYouTubeVideoId(parsed.data.url)) {
        const yt = await validateYouTubeVideo(parsed.data.url, {
          fetchImpl: options.youtubeFetchImpl,
        });
        res.json({
          valid: true,
          durationSec: 0,
          videoCodec: 'youtube',
          audioCodec: 'youtube',
          hasAudio: true,
          width: 1280,
          height: 720,
          isLiveSource: false,
          suggestedTitle: yt.title,
          message: yt.message,
          thumbnailUrl: yt.thumbnailUrl,
          videoId: yt.videoId,
        });
        return;
      }

      await validateExternalMediaUrl(parsed.data.url, {
        dnsResolver: options.dnsResolver,
        allowLoopbackForTests: options.allowLoopbackForTests,
      });
      const probe = await probeMediaWithFfprobe(parsed.data.url);
      res.json(probe);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'El enlace no pudo validarse.',
      });
    }
  });

  app.post('/api/admin/contents', requireAdmin, async (req, res) => {
    const parsed = AddContentUrlSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Datos de contenido inválidos.' });
      return;
    }

    try {
      if (extractYouTubeVideoId(parsed.data.url)) {
        const validated = await validateYouTubeVideo(parsed.data.url, {
          fetchImpl: options.youtubeFetchImpl,
        });
        let coverUrl = validated.thumbnailUrl;
        if (parsed.data.coverUrl) {
          await validateExternalMediaUrl(parsed.data.coverUrl, {
            dnsResolver: options.dnsResolver,
            allowLoopbackForTests: options.allowLoopbackForTests,
          });
          coverUrl = parsed.data.coverUrl;
        }
        const nowIso = new Date().toISOString();
        const existing = store.getState().contents;
        const item: MediaItem = {
          id: generateRecordId('med'),
          title: (parsed.data.title || validated.title || `Video de YouTube (${validated.videoId})`).slice(0, 160),
          sourceType: 'youtube',
          url: validated.canonicalUrl,
          youtubeVideoId: validated.videoId,
          coverUrl,
          enabled: parsed.data.enabled,
          order: existing.length,
          durationSec: 0,
          videoCodec: 'youtube',
          audioCodec: 'youtube',
          hasAudio: true,
          width: 1280,
          height: 720,
          isLiveSource: false,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        store.setContents([...existing, item]);
        engine.notifyPlaylistUpdated();
        store.addEvent('info', 'content', `Video de YouTube agregado a la biblioteca: "${item.title}".`);
        res.status(201).json(item);
        return;
      }

      await validateExternalMediaUrl(parsed.data.url, {
        dnsResolver: options.dnsResolver,
        allowLoopbackForTests: options.allowLoopbackForTests,
      });
      if (parsed.data.coverUrl) {
        await validateExternalMediaUrl(parsed.data.coverUrl, {
          dnsResolver: options.dnsResolver,
          allowLoopbackForTests: options.allowLoopbackForTests,
        });
      }
      const probe = await probeMediaWithFfprobe(parsed.data.url);
      const nowIso = new Date().toISOString();
      const existing = store.getState().contents;
      const bumperFlag = Boolean(parsed.data.isBumper ?? parsed.data.isCommercial ?? false);
      const item: MediaItem = {
        id: generateRecordId('med'),
        title: (parsed.data.title || probe.suggestedTitle).slice(0, 160),
        sourceType: 'url',
        url: parsed.data.url,
        coverUrl: parsed.data.coverUrl || '',
        enabled: parsed.data.enabled,
        order: existing.length,
        durationSec: probe.durationSec,
        videoCodec: probe.videoCodec,
        audioCodec: probe.audioCodec,
        hasAudio: probe.hasAudio,
        width: probe.width,
        height: probe.height,
        isLiveSource: probe.isLiveSource,
        isCommercial: bumperFlag,
        isBumper: bumperFlag,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      store.setContents([...existing, item]);
      engine.notifyPlaylistUpdated();
      store.addEvent('info', 'content', `Contenido agregado y validado: "${item.title}".`);
      res.status(201).json(item);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'No se pudo validar el enlace con ffprobe.',
      });
    }
  });

  const YouTubeValidateSchema = z.object({
    url: z.string().trim().min(8).max(1000),
  });

  const YouTubeAddSchema = z.object({
    url: z.string().trim().min(8).max(1000),
    title: z.string().trim().max(160).optional().default(''),
    coverUrl: z.string().trim().max(1000).optional().default(''),
    enabled: z.boolean().optional().default(true),
  });

  app.post('/api/admin/contents/youtube/validate', requireAdmin, async (req, res) => {
    const parsed = YouTubeValidateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Pega un enlace válido de YouTube.' });
      return;
    }

    try {
      const result = await validateYouTubeVideo(parsed.data.url, {
        fetchImpl: options.youtubeFetchImpl,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'No se pudo validar el video de YouTube.',
      });
    }
  });

  app.post('/api/admin/contents/youtube', requireAdmin, async (req, res) => {
    const parsed = YouTubeAddSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Datos de video de YouTube inválidos.' });
      return;
    }

    try {
      const validated = await validateYouTubeVideo(parsed.data.url, {
        fetchImpl: options.youtubeFetchImpl,
      });
      let coverUrl = validated.thumbnailUrl;
      if (parsed.data.coverUrl) {
        await validateExternalMediaUrl(parsed.data.coverUrl, {
          dnsResolver: options.dnsResolver,
          allowLoopbackForTests: options.allowLoopbackForTests,
        });
        coverUrl = parsed.data.coverUrl;
      }

      const nowIso = new Date().toISOString();
      const existing = store.getState().contents;
      const item: MediaItem = {
        id: generateRecordId('med'),
        title: (parsed.data.title || validated.title || `Video de YouTube (${validated.videoId})`).slice(0, 160),
        sourceType: 'youtube',
        url: validated.canonicalUrl,
        youtubeVideoId: validated.videoId,
        coverUrl,
        enabled: parsed.data.enabled,
        order: existing.length,
        durationSec: 0,
        videoCodec: 'youtube',
        audioCodec: 'youtube',
        hasAudio: true,
        width: 1280,
        height: 720,
        isLiveSource: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      store.setContents([...existing, item]);
      engine.notifyPlaylistUpdated();
      store.addEvent('info', 'content', `Video de YouTube agregado a la biblioteca: "${item.title}".`);
      res.status(201).json(item);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'No se pudo agregar el video de YouTube.',
      });
    }
  });

  app.post(
    '/api/admin/contents/upload',
    requireAdmin,
    (req, res, next) => {
      if (!allowFileUploads) {
        res.status(403).json({
          error: 'La subida directa de archivos está deshabilitada (ALLOW_FILE_UPLOADS=false).',
        });
        return;
      }
      const contentLen = Number(req.headers['content-length'] || 0);
      const preQuota = checkStorageQuota(Number.isFinite(contentLen) && contentLen > 0 ? contentLen : 0);
      if (preQuota.exceeded) {
        res.status(413).json({
          error: `Se superó la cuota máxima de almacenamiento asignada a este canal (${clientMaxStorageMb} MB). Elimina videos antiguos para liberar espacio.`,
        });
        return;
      }
      upload.single('file')(req, res, (err) => {
        if (err) {
          res.status(400).json({
            error:
              err instanceof multer.MulterError
                ? `Error al subir archivo: ${err.message}`
                : 'No se pudo procesar el archivo subido.',
          });
          return;
        }
        next();
      });
    },
    async (req, res) => {
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'No se recibió ningún archivo de video.' });
        return;
      }

      const safePath = ensurePathInsideDir(store.uploadsDir, file.path);
      const postQuota = checkStorageQuota(0);
      if (postQuota.exceeded) {
        try {
          if (fs.existsSync(safePath)) fs.unlinkSync(safePath);
        } catch {
          // ignore
        }
        res.status(413).json({
          error: `Se superó la cuota máxima de almacenamiento asignada a este canal (${clientMaxStorageMb} MB).`,
        });
        return;
      }

      try {
        const probe = await probeMediaWithFfprobe(safePath);
        const customTitle = String(req.body?.title || '').trim();
        const coverUrl = String(req.body?.coverUrl || '').trim();
        const rawBumper = req.body?.isBumper ?? req.body?.isCommercial;
        const bumperFlag =
          rawBumper === true || rawBumper === 'true' || rawBumper === '1';
        if (coverUrl) {
          await validateExternalMediaUrl(coverUrl, {
            dnsResolver: options.dnsResolver,
            allowLoopbackForTests: options.allowLoopbackForTests,
          });
        }
        const nowIso = new Date().toISOString();
        const existing = store.getState().contents;
        const originalTitle = cleanOriginalFilenameTitle(file.originalname);
        const item: MediaItem = {
          id: generateRecordId('med'),
          title: (customTitle || originalTitle || probe.suggestedTitle || 'Video subido').slice(0, 160),
          sourceType: 'upload',
          url: `archivo://${path.basename(safePath)}`,
          filePath: safePath,
          coverUrl,
          enabled: true,
          order: existing.length,
          durationSec: probe.durationSec,
          videoCodec: probe.videoCodec,
          audioCodec: probe.audioCodec,
          hasAudio: probe.hasAudio,
          width: probe.width,
          height: probe.height,
          isLiveSource: false,
          isCommercial: bumperFlag,
          isBumper: bumperFlag,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        store.setContents([...existing, item]);
        engine.notifyPlaylistUpdated();
        engine.prewarmUploadClip(item);
        store.addEvent('info', 'content', `Archivo de video subido y validado: "${item.title}".`);
        res.status(201).json(item);
      } catch (err) {
        try {
          fs.unlinkSync(safePath);
        } catch {
          // ignore
        }
        res.status(400).json({
          error: err instanceof Error ? err.message : 'El archivo subido no es un video válido.',
        });
      }
    }
  );

  const ChunkInitSchema = z.object({
    filename: z.string().trim().min(1).max(260),
    totalSize: z.number().int().min(1).max(maxUploadBytes),
    title: z.string().trim().max(160).optional().default(''),
    coverUrl: z.string().trim().max(1000).optional().default(''),
    isCommercial: z.boolean().optional(),
    isBumper: z.boolean().optional(),
    restoreMediaId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).optional(),
  });

  app.post('/api/admin/contents/upload/init', requireAdmin, async (req, res) => {
    if (!allowFileUploads) {
      res.status(403).json({
        error: 'La subida directa de archivos está deshabilitada (ALLOW_FILE_UPLOADS=false).',
      });
      return;
    }

    cleanupStaleChunkSessions();
    const parsed = ChunkInitSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: `Archivo inválido o supera el límite permitido (${maxUploadMb} MB).`,
      });
      return;
    }

    const quotaCheck = checkStorageQuota(parsed.data.totalSize);
    if (quotaCheck.exceeded) {
      res.status(413).json({
        error: `Se superó la cuota máxima de almacenamiento asignada a este canal (${clientMaxStorageMb} MB). Elimina videos antiguos para liberar espacio.`,
      });
      return;
    }

    if (parsed.data.coverUrl) {
      try {
        await validateExternalMediaUrl(parsed.data.coverUrl, {
          dnsResolver: options.dnsResolver,
          allowLoopbackForTests: options.allowLoopbackForTests,
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'URL de portada inválida.',
        });
        return;
      }
    }

    fs.mkdirSync(tmpUploadsDir, { recursive: true });
    const uploadId = generateRecordId('upl');
    const safeExt = sanitizeVideoExt(parsed.data.filename);
    const partPath = ensurePathInsideDir(tmpUploadsDir, path.join(tmpUploadsDir, `${uploadId}.part`));
    fs.writeFileSync(partPath, Buffer.alloc(0));

    const now = Date.now();
    chunkSessions.set(uploadId, {
      uploadId,
      partPath,
      originalName: parsed.data.filename,
      safeExt,
      totalSize: parsed.data.totalSize,
      receivedBytes: 0,
      nextChunkIndex: 0,
      title: parsed.data.title || '',
      coverUrl: parsed.data.coverUrl || '',
      isBumper: Boolean(parsed.data.isBumper ?? parsed.data.isCommercial ?? false),
      restoreMediaId: parsed.data.restoreMediaId,
      createdAt: now,
      updatedAt: now,
    });

    res.status(201).json({
      uploadId,
      chunkSize: CHUNK_SIZE_BYTES,
    });
  });

  app.post(
    '/api/admin/contents/upload/chunk',
    requireAdmin,
    express.raw({ type: 'application/octet-stream', limit: '8mb' }),
    (req, res) => {
      if (!allowFileUploads) {
        res.status(403).json({ error: 'La subida directa de archivos está deshabilitada.' });
        return;
      }

      const uploadId = String(req.headers['x-upload-id'] || '').trim();
      const chunkIndex = Number(req.headers['x-chunk-index']);
      if (!/^upl_[a-z0-9_]+$/i.test(uploadId) || !Number.isInteger(chunkIndex) || chunkIndex < 0) {
        res.status(400).json({ error: 'Cabeceras de fragmento inválidas.' });
        return;
      }

      const session = chunkSessions.get(uploadId);
      if (!session) {
        res.status(404).json({
          error: 'Sesión de subida expirada o inexistente. Intenta subir el video nuevamente.',
        });
        return;
      }

      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length === 0) {
        res.status(400).json({ error: 'Fragmento vacío o formato incorrecto.' });
        return;
      }

      if (chunkIndex < session.nextChunkIndex) {
        session.updatedAt = Date.now();
        res.status(200).json({
          ok: true,
          receivedBytes: session.receivedBytes,
          nextChunkIndex: session.nextChunkIndex,
        });
        return;
      }

      if (chunkIndex !== session.nextChunkIndex) {
        res.status(409).json({
          error: `Fragmento fuera de orden (esperado ${session.nextChunkIndex}, recibido ${chunkIndex}).`,
        });
        return;
      }

      if (
        session.receivedBytes + body.length > session.totalSize ||
        session.receivedBytes + body.length > maxUploadBytes
      ) {
        res.status(413).json({ error: 'El tamaño recibido supera el tamaño declarado del archivo.' });
        return;
      }

      try {
        fs.appendFileSync(session.partPath, body);
        session.receivedBytes += body.length;
        session.nextChunkIndex += 1;
        session.updatedAt = Date.now();
        res.status(200).json({
          ok: true,
          receivedBytes: session.receivedBytes,
          nextChunkIndex: session.nextChunkIndex,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Error al escribir fragmento en disco.',
        });
      }
    }
  );

  const ChunkCompleteSchema = z.object({
    uploadId: z.string().regex(/^upl_[a-z0-9_]+$/i),
  });

  app.post('/api/admin/contents/upload/complete', requireAdmin, async (req, res) => {
    if (!allowFileUploads) {
      res.status(403).json({ error: 'La subida directa de archivos está deshabilitada.' });
      return;
    }

    const parsed = ChunkCompleteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Identificador de subida inválido.' });
      return;
    }

    const session = chunkSessions.get(parsed.data.uploadId);
    if (!session) {
      res.status(404).json({ error: 'Sesión de subida no encontrada.' });
      return;
    }
    chunkSessions.delete(session.uploadId);

    if (session.receivedBytes !== session.totalSize || !fs.existsSync(session.partPath)) {
      try {
        if (fs.existsSync(session.partPath)) fs.unlinkSync(session.partPath);
      } catch {
        // ignore
      }
      res.status(400).json({
        error: 'El archivo llegó incompleto. Vuelve a intentar la subida.',
      });
      return;
    }

    fs.mkdirSync(store.uploadsDir, { recursive: true });
    const finalName = `${generateRecordId('vid')}${session.safeExt}`;
    const safePath = ensurePathInsideDir(store.uploadsDir, path.join(store.uploadsDir, finalName));

    try {
      fs.renameSync(session.partPath, safePath);
      const postQuota = checkStorageQuota(0);
      if (postQuota.exceeded) {
        try {
          if (fs.existsSync(safePath)) fs.unlinkSync(safePath);
        } catch {
          // ignore
        }
        res.status(413).json({
          error: `Se superó la cuota máxima de almacenamiento asignada a este canal (${clientMaxStorageMb} MB).`,
        });
        return;
      }
      const probe = await probeMediaWithFfprobe(safePath);
      const nowIso = new Date().toISOString();
      const existing = store.getState().contents;
      const originalTitle = cleanOriginalFilenameTitle(session.originalName);

      // Re-attach restored binary file to existing MediaItem preserving ID, order, title, and schedule links
      if (session.restoreMediaId) {
        const matchIdx = existing.findIndex(
          (c) => c.id === session.restoreMediaId && c.sourceType === 'upload'
        );
        if (matchIdx >= 0) {
          const prev = existing[matchIdx];
          if (prev.filePath && prev.filePath !== safePath) {
            try {
              const oldSafe = ensurePathInsideDir(store.uploadsDir, prev.filePath);
              if (fs.existsSync(oldSafe)) fs.unlinkSync(oldSafe);
            } catch {
              // ignore
            }
            engine.removeNormalizedCacheForMedia(prev.id);
          }
          const updated: MediaItem = {
            ...prev,
            url: `archivo://${path.basename(safePath)}`,
            filePath: safePath,
            fileMissing: false,
            durationSec: probe.durationSec,
            videoCodec: probe.videoCodec,
            audioCodec: probe.audioCodec,
            hasAudio: probe.hasAudio,
            width: probe.width,
            height: probe.height,
            isLiveSource: false,
            updatedAt: nowIso,
          };
          const nextList = [...existing];
          nextList[matchIdx] = updated;
          store.setContents(nextList);
          engine.notifyPlaylistUpdated();
          engine.prewarmUploadClip(updated);
          store.addEvent('info', 'content', `Archivo de video restaurado automáticamente: "${updated.title}".`);
          res.status(200).json(annotateMediaItem(updated));
          return;
        }
      }

      const item: MediaItem = {
        id: generateRecordId('med'),
        title: (session.title || originalTitle || probe.suggestedTitle || 'Video subido').slice(0, 160),
        sourceType: 'upload',
        url: `archivo://${path.basename(safePath)}`,
        filePath: safePath,
        coverUrl: session.coverUrl,
        enabled: true,
        order: existing.length,
        durationSec: probe.durationSec,
        videoCodec: probe.videoCodec,
        audioCodec: probe.audioCodec,
        hasAudio: probe.hasAudio,
        width: probe.width,
        height: probe.height,
        isLiveSource: false,
        isCommercial: Boolean(session.isBumper),
        isBumper: Boolean(session.isBumper),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      store.setContents([...existing, item]);
      engine.notifyPlaylistUpdated();
      engine.prewarmUploadClip(item);
      store.addEvent('info', 'content', `Archivo de video subido y validado: "${item.title}".`);
      res.status(201).json(annotateMediaItem(item));
    } catch (err) {
      try {
        if (fs.existsSync(session.partPath)) fs.unlinkSync(session.partPath);
        if (fs.existsSync(safePath)) fs.unlinkSync(safePath);
      } catch {
        // ignore
      }
      res.status(400).json({
        error: err instanceof Error ? err.message : 'El archivo subido no es un video válido.',
      });
    }
  });

  app.delete('/api/admin/contents/upload/:uploadId', requireAdmin, (req, res) => {
    const uploadId = String(req.params.uploadId || '').trim();
    const session = chunkSessions.get(uploadId);
    if (session) {
      chunkSessions.delete(uploadId);
      try {
        if (fs.existsSync(session.partPath)) fs.unlinkSync(session.partPath);
      } catch {
        // ignore
      }
    }
    res.status(200).json({ ok: true });
  });

  app.patch('/api/admin/contents/:id', requireAdmin, async (req, res) => {
    const parsed = PatchContentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Datos de edición inválidos.' });
      return;
    }

    const id = String(req.params.id || '');
    const list = store.getState().contents;
    const idx = list.findIndex((c) => c.id === id);
    if (idx < 0) {
      res.status(404).json({ error: 'Contenido no encontrado.' });
      return;
    }

    if (parsed.data.coverUrl) {
      try {
        await validateExternalMediaUrl(parsed.data.coverUrl, {
          dnsResolver: options.dnsResolver,
          allowLoopbackForTests: options.allowLoopbackForTests,
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'URL de portada inválida.',
        });
        return;
      }
    }

    const resolvedBumper =
      parsed.data.isBumper !== undefined
        ? parsed.data.isBumper
        : parsed.data.isCommercial !== undefined
          ? parsed.data.isCommercial
          : Boolean(list[idx].isBumper ?? list[idx].isCommercial);

    const updated: MediaItem = {
      ...list[idx],
      ...parsed.data,
      isCommercial: resolvedBumper,
      isBumper: resolvedBumper,
      updatedAt: new Date().toISOString(),
    };
    const nextList = [...list];
    nextList[idx] = updated;
    store.setContents(nextList);
    engine.notifyPlaylistUpdated();
    res.json(updated);
  });

  app.post('/api/admin/contents/reorder', requireAdmin, (req, res) => {
    const parsed = ReorderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Lista de orden inválida.' });
      return;
    }
    const current = store.getState().contents;
    const byId = new Map(current.map((c) => [c.id, c]));
    const reordered: MediaItem[] = [];
    for (const id of parsed.data.orderedIds) {
      const found = byId.get(id);
      if (found) {
        reordered.push(found);
        byId.delete(id);
      }
    }
    for (const leftover of byId.values()) {
      reordered.push(leftover);
    }
    const saved = store.setContents(reordered);
    engine.notifyPlaylistUpdated();
    res.json(saved);
  });

  app.delete('/api/admin/contents/:id', requireAdmin, (req, res) => {
    const id = String(req.params.id || '');
    const list = store.getState().contents;
    const target = list.find((c) => c.id === id);
    if (!target) {
      res.status(404).json({ error: 'Contenido no encontrado.' });
      return;
    }

    if (target.sourceType === 'upload' && target.filePath) {
      try {
        const safe = ensurePathInsideDir(store.uploadsDir, target.filePath);
        if (fs.existsSync(safe)) fs.unlinkSync(safe);
      } catch {
        // ignore
      }
      engine.removeNormalizedCacheForMedia(id);
    }

    store.setContents(list.filter((c) => c.id !== id));
    if (store.getState().channel.fallbackMediaId === id) {
      store.updateChannel({ fallbackMediaId: null });
    }
    engine.notifyPlaylistUpdated();
    store.addEvent('info', 'content', `Contenido eliminado: "${target.title}".`);
    res.json({ deleted: true, id });
  });

  app.post('/api/admin/contents/:id/play-now', requireAdmin, async (req, res) => {
    const id = String(req.params.id || '');
    try {
      await engine.playNow(id);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error al emitir contenido.' });
    }
  });

  // Engine Controls
  app.post('/api/admin/engine/start-auto', requireAdmin, async (req, res) => {
    try {
      const targetId = typeof req.body?.mediaId === 'string' ? req.body.mediaId : undefined;
      await engine.startAuto(targetId);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'No se pudo iniciar la transmisión.' });
    }
  });

  app.post('/api/admin/engine/next', requireAdmin, async (_req, res) => {
    try {
      const next = await engine.nextContent();
      res.json({ ok: true, currentMedia: next });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'No se pudo saltar al siguiente contenido.' });
    }
  });

  app.post('/api/admin/engine/item-ended', requireAdmin, async (req, res) => {
    const mediaId = typeof req.body?.mediaId === 'string' ? req.body.mediaId.trim() : '';
    if (!mediaId) {
      res.status(400).json({ error: 'Falta mediaId.' });
      return;
    }
    try {
      const current = await engine.handleItemEnded(mediaId);
      res.json({ ok: true, currentMedia: current });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'No se pudo avanzar al siguiente contenido.' });
    }
  });

  app.post('/api/admin/engine/report-duration', requireAdmin, (req, res) => {
    const mediaId = typeof req.body?.mediaId === 'string' ? req.body.mediaId.trim() : '';
    const durationSec = Number(req.body?.durationSec);
    if (!mediaId || !Number.isFinite(durationSec) || durationSec <= 0) {
      res.status(400).json({ error: 'Duración inválida.' });
      return;
    }
    engine.reportMediaDuration(mediaId, durationSec);
    res.json({ ok: true });
  });

  app.post('/api/admin/engine/start-live', requireAdmin, async (_req, res) => {
    try {
      await engine.startRtmpLive();
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'No se pudo armar la transmisión en vivo RTMP.' });
    }
  });

  app.post('/api/admin/engine/stop', requireAdmin, async (_req, res) => {
    await engine.stop();
    res.json({ ok: true });
  });

  // RTMP Configuration & Hot Key Rotation (Admin-only!)
  app.get('/api/admin/rtmp', requireAdmin, (_req, res) => {
    const state = store.getState();
    const snap = engine.getRuntimeSnapshot();
    const serverUrl = `rtmp://${rtmpHost}:${engine.rtmpPort}/${engine.rtmpApp}`;
    const resp: RtmpConfigResponse = {
      rtmpPort: engine.rtmpPort,
      rtmpApp: engine.rtmpApp,
      rtmpServerUrl: serverUrl,
      streamKey: state.rtmpStreamKey,
      fullPushUrl: `${serverUrl}/${state.rtmpStreamKey}`,
      armed: snap.engineRunning && snap.modality === 'rtmp',
      connected: snap.rtmpConnected,
      returnToAutoAfterLive: state.channel.returnToAutoAfterLive,
    };
    res.json(resp);
  });

  app.post('/api/admin/rtmp/rotate-key', requireAdmin, async (_req, res) => {
    const newKey = await engine.rotateRtmpKeyHot();
    const serverUrl = `rtmp://${rtmpHost}:${engine.rtmpPort}/${engine.rtmpApp}`;
    res.json({
      ok: true,
      streamKey: newKey,
      rtmpApp: engine.rtmpApp,
      rtmpServerUrl: serverUrl,
      fullPushUrl: `${serverUrl}/${newKey}`,
    });
  });

  // Schedule CRUD
  app.get('/api/admin/schedule', requireAdmin, (_req, res) => {
    res.json(store.getState().schedule);
  });

  app.post('/api/admin/schedule', requireAdmin, (req, res) => {
    const parsed = ScheduleBlockInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Bloque de programación inválido.',
        details: parsed.error.issues[0]?.message,
      });
      return;
    }
    const d = parsed.data;
    if (d.targetType === 'item') {
      if (!d.mediaId || !store.getState().contents.some((c) => c.id === d.mediaId)) {
        res.status(400).json({ error: 'El contenido seleccionado para este bloque no existe.' });
        return;
      }
    }
    const nowIso = new Date().toISOString();
    const block: ScheduleBlock = {
      id: generateRecordId('sch'),
      title: d.title,
      date: d.date,
      startTime: d.startTime,
      targetType: d.targetType,
      mediaId: d.targetType === 'item' ? d.mediaId : null,
      durationMin: d.durationMin ?? null,
      enabled: d.enabled,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    store.setSchedule([...store.getState().schedule, block]);
    store.addEvent('info', 'schedule', `Bloque programado creado: "${block.title}" (${block.date} ${block.startTime}).`);
    res.status(201).json(block);
  });

  app.patch('/api/admin/schedule/:id', requireAdmin, (req, res) => {
    const parsed = ScheduleBlockPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Datos de bloque inválidos.' });
      return;
    }
    const id = String(req.params.id || '');
    const list = store.getState().schedule;
    const idx = list.findIndex((b) => b.id === id);
    if (idx < 0) {
      res.status(404).json({ error: 'Bloque de programación no encontrado.' });
      return;
    }
    const nextBlock: ScheduleBlock = {
      ...list[idx],
      ...parsed.data,
      updatedAt: new Date().toISOString(),
    };
    if (nextBlock.targetType === 'playlist') {
      nextBlock.mediaId = null;
    } else if (!nextBlock.mediaId || !store.getState().contents.some((c) => c.id === nextBlock.mediaId)) {
      res.status(400).json({ error: 'El contenido asignado no existe.' });
      return;
    }
    const nextList = [...list];
    nextList[idx] = nextBlock;
    store.setSchedule(nextList);
    res.json(nextBlock);
  });

  app.delete('/api/admin/schedule/:id', requireAdmin, (req, res) => {
    const id = String(req.params.id || '');
    const list = store.getState().schedule;
    if (!list.some((b) => b.id === id)) {
      res.status(404).json({ error: 'Bloque no encontrado.' });
      return;
    }
    store.setSchedule(list.filter((b) => b.id !== id));
    store.addEvent('info', 'schedule', 'Bloque de programación eliminado.');
    res.json({ deleted: true, id });
  });

  // Event Log (filtered for client role)
  app.get('/api/admin/events', requireAdmin, (req: AuthenticatedRequest, res) => {
    const allEvents = store.getState().events;
    if (req.authRole === 'client') {
      res.json(allEvents.filter((e) => e.category !== 'security' && e.category !== 'ai'));
      return;
    }
    res.json(allEvents);
  });

  // Optional Gemini AI Schedule Assistant (Owner-only)
  app.put('/api/admin/ai/key', requireAdmin, requireOwner, (req, res) => {
    const parsed = AiKeySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Clave inválida.' });
      return;
    }
    const cleaned = parsed.data.apiKey.trim();
    store.setRuntimeGeminiKey(cleaned || null);
    store.addEvent(
      'info',
      'ai',
      cleaned
        ? 'Clave de Gemini API guardada en el servidor.'
        : 'Clave de Gemini API retirada del servidor.'
    );
    res.json({ ok: true, aiConfigured: Boolean(getEffectiveGeminiKey()) });
  });

  app.post('/api/admin/ai/plan-schedule', requireAdmin, requireOwner, async (req, res) => {
    const parsed = AiPlanInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Escribe una instrucción de al menos 4 caracteres.' });
      return;
    }
    const apiKey = getEffectiveGeminiKey();
    if (!apiKey) {
      res.status(400).json({
        error:
          'El asistente Gemini IA no está configurado. Define GEMINI_API_KEY en el servidor para habilitarlo.',
      });
      return;
    }

    try {
      const state = store.getState();
      const plan = await planScheduleWithGemini({
        apiKey,
        instruction: parsed.data.instruction,
        timezone: state.channel.timezone,
        enabledContents: store.getEnabledContents(),
        fetchImpl: options.geminiFetchImpl,
      });
      store.addEvent(
        'info',
        'ai',
        `Asistente Gemini propuso ${plan.blocks.length} bloque(s) (${plan.discardedCount} descartado(s) por filtro anti-alucinación).`
      );
      res.json(plan);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'No se pudo consultar Gemini API.',
      });
    }
  });

  app.post('/api/admin/ai/apply-schedule', requireAdmin, requireOwner, (req, res) => {
    const parsed = AiApplyScheduleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Propuesta de bloques inválida.' });
      return;
    }

    const validIds = new Set(store.getEnabledContents().map((c) => c.id));
    const nowIso = new Date().toISOString();
    const toCreate: ScheduleBlock[] = [];

    for (const blk of parsed.data.blocks) {
      if (blk.targetType === 'item' && (!blk.mediaId || !validIds.has(blk.mediaId))) {
        continue;
      }
      toCreate.push({
        id: generateRecordId('sch'),
        title: blk.title,
        date: blk.date,
        startTime: blk.startTime,
        targetType: blk.targetType,
        mediaId: blk.targetType === 'item' ? blk.mediaId : null,
        durationMin: blk.durationMin ?? null,
        enabled: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }

    if (toCreate.length === 0) {
      res.status(400).json({ error: 'Ninguno de los bloques propuestos apunta a contenidos activos válidos.' });
      return;
    }

    const base = parsed.data.replaceExisting ? [] : store.getState().schedule;
    const saved = store.setSchedule([...base, ...toCreate]);
    store.addEvent('info', 'ai', `Parrilla aprobada aplicada: ${toCreate.length} bloque(s) creados.`);
    res.status(201).json({ ok: true, appliedCount: toCreate.length, schedule: saved });
  });

  // Automated 1-Click 24/7 Self-Extracting Engine Installer Generator (Owner-only)
  const InstallerInputSchema = z.object({
    platform: z.enum(['linux', 'windows']),
    cloudflareToken: z
      .string()
      .trim()
      .max(400)
      .regex(/^[A-Za-z0-9._=-]*$/, 'Token de Cloudflare inválido.')
      .optional()
      .default(''),
    customDomain: z
      .string()
      .trim()
      .max(240)
      .refine(
        (v) => v === '' || /^https:\/\/[a-zA-Z0-9.-]+(?::\d{1,5})?$/.test(v),
        'El dominio debe comenzar con https:// sin rutas ni espacios.'
      )
      .optional()
      .default(''),
  });

  app.post('/api/admin/deploy/installer', requireAdmin, requireOwner, async (req, res) => {
    const parsed = InstallerInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Parámetros de instalación inválidos.',
      });
      return;
    }

    try {
      const originHeader = String(req.headers.origin || '').trim();
      const panelOriginSafe = /^https?:\/\/[a-zA-Z0-9.-]+(?::\d{1,5})?$/.test(originHeader)
        ? originHeader
        : resolvePublicBaseUrl(req);
      const result = await generateAutoInstaller({
        platform: parsed.data.platform,
        panelOrigin: panelOriginSafe,
        cloudflareToken: parsed.data.cloudflareToken,
        customDomain: parsed.data.customDomain,
      });
      store.addEvent(
        'info',
        'engine',
        `Instalador automático 24/7 generado (${result.filename}).`
      );
      res.status(200).json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'No se pudo generar el instalador automático.',
      });
    }
  });

  return { app, store, engine, publicTunnel };
}
