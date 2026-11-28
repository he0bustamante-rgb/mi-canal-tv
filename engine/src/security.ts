import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export type DnsResolver = (hostname: string) => Promise<Array<{ address: string }>>;

const defaultDnsResolver: DnsResolver = async (hostname) => {
  const records = await dns.lookup(hostname, { all: true });
  return records.map((r) => ({ address: r.address }));
};

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
]);

const FORBIDDEN_PLATFORM_DOMAINS = [
  'youtube.com',
  'youtu.be',
  'youtube-nocookie.com',
  'facebook.com',
  'fb.watch',
  'fb.com',
  'fbcdn.net',
];

export function isForbiddenVideoPlatformHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^www\./, '');
  return FORBIDDEN_PLATFORM_DOMAINS.some(
    (domain) => host === domain || host.endsWith(`.${domain}`)
  );
}

export function isBlockedIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase();
  if (!ip) return true;
  const cleanIp = ip.split('%')[0];

  if (net.isIPv4(cleanIp)) {
    const parts = cleanIp.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true;
    if (a === 10) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
  }

  if (net.isIPv6(cleanIp)) {
    if (cleanIp.startsWith('::ffff:')) {
      const mapped = cleanIp.slice(7);
      if (net.isIPv4(mapped)) return isBlockedIpAddress(mapped);
      const hexParts = mapped.split(':');
      if (hexParts.length === 2) {
        const hi = parseInt(hexParts[0], 16);
        const lo = parseInt(hexParts[1], 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          return isBlockedIpAddress(
            `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`
          );
        }
      }
      return true;
    }
    if (cleanIp === '::' || cleanIp === '::1') return true;
    if (/^(0+:){7}0*[01]$/.test(cleanIp)) return true;
    if (cleanIp.startsWith('fc') || cleanIp.startsWith('fd')) return true;
    if (/^fe[89ab][0-9a-f]:/.test(cleanIp)) return true;
    if (cleanIp.startsWith('ff')) return true;
    if (cleanIp.startsWith('2001:db8:')) return true;
    return false;
  }

  return true;
}

export async function validateExternalMediaUrl(
  rawUrl: string,
  options: { dnsResolver?: DnsResolver; allowLoopbackForTests?: boolean } = {}
): Promise<URL> {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 1000) {
    throw new Error('La URL está vacía o supera los 1000 caracteres permitidos.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Formato de URL inválido. Debe comenzar con https:// o http://.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Solo se permiten enlaces con protocolo HTTP o HTTPS.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('No se permiten credenciales embebidas dentro de la URL.');
  }

  const rawHost = parsed.hostname.toLowerCase();
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;

  if (isForbiddenVideoPlatformHost(host)) {
    throw new Error(
      'No se admiten enlaces de YouTube ni Facebook. Usa enlaces directos MP4/M3U8 o sube tu propio archivo de video.'
    );
  }

  if (options.allowLoopbackForTests && (host === '127.0.0.1' || host === 'localhost')) {
    return parsed;
  }

  if (
    !host ||
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost') ||
    host.endsWith('.arpa')
  ) {
    throw new Error('Se bloqueó la dirección por apuntar a un destino local, interno o de metadatos.');
  }

  if (net.isIP(host)) {
    if (isBlockedIpAddress(host)) {
      throw new Error('Se bloqueó la dirección IP por ser privada, local o reservada.');
    }
    return parsed;
  }

  const resolver = options.dnsResolver || defaultDnsResolver;
  let records: Array<{ address: string }>;
  try {
    records = await resolver(host);
  } catch {
    throw new Error('No se pudo resolver el dominio del enlace.');
  }

  if (!records || records.length === 0) {
    throw new Error('El dominio no devolvió ninguna dirección IP válida.');
  }

  for (const rec of records) {
    if (isBlockedIpAddress(rec.address)) {
      throw new Error('El dominio apunta a una dirección IP privada o interna bloqueada.');
    }
  }

  return parsed;
}

