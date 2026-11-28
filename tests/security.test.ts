import { describe, expect, it } from 'vitest';
import {
  ADMIN_SESSION_COOKIE_NAME,
  buildSessionCookieHeader,
  createAdminSessionToken,
  ensurePathInsideDir,
  hashAdminPassword,
  isBlockedIpAddress,
  isForbiddenVideoPlatformHost,
  parseCookieHeader,
  sanitizeFfmpegDrawtext,
  sanitizeM3uText,
  timingSafeSecretEquals,
  validateExternalMediaUrl,
  verifyAdminPassword,
  verifyAdminSessionToken,
} from '../engine/src/security.ts';

describe('Seguridad del motor MI CANAL TV', () => {
  it('rechaza explícitamente enlaces de YouTube y Facebook', async () => {
    expect(isForbiddenVideoPlatformHost('www.youtube.com')).toBe(true);
    expect(isForbiddenVideoPlatformHost('youtu.be')).toBe(true);
    expect(isForbiddenVideoPlatformHost('m.facebook.com')).toBe(true);
    expect(isForbiddenVideoPlatformHost('fb.watch')).toBe(true);

    await expect(
      validateExternalMediaUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')
    ).rejects.toThrow(/YouTube ni Facebook/i);

    await expect(
      validateExternalMediaUrl('https://fb.watch/abc123/')
    ).rejects.toThrow(/YouTube ni Facebook/i);
  });

  it('bloquea direcciones IP privadas, locales y de metadatos cloud (anti-SSRF)', async () => {
    expect(isBlockedIpAddress('127.0.0.1')).toBe(true);
    expect(isBlockedIpAddress('10.0.0.1')).toBe(true);
    expect(isBlockedIpAddress('169.254.169.254')).toBe(true);
    expect(isBlockedIpAddress('192.168.1.50')).toBe(true);
    expect(isBlockedIpAddress('::1')).toBe(true);
    expect(isBlockedIpAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isBlockedIpAddress('93.184.216.34')).toBe(false);

    await expect(
      validateExternalMediaUrl('http://169.254.169.254/latest/meta-data/')
    ).rejects.toThrow();

    await expect(
      validateExternalMediaUrl('https://public-video.example/video.mp4', {
        dnsResolver: async () => [{ address: '127.0.0.1' }],
      })
    ).rejects.toThrow(/privada o interna/i);

    const valid = await validateExternalMediaUrl('https://cdn.example.com/stream.m3u8', {
      dnsResolver: async () => [{ address: '93.184.216.34' }],
    });
    expect(valid.hostname).toBe('cdn.example.com');
  });

  it('sanitiza texto para filtros drawtext de FFmpeg y cabeceras M3U', () => {
    const cleanDrawtext = sanitizeFfmpegDrawtext("Noticiero 20:00; [v0] 'inyección'\n100%");
    expect(cleanDrawtext).not.toContain(';');
    expect(cleanDrawtext).not.toContain('[');
    expect(cleanDrawtext).not.toContain('\n');
    expect(cleanDrawtext).toContain('%%');
    expect(cleanDrawtext).toContain('\\:');

    const cleanM3u = sanitizeM3uText('Canal "Privado"\r\n#EXTINF:-1,Falso');
    expect(cleanM3u).not.toContain('\n');
    expect(cleanM3u).not.toContain('"');
  });

  it('verifica claves en tiempo constante, hash scrypt y confinamiento de rutas', () => {
    expect(timingSafeSecretEquals('clave-secreta-123', 'clave-secreta-123')).toBe(true);
    expect(timingSafeSecretEquals('clave-secreta-123', 'clave-distinta')).toBe(false);

    const hashed = hashAdminPassword('mi-clave-super-segura');
    expect(verifyAdminPassword('mi-clave-super-segura', hashed)).toBe(true);
    expect(verifyAdminPassword('otra-clave', hashed)).toBe(false);

    expect(() => ensurePathInsideDir('/tmp/uploads', '/tmp/uploads/../../etc/passwd')).toThrow();
    expect(ensurePathInsideDir('/tmp/uploads', '/tmp/uploads/video.mp4')).toBe(
      '/tmp/uploads/video.mp4'
    );
  });

  it('firma, valida y protege sesiones persistentes HttpOnly contra alteración o expiración', () => {
    const secret = 'clave-secreta-canal-24-7';
    const token = createAdminSessionToken(secret, { ttlSec: 3600, nowSec: 1_700_000_000 });

    expect(verifyAdminSessionToken(token, secret, { nowSec: 1_700_000_500 })).toBe(true);
    expect(verifyAdminSessionToken(token, 'otro-secreto', { nowSec: 1_700_000_500 })).toBe(false);
    expect(verifyAdminSessionToken(`${token}x`, secret, { nowSec: 1_700_000_500 })).toBe(false);
    expect(verifyAdminSessionToken(token, secret, { nowSec: 1_700_004_000 })).toBe(false);

    const httpsCookie = buildSessionCookieHeader(token, true);
    expect(httpsCookie).toContain(`${ADMIN_SESSION_COOKIE_NAME}=`);
    expect(httpsCookie).toContain('HttpOnly');
    expect(httpsCookie).toContain('SameSite=None');
    expect(httpsCookie).toContain('Secure');
    expect(httpsCookie).toContain('Partitioned');

    const httpCookie = buildSessionCookieHeader(token, false);
    expect(httpCookie).toContain('HttpOnly');
    expect(httpCookie).toContain('SameSite=Lax');
    expect(httpCookie).not.toContain('Secure');

    const parsed = parseCookieHeader(`foo=bar; ${ADMIN_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`);
    expect(parsed[ADMIN_SESSION_COOKIE_NAME]).toBe(token);
  });
});