export async function safeDownloadImageToFile(
  rawUrl: string,
  destPath: string,
  options: { dnsResolver?: DnsResolver; allowLoopbackForTests?: boolean; maxBytes?: number } = {}
): Promise<string> {
  const maxBytes = options.maxBytes ?? 4 * 1024 * 1024;
  let currentUrl = await validateExternalMediaUrl(rawUrl, options);

  for (let hop = 0; hop <= 4; hop++) {
    const resp = await fetch(currentUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: { 'User-Agent': 'MiCanalTV-Engine/1.0' },
      signal: AbortSignal.timeout(7000),
    });

    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get('location');
      if (!location || hop === 4) {
        throw new Error('Demasiadas redirecciones al descargar el logotipo.');
      }
      currentUrl = await validateExternalMediaUrl(
        new URL(location, currentUrl).toString(),
        options
      );
      continue;
    }

    if (!resp.ok) {
      throw new Error(`No se pudo descargar el logotipo (HTTP ${resp.status}).`);
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    if (!contentType.startsWith('image/')) {
      throw new Error('La URL del logotipo no devuelve una imagen válida.');
    }

    const reader = resp.body?.getReader();
    if (!reader) throw new Error('Respuesta de imagen vacía.');

    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      total += value.byteLength;
      if (total > maxBytes) {
        reader.cancel().catch(() => {});
        throw new Error('La imagen del logotipo supera el límite de 4 MB.');
      }
      chunks.push(value);
    }

    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const tmp = `${destPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, Buffer.concat(chunks));
    fs.renameSync(tmp, destPath);
    return destPath;
  }

  throw new Error('No se pudo descargar el logotipo.');
}

/**
 * Strictly sanitizes overlay text before passing into FFmpeg drawtext filter.
 * Prevents filtergraph injection (no commas, semicolons, brackets, newlines, or quotes).
 */
export function sanitizeFfmpegDrawtext(raw: string): string {
  const cleaned = String(raw || '')
    .replace(/[\r\n\t\x00-\x1f\x7f]/g, ' ')
    .replace(/[;[\]'"`$|&<>]/g, ' ')
    .replace(/\\/g, '')
    .replace(/%/g, '%%')
    .replace(/:/g, '\\:')
    .replace(/,/g, '\\,')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, 140);
}

/**
 * Sanitizes text for M3U metadata attributes and titles (no CR/LF or quotes).
 */
export function sanitizeM3uText(raw: string, maxLen = 120): string {
  return String(raw || '')
    .replace(/[\r\n\x00-\x1f\x7f]/g, ' ')
    .replace(/"/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Constant-time secret equality via SHA-256 + crypto.timingSafeEqual.
 */
export function timingSafeSecretEquals(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const hashA = crypto.createHash('sha256').update(provided, 'utf-8').digest();
  const hashB = crypto.createHash('sha256').update(expected, 'utf-8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function hashAdminPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyAdminPassword(password: string, storedHash: string): boolean {
  if (!password || !storedHash || !storedHash.startsWith('scrypt:')) return false;
  const parts = storedHash.split(':');
  if (parts.length !== 3) return false;
  const [, salt, hexKey] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hexKey, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hashPasswordWithSalt(password: string): { hash: string; salt: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash, salt };
}

export function verifyPasswordWithSalt(password: string, storedHash: string, storedSalt: string): boolean {
  if (!password || !storedHash || !storedSalt) return false;
  try {
    const derived = crypto.scryptSync(password, storedSalt, 64);
    const expected = Buffer.from(storedHash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function ensurePathInsideDir(baseDir: string, candidatePath: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(candidatePath);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Ruta de archivo fuera del directorio permitido.');
  }
  return resolvedTarget;
}

// --- Persistent HttpOnly Signed Role Session Cookie (Multi-Channel Isolated) ---
export const ADMIN_SESSION_COOKIE_NAME = 'micanaltv_session';
export const ADMIN_SESSION_TTL_SEC = 30 * 24 * 60 * 60; // 30 days

const EPHEMERAL_FALLBACK_SESSION_KEY = crypto.randomBytes(32).toString('hex');

export function sanitizeInstanceId(raw: string | number | undefined): string {
  const cleaned = String(raw ?? '3000')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '');
  return cleaned.slice(0, 32) || '3000';
}

export function getSessionCookieName(instanceId?: string | number): string {
  if (instanceId === undefined || instanceId === null || String(instanceId).trim() === '') {
    return ADMIN_SESSION_COOKIE_NAME;
  }
  return `${ADMIN_SESSION_COOKIE_NAME}_${sanitizeInstanceId(instanceId)}`;
}

function deriveSessionSigningKey(secretMaterial: string): Buffer {
  const material = secretMaterial || EPHEMERAL_FALLBACK_SESSION_KEY;
  return crypto
    .createHmac('sha256', 'micanaltv-admin-session-key-v2')
    .update(material, 'utf-8')
    .digest();
}

export interface VerifiedSessionPayload {
  v: number;
  role: 'owner' | 'client';
  sv: number;
  username?: string;
  authKind: 'key' | 'firebase' | 'client';
  iat: number;
  exp: number;
}

export function createAdminSessionToken(
  secretMaterial: string,
  options: {
    ttlSec?: number;
    nowSec?: number;
    role?: 'owner' | 'client';
    sessionVersion?: number;
    username?: string;
    authKind?: 'key' | 'firebase' | 'client';
  } = {}
): string {
  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  const ttlSec = options.ttlSec ?? ADMIN_SESSION_TTL_SEC;
  const role = options.role ?? 'owner';
  const payload: VerifiedSessionPayload = {
    v: 2,
    role,
    sv: Number.isInteger(options.sessionVersion) && (options.sessionVersion ?? 0) >= 1
      ? options.sessionVersion!
      : 1,
    ...(options.username ? { username: options.username } : {}),
    authKind: options.authKind ?? (role === 'client' ? 'client' : 'key'),
    iat: nowSec,
    exp: nowSec + ttlSec,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', deriveSessionSigningKey(secretMaterial))
    .update(payloadB64, 'utf-8')
    .digest('base64url');
  return `${payloadB64}.${sig}`;
}

export function decodeAndVerifySessionToken(
  token: string,
  secretMaterial: string,
  options: { nowSec?: number } = {}
): VerifiedSessionPayload | null {
  if (!token || typeof token !== 'string') return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== token.lastIndexOf('.')) return null;

  const payloadB64 = token.slice(0, dotIdx);
  const providedSig = token.slice(dotIdx + 1);
  if (!payloadB64 || !providedSig) return null;

  try {
    const expectedSig = crypto
      .createHmac('sha256', deriveSessionSigningKey(secretMaterial))
      .update(payloadB64, 'utf-8')
      .digest('base64url');

    const bufA = Buffer.from(providedSig, 'utf-8');
    const bufB = Buffer.from(expectedSig, 'utf-8');
    if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
      return null;
    }

    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8')) as Partial<
      VerifiedSessionPayload & { sub?: string }
    >;
    const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
    if (!Number.isFinite(parsed.exp) || (parsed.exp ?? 0) <= nowSec) return null;

    if (parsed.v === 2 && (parsed.role === 'owner' || parsed.role === 'client')) {
      return {
        v: 2,
        role: parsed.role,
        sv: Number.isInteger(parsed.sv) && (parsed.sv ?? 0) >= 1 ? parsed.sv! : 1,
        username: typeof parsed.username === 'string' ? parsed.username : undefined,
        authKind:
          parsed.authKind === 'firebase' || parsed.authKind === 'client'
            ? parsed.authKind
            : 'key',
        iat: Number(parsed.iat || 0),
        exp: Number(parsed.exp),
      };
    }

    if (parsed.v === 1 && parsed.sub === 'admin') {
      return {
        v: 1,
        role: 'owner',
        sv: 1,
        authKind: 'key',
        iat: Number(parsed.iat || 0),
        exp: Number(parsed.exp),
      };
    }

    return null;
  } catch {
    return null;
  }
}

export function verifyAdminSessionToken(
  token: string,
  secretMaterial: string,
  options: { nowSec?: number } = {}
): boolean {
  return decodeAndVerifySessionToken(token, secretMaterial, options) !== null;
}

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

export function buildSessionCookieHeader(
  token: string,
  isHttps: boolean,
  cookieName = ADMIN_SESSION_COOKIE_NAME
): string {
  const parts = [
    `${cookieName}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${ADMIN_SESSION_TTL_SEC}`,
  ];
  if (isHttps) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  return parts.join('; ');
}

export function buildClearSessionCookieHeader(
  isHttps: boolean,
  cookieName = ADMIN_SESSION_COOKIE_NAME
): string {
  const parts = [
    `${cookieName}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];
  if (isHttps) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  return parts.join('; ');
}

// --- Optional Firebase RS256 ID Token Verification ---
export type CertProvider = () => Promise<Record<string, string>>;

export interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  emailVerified: boolean;
}

const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedCerts: Record<string, string> = {};
let certsExpireAt = 0;
let certsInFlight: Promise<Record<string, string>> | null = null;

export function resolveFirebaseProjectId(): string {
  const envId = (
    process.env.FIREBASE_PROJECT_ID ||
    process.env.VITE_FIREBASE_PROJECT_ID ||
    ''
  ).trim();
  if (envId) return envId;

  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  try {
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as { projectId?: string };
      if (typeof parsed.projectId === 'string' && parsed.projectId.trim()) {
        return parsed.projectId.trim();
      }
    }
  } catch {
    // ignore
  }
  return '';
}

export async function fetchGoogleFirebaseCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (now < certsExpireAt && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }
  if (certsInFlight) {
    return certsInFlight;
  }

  certsInFlight = (async () => {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const resp = await fetch(GOOGLE_CERTS_URL, { signal: AbortSignal.timeout(7000) });
        if (!resp.ok) {
          throw new Error(`Error al obtener certificados de Firebase (HTTP ${resp.status})`);
        }
        const cacheControl = resp.headers.get('cache-control') || '';
        const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
        const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
        cachedCerts = (await resp.json()) as Record<string, string>;
        certsExpireAt = Date.now() + Math.max(60, maxAgeSec) * 1000;
        return cachedCerts;
      } catch (err) {
        lastErr = err;
      }
    }
    if (Object.keys(cachedCerts).length > 0) {
      return cachedCerts;
    }
    throw lastErr;
  })();

  try {
    return await certsInFlight;
  } finally {
    certsInFlight = null;
  }
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  return JSON.parse(Buffer.from(padded, 'base64').toString('utf-8')) as Record<string, unknown>;
}

export async function verifyFirebaseIdToken(
  token: string,
  options: { projectId?: string; certProvider?: CertProvider; nowSec?: number } = {}
): Promise<VerifiedFirebaseUser | null> {
  const projectId = options.projectId ?? resolveFirebaseProjectId();
  if (!projectId || !token) return null;

  const parts = token.split('.');
  if (parts.length !== 3) return null;

  try {
    const [headerB64, payloadB64, sigB64] = parts;
    const header = decodeBase64UrlJson(headerB64);
    const payload = decodeBase64UrlJson(payloadB64);

    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) return null;

    const getCerts = options.certProvider || fetchGoogleFirebaseCerts;
    const certs = await getCerts();
    const cert = certs[header.kid];
    if (!cert) return null;

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`);
    verifier.end();

    const sigBuf = Buffer.from(sigB64.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    if (!verifier.verify(cert, sigBuf)) return null;

    const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
    const exp = Number(payload.exp || 0);
    const iat = Number(payload.iat || 0);
    const authTime = Number(payload.auth_time || 0);
    const aud = String(payload.aud || '');
    const iss = String(payload.iss || '');
    const sub = String(payload.sub || '');
    const email = String(payload.email || '');
    const emailVerified = payload.email_verified === true;

    if (aud !== projectId) return null;
    if (iss !== `https://securetoken.google.com/${projectId}`) return null;
    if (!sub || sub.length > 128) return null;
    if (exp <= nowSec - 60) return null;
    if (iat > nowSec + 600) return null;
    if (authTime <= 0 || authTime > nowSec + 600) return null;
    if (!emailVerified) return null;

    return { uid: sub, email, emailVerified };
  } catch {
    return null;
  }
}
