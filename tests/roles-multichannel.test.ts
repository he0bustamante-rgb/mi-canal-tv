import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEngineApp } from '../engine/src/app.ts';
import type { EngineStatusResponse } from '../shared/types.ts';

const execFileAsync = promisify(execFile);

function extractCookiePair(setCookieHeader: string | string[] | undefined, cookieName: string): string {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  for (const item of list) {
    if (item.startsWith(`${cookieName}=`)) {
      return item.split(';')[0];
    }
  }
  return '';
}

describe('MI CANAL TV — Sistema de 2 Roles, Cuotas, Ticker, Purga y Multi-Canal', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-canal-tv-roles-'));
  const sampleMp4 = path.join(tmpRoot, 'clip.mp4');
  const largeMp4 = path.join(tmpRoot, 'large-clip.mp4');

  const cleanupCallbacks: (() => void)[] = [];

  beforeAll(async () => {
    // Generate small real MP4 (~120 KB) and slightly larger MP4 (~1.4 MB for quota test)
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=3:size=320x180:rate=24',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=3',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '64k',
      sampleMp4,
    ]);

    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=duration=4:size=640x360:rate=25',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=520:duration=4',
      '-vf',
      'noise=alls=30:allf=t+u',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-b:v',
      '3000k',
      '-minrate',
      '3000k',
      '-maxrate',
      '3000k',
      '-bufsize',
      '3000k',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      largeMp4,
    ]);
  }, 60_000);

  afterAll(() => {
    for (const fn of cleanupCallbacks) {
      try {
        fn();
      } catch {
        // ignore cleanup errors
      }
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('1. Autentica Propietario y Cliente con cookies HttpOnly por instancia y bloquea 403 al Cliente en rutas/campos de Propietario', async () => {
    const dir = path.join(tmpRoot, 'case1');
    const instance = createEngineApp({
      dataDir: path.join(dir, 'data'),
      hlsDir: path.join(dir, 'hls'),
      adminApiKey: 'owner-master-key-123',
      httpPort: 3101,
      instanceId: 'canal_a',
      rtmpPort: 19601,
      rtmpApp: 'live',
      allowFileUploads: true,
    });
    cleanupCallbacks.push(() => instance.engine.destroy());

    // Owner login
    const ownerLogin = await request(instance.app)
      .post('/api/auth/login')
      .send({ role: 'owner', password: 'owner-master-key-123' })
      .expect(200);

    expect(ownerLogin.body.ok).toBe(true);
    expect(ownerLogin.body.role).toBe('owner');
    const ownerSetCookies = ownerLogin.headers['set-cookie'] as unknown as string[];
    expect(ownerSetCookies.some((c) => c.startsWith('micanaltv_session_canal_a='))).toBe(true);
    expect(ownerSetCookies.some((c) => c.includes('HttpOnly'))).toBe(true);
    const ownerCookie = extractCookiePair(ownerSetCookies, 'micanaltv_session_canal_a');

    // Verify /api/auth/me as Owner
    const ownerMe = await request(instance.app)
      .get('/api/auth/me')
      .set('Cookie', ownerCookie)
      .expect(200);
    expect(ownerMe.body.authenticated).toBe(true);
    expect(ownerMe.body.role).toBe('owner');

    // Owner creates Client credentials (auto-enabled on first creation)
    const createClient = await request(instance.app)
      .put('/api/admin/client-access')
      .set('Cookie', ownerCookie)
      .set('X-Requested-With', 'MiCanalTV-Panel')
      .send({
        username: 'cliente_norte',
        password: 'clave-cliente-segura',
      })
      .expect(200);

    expect(createClient.body.clientAccess.configured).toBe(true);
    expect(createClient.body.clientAccess.enabled).toBe(true);
    expect(createClient.body.clientAccess.username).toBe('cliente_norte');
    // Password hash/salt must NEVER be returned
    expect(JSON.stringify(createClient.body)).not.toContain('passwordHash');
    expect(JSON.stringify(createClient.body)).not.toContain('passwordSalt');

    // /api/auth/mode reports clientEnabled: true
    const modeRes = await request(instance.app).get('/api/auth/mode').expect(200);
    expect(modeRes.body.clientEnabled).toBe(true);

    // Client login
    const clientLogin = await request(instance.app)
      .post('/api/auth/login')
      .send({ role: 'client', username: 'cliente_norte', password: 'clave-cliente-segura' })
      .expect(200);

    expect(clientLogin.body.ok).toBe(true);
    expect(clientLogin.body.role).toBe('client');
    expect(clientLogin.body.username).toBe('cliente_norte');
    const clientCookie = extractCookiePair(
      clientLogin.headers['set-cookie'] as unknown as string[],
      'micanaltv_session_canal_a'
    );
    expect(clientCookie).toContain('micanaltv_session_canal_a=');

    // Client /api/auth/me
    const clientMe = await request(instance.app)
      .get('/api/auth/me')
      .set('Cookie', clientCookie)
      .expect(200);
    expect(clientMe.body.authenticated).toBe(true);
    expect(clientMe.body.role).toBe('client');
    expect(clientMe.body.username).toBe('cliente_norte');

    // Client MUST receive 403 on all owner-only endpoints
    await request(instance.app).get('/api/admin/system-stats').set('Cookie', clientCookie).expect(403);
    await request(instance.app).get('/api/admin/client-access').set('Cookie', clientCookie).expect(403);
    await request(instance.app)
      .put('/api/admin/client-access')
      .set('Cookie', clientCookie)
      .set('X-Requested-With', 'MiCanalTV-Panel')
      .send({ username: 'hack', password: 'hackpassword' })
      .expect(403);
    await request(instance.app).get('/api/admin/backup').set('Cookie', clientCookie).expect(403);
    await request(instance.app)
      .post('/api/admin/sessions/revoke-all')
      .set('Cookie', clientCookie)
      .set('X-Requested-With', 'MiCanalTV-Panel')
      .send({ scope: 'all' })
      .expect(403);
    await request(instance.app)
      .post('/api/admin/ai/plan-schedule')
      .set('Cookie', clientCookie)
      .set('X-Requested-With', 'MiCanalTV-Panel')
      .send({ prompt: 'Organiza hoy' })
      .expect(403);
    await request(instance.app)
      .post('/api/admin/deploy/installer')
      .set('Cookie', clientCookie)
      .set('X-Requested-With', 'MiCanalTV-Panel')
      .send({ platform: 'linux' })
      .expect(403);

    // Client MUST receive 403 if attempting to modify forbidden technical channel fields
    await request(instance.app)
      .put('/api/admin/channel')
      .set('Cookie', clientCookie)
      .set('X-Requested-With', 'MiCanalTV-Panel')
      .send({ audioNormalizationEnabled: false })
      .expect(403);
    await request(instance.app)
      .put('/api/admin/channel')
      .set('Cookie', clientCookie)
      .set('X-Requested-With', 'MiCanalTV-Panel')
      .send({ videoBitrateKbps: 9999 })
      .expect(403);

    // Client CAN update non-technical channel identity fields
    const okChannelUpdate = await request(instance.app)
      .put('/api/admin/channel')
      .set('Cookie', clientCookie)
      .set('X-Requested-With', 'MiCanalTV-Panel')
      .send({ name: 'TV Norte HD' })
      .expect(200);
    expect(okChannelUpdate.body.name).toBe('TV Norte HD');

    // Status and Events are sanitized for client
    const clientStatus = await request(instance.app)
      .get('/api/admin/status')
      .set('Cookie', clientCookie)
      .expect(200);
    const statusBody = clientStatus.body as EngineStatusResponse;
    expect(statusBody.role).toBe('client');
    expect(statusBody.aiConfigured).toBe(false);
    expect(statusBody.cookieName).toBeUndefined();
    expect(statusBody.instanceId).toBeUndefined();

    const clientEvents = await request(instance.app)
      .get('/api/admin/events')
      .set('Cookie', clientCookie)
      .expect(200);
    const categories = (clientEvents.body as { category: string }[]).map((e) => e.category);
    expect(categories).not.toContain('security');
    expect(categories).not.toContain('ai');
  });

  it('2. Suspender cliente cierra sus sesiones al instante (401), detiene FFmpeg y conserva intactos sus videos y programación', async () => {
    const dir = path.join(tmpRoot, 'case2');
    const instance = createEngineApp({
      dataDir: path.join(dir, 'data'),
      hlsDir: path.join(dir, 'hls'),
      adminApiKey: 'owner-key-2',
      httpPort: 3102,
      instanceId: 'canal_b',
      rtmpPort: 19602,
      allowFileUploads: true,
    });
    cleanupCallbacks.push(() => instance.engine.destroy());

    // Create client
    await request(instance.app)
      .put('/api/admin/client-access')
      .set('X-Engine-Secret', 'owner-key-2')
      .send({ username: 'cliente_mensual', password: 'password-mensual' })
      .expect(200);

    // Client logs in
    const clientLogin = await request(instance.app)
      .post('/api/auth/login')
      .send({ role: 'client', username: 'cliente_mensual', password: 'password-mensual' })
      .expect(200);
    const clientCookie = extractCookiePair(
      clientLogin.headers['set-cookie'] as unknown as string[],
      'micanaltv_session_canal_b'
    );

    // Client uploads a real MP4 and creates a schedule block
    const uploadRes = await request(instance.app)
      .post('/api/admin/contents/upload')
      .set('Cookie', clientCookie)
      .set('X-Requested-With', 'MiCanalTV-Panel')
      .field('title', 'Video Comercial Cliente')
      .field('isBumper', 'true')
      .attach('file', sampleMp4)
      .expect(201);
    const uploadedItem = uploadRes.body;
    expect(uploadedItem.isBumper).toBe(true);
    expect(uploadedItem.isCommercial).toBe(true);
    expect(fs.existsSync(uploadedItem.filePath)).toBe(true);

    await request(instance.app)
      .post('/api/admin/schedule')
      .set('Cookie', clientCookie)
      .set('X-Requested-With', 'MiCanalTV-Panel')
      .send({
        title: 'Bloque Estelar',
        date: '2026-12-01',
        startTime: '20:00',
        targetType: 'item',
        mediaId: uploadedItem.id,
      })
      .expect(201);

    // Start broadcast
    await request(instance.app)
      .post('/api/admin/engine/start-auto')
      .set('Cookie', clientCookie)
      .set('X-Requested-With', 'MiCanalTV-Panel')
      .expect(200);

    // Owner suspends client
    const suspendRes = await request(instance.app)
      .post('/api/admin/client-access/toggle')
      .set('X-Engine-Secret', 'owner-key-2')
      .send({ enabled: false })
      .expect(200);
    expect(suspendRes.body.clientAccess.enabled).toBe(false);
    expect(suspendRes.body.broadcastStopped).toBe(true);

    // Open client session MUST immediately fail with 401
    await request(instance.app).get('/api/admin/status').set('Cookie', clientCookie).expect(401);

    // Engine MUST be stopped, while videos & schedule remain intact
    const ownerStatus = await request(instance.app)
      .get('/api/admin/status')
      .set('X-Engine-Secret', 'owner-key-2')
      .expect(200);
    expect(ownerStatus.body.engineRunning).toBe(false);
    expect(ownerStatus.body.enabledCount).toBe(1);
    expect(fs.existsSync(uploadedItem.filePath)).toBe(true);

    const scheduleAfterSuspend = await request(instance.app)
      .get('/api/admin/schedule')
      .set('X-Engine-Secret', 'owner-key-2')
      .expect(200);
    expect(scheduleAfterSuspend.body.length).toBe(1);

    // Re-enabling client lets them log in again and see their preserved content
    await request(instance.app)
      .post('/api/admin/client-access/toggle')
      .set('X-Engine-Secret', 'owner-key-2')
      .send({ enabled: true })
      .expect(200);

    const reLogin = await request(instance.app)
      .post('/api/auth/login')
      .send({ role: 'client', username: 'cliente_mensual', password: 'password-mensual' })
      .expect(200);
    expect(reLogin.body.ok).toBe(true);
  });

  it('3. Vencimiento sin purga solo suspende; vencimiento con purga y purga manual borran archivos físicos, rotan RTMP y limpian credenciales', async () => {
    const dir = path.join(tmpRoot, 'case3');
    const instance = createEngineApp({
      dataDir: path.join(dir, 'data'),
      hlsDir: path.join(dir, 'hls'),
      adminApiKey: 'owner-key-3',
      httpPort: 3103,
      instanceId: 'canal_c',
      rtmpPort: 19603,
      allowFileUploads: true,
    });
    cleanupCallbacks.push(() => instance.engine.destroy());

    // Upload a file first as owner
    const up1 = await request(instance.app)
      .post('/api/admin/contents/upload')
      .set('X-Engine-Secret', 'owner-key-3')
      .field('title', 'Video Demo 1')
      .attach('file', sampleMp4)
      .expect(201);
    const filePath1 = up1.body.filePath as string;
    expect(fs.existsSync(filePath1)).toBe(true);

    const rtmpBefore = await request(instance.app)
      .get('/api/admin/rtmp')
      .set('X-Engine-Secret', 'owner-key-3')
      .expect(200);
    const oldStreamKey = rtmpBefore.body.streamKey as string;

    // 3A) Expired client with purgeOnExpire: false -> suspends WITHOUT deleting files
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    await request(instance.app)
      .put('/api/admin/client-access')
      .set('X-Engine-Secret', 'owner-key-3')
      .send({
        username: 'demo_sin_purga',
        password: 'password-demo-1',
        expiresAt: pastIso,
        purgeOnExpire: false,
      })
      .expect(200);

    // Client login fails because it is expired (triggers expiration enforcement)
    await request(instance.app)
      .post('/api/auth/login')
      .send({ role: 'client', username: 'demo_sin_purga', password: 'password-demo-1' })
      .expect(403);

    // File and contents are preserved!
    expect(fs.existsSync(filePath1)).toBe(true);
    const contentsAfterSoftExpire = await request(instance.app)
      .get('/api/admin/contents')
      .set('X-Engine-Secret', 'owner-key-3')
      .expect(200);
    expect(contentsAfterSoftExpire.body.length).toBe(1);

    // 3B) Expired client with purgeOnExpire: true -> auto-purges physical files, contents, RTMP key & client credentials
    await request(instance.app)
      .put('/api/admin/client-access')
      .set('X-Engine-Secret', 'owner-key-3')
      .send({
        username: 'demo_con_purga',
        password: 'password-demo-2',
        expiresAt: pastIso,
        purgeOnExpire: true,
      })
      .expect(200);
    await request(instance.app)
      .post('/api/admin/client-access/toggle')
      .set('X-Engine-Secret', 'owner-key-3')
      .send({ enabled: true })
      .expect(200);

    // Trigger check via /api/auth/mode
    await request(instance.app).get('/api/auth/mode').expect(200);

    expect(fs.existsSync(filePath1)).toBe(false);
    const afterAutoPurgeContents = await request(instance.app)
      .get('/api/admin/contents')
      .set('X-Engine-Secret', 'owner-key-3')
      .expect(200);
    expect(afterAutoPurgeContents.body.length).toBe(0);

    const rtmpAfterAuto = await request(instance.app)
      .get('/api/admin/rtmp')
      .set('X-Engine-Secret', 'owner-key-3')
      .expect(200);
    expect(rtmpAfterAuto.body.streamKey).not.toBe(oldStreamKey);

    // 3C) Manual Owner purge endpoint
    const up2 = await request(instance.app)
      .post('/api/admin/contents/upload')
      .set('X-Engine-Secret', 'owner-key-3')
      .field('title', 'Video Para Purga Manual')
      .attach('file', sampleMp4)
      .expect(201);
    const filePath2 = up2.body.filePath as string;
    expect(fs.existsSync(filePath2)).toBe(true);

    await request(instance.app)
      .put('/api/admin/client-access')
      .set('X-Engine-Secret', 'owner-key-3')
      .send({ username: 'cliente_manual', password: 'password-manual-3' })
      .expect(200);

    const manualPurge = await request(instance.app)
      .post('/api/admin/client-access/purge')
      .set('X-Engine-Secret', 'owner-key-3')
      .expect(200);
    expect(manualPurge.body.purged).toBe(true);
    expect(manualPurge.body.clientAccess).toBeNull();
    expect(fs.existsSync(filePath2)).toBe(false);
  });

  it('4. Revocar sesiones invalida cookies sin detener el motor y /api/admin/backup omite todos los secretos', async () => {
    const dir = path.join(tmpRoot, 'case4');
    const instance = createEngineApp({
      dataDir: path.join(dir, 'data'),
      hlsDir: path.join(dir, 'hls'),
      adminApiKey: 'owner-key-4',
      httpPort: 3104,
      instanceId: 'canal_d',
      rtmpPort: 19604,
      allowFileUploads: true,
    });
    cleanupCallbacks.push(() => instance.engine.destroy());

    // Owner & client login
    const ownerLogin = await request(instance.app)
      .post('/api/auth/login')
      .send({ role: 'owner', password: 'owner-key-4' })
      .expect(200);
    const ownerCookie = extractCookiePair(
      ownerLogin.headers['set-cookie'] as unknown as string[],
      'micanaltv_session_canal_d'
    );

    await request(instance.app)
      .put('/api/admin/client-access')
      .set('Cookie', ownerCookie)
      .set('X-Requested-With', 'MiCanalTV-Panel')
      .send({ username: 'cliente_revocar', password: 'password-revocar' })
      .expect(200);

    const clientLogin = await request(instance.app)
      .post('/api/auth/login')
      .send({ role: 'client', username: 'cliente_revocar', password: 'password-revocar' })
      .expect(200);
    const clientCookie = extractCookiePair(
      clientLogin.headers['set-cookie'] as unknown as string[],
      'micanaltv_session_canal_d'
    );

    // Upload a video and start engine
    await request(instance.app)
      .post('/api/admin/contents/upload')
      .set('Cookie', ownerCookie)
      .set('X-Requested-With', 'MiCanalTV-Panel')
      .field('title', 'Video En Emision')
      .attach('file', sampleMp4)
      .expect(201);

    await request(instance.app)
      .post('/api/admin/engine/start-auto')
      .set('Cookie', ownerCookie)
      .set('X-Requested-With', 'MiCanalTV-Panel')
      .expect(200);

    // Revoke client sessions ONLY -> client gets 401, owner still valid, engine STILL running
    await request(instance.app)
      .post('/api/admin/sessions/revoke-all')
      .set('Cookie', ownerCookie)
      .set('X-Requested-With', 'MiCanalTV-Panel')
      .send({ scope: 'client' })
      .expect(200);

    await request(instance.app).get('/api/admin/status').set('Cookie', clientCookie).expect(401);
    const ownerStillOk = await request(instance.app)
      .get('/api/admin/status')
      .set('Cookie', ownerCookie)
      .expect(200);
    expect(ownerStillOk.body.engineRunning).toBe(true);

    // Download JSON backup -> must include channel/contents/schedule and ZERO secrets
    const backupRes = await request(instance.app)
      .get('/api/admin/backup')
      .set('Cookie', ownerCookie)
      .expect(200);
    const backupJson = JSON.stringify(backupRes.body);
    expect(backupRes.body.channel).toBeDefined();
    expect(backupRes.body.contents.length).toBe(1);
    expect(backupJson).not.toContain('rtmpStreamKey');
    expect(backupJson).not.toContain('passwordHash');
    expect(backupJson).not.toContain('passwordSalt');
    expect(backupJson).not.toContain('sessionSigningKey');
    expect(backupJson).not.toContain('runtimeGeminiKey');
    expect(backupJson).not.toContain('claimedAdminHash');
    expect(backupJson).not.toContain('owner-key-4');

    // Revoke ALL sessions -> owner cookie gets 401, engine STILL running
    await request(instance.app)
      .post('/api/admin/sessions/revoke-all')
      .set('Cookie', ownerCookie)
      .set('X-Requested-With', 'MiCanalTV-Panel')
      .send({ scope: 'all' })
      .expect(200);

    await request(instance.app).get('/api/admin/status').set('Cookie', ownerCookie).expect(401);
    const statusViaHeader = await request(instance.app)
      .get('/api/admin/status')
      .set('X-Engine-Secret', 'owner-key-4')
      .expect(200);
    expect(statusViaHeader.body.engineRunning).toBe(true);
  });

  it('5. PUT /api/admin/ticker escribe ticker.txt atómicamente, system-stats expone métricas reales y CLIENT_MAX_STORAGE_MB responde HTTP 413', async () => {
    const dir = path.join(tmpRoot, 'case5');
    const uploadsDir = path.join(dir, 'custom-uploads');
    const instance = createEngineApp({
      dataDir: path.join(dir, 'data'),
      uploadsDir,
      hlsDir: path.join(dir, 'hls'),
      adminApiKey: 'owner-key-5',
      httpPort: 3105,
      instanceId: 'canal_e',
      rtmpPort: 19605,
      allowFileUploads: true,
      clientMaxStorageMb: 1, // 1 MB strict quota
    });
    cleanupCallbacks.push(() => instance.engine.destroy());

    // Live ticker update writes ticker.txt atomically
    const tickerRes = await request(instance.app)
      .put('/api/admin/ticker')
      .set('X-Engine-Secret', 'owner-key-5')
      .send({
        tickerEnabled: true,
        tickerText: 'ÚLTIMA HORA — Señal 24/7 en vivo',
      })
      .expect(200);

    expect(tickerRes.body.overlay.tickerEnabled).toBe(true);
    expect(tickerRes.body.overlay.tickerText).toContain('ÚLTIMA HORA');
    const tickerFilePath = path.join(dir, 'data', 'ticker.txt');
    expect(fs.existsSync(tickerFilePath)).toBe(true);
    expect(fs.readFileSync(tickerFilePath, 'utf8')).toContain('ÚLTIMA HORA');

    // System stats returns real disk, RAM, CPU, FFmpeg & quota metrics
    const statsRes = await request(instance.app)
      .get('/api/admin/system-stats')
      .set('X-Engine-Secret', 'owner-key-5')
      .expect(200);
    expect(statsRes.body.disk.totalBytes).toBeGreaterThan(0);
    expect(typeof statsRes.body.disk.diskWarning).toBe('boolean');
    expect(statsRes.body.memory.totalBytes).toBeGreaterThan(0);
    expect(Array.isArray(statsRes.body.cpu.loadAvg)).toBe(true);
    expect(statsRes.body.disk.quotaMaxBytes).toBe(1024 * 1024);
    expect(statsRes.body.disk.uploadsDir).toBe(path.resolve(uploadsDir));

    // Small file fits inside 1 MB quota
    await request(instance.app)
      .post('/api/admin/contents/upload')
      .set('X-Engine-Secret', 'owner-key-5')
      .field('title', 'Clip Pequeño')
      .attach('file', sampleMp4)
      .expect(201);

    const filesBeforeRejected = fs.readdirSync(uploadsDir).length;

    // Large file (~1.4 MB) exceeds 1 MB quota -> HTTP 413 & no stray file left on disk
    const overQuota = await request(instance.app)
      .post('/api/admin/contents/upload')
      .set('X-Engine-Secret', 'owner-key-5')
      .field('title', 'Clip Excede Cuota')
      .attach('file', largeMp4);
    expect(overQuota.status).toBe(413);
    expect(overQuota.body.error).toMatch(/cuota|espacio/i);
    expect(fs.readdirSync(uploadsDir).length).toBe(filesBeforeRejected);
  });

  it('6. Dos instancias multi-canal aisladas usan cookies, puertos RTMP, RTMP_APP y datos independientes sin colisión', async () => {
    const dir1 = path.join(tmpRoot, 'multi-1');
    const dir2 = path.join(tmpRoot, 'multi-2');

    const ch1 = createEngineApp({
      dataDir: path.join(dir1, 'data'),
      hlsDir: path.join(dir1, 'hls'),
      adminApiKey: 'secret-canal-1',
      httpPort: 3001,
      instanceId: '3001',
      rtmpPort: 1935,
      rtmpApp: 'live',
      rtmpHost: 'tv1.ejemplo.com',
    });
    const ch2 = createEngineApp({
      dataDir: path.join(dir2, 'data'),
      hlsDir: path.join(dir2, 'hls'),
      adminApiKey: 'secret-canal-2',
      httpPort: 3002,
      instanceId: '3002',
      rtmpPort: 1936,
      rtmpApp: 'canal2',
      rtmpHost: 'tv2.ejemplo.com',
    });
    cleanupCallbacks.push(() => ch1.engine.destroy());
    cleanupCallbacks.push(() => ch2.engine.destroy());

    const login1 = await request(ch1.app)
      .post('/api/auth/login')
      .send({ role: 'owner', password: 'secret-canal-1' })
      .expect(200);
    const login2 = await request(ch2.app)
      .post('/api/auth/login')
      .send({ role: 'owner', password: 'secret-canal-2' })
      .expect(200);

    const cookie1 = extractCookiePair(
      login1.headers['set-cookie'] as unknown as string[],
      'micanaltv_session_3001'
    );
    const cookie2 = extractCookiePair(
      login2.headers['set-cookie'] as unknown as string[],
      'micanaltv_session_3002'
    );
    expect(cookie1).toContain('micanaltv_session_3001=');
    expect(cookie2).toContain('micanaltv_session_3002=');

    // Cookie from instance 1 MUST NOT work on instance 2 and vice versa
    await request(ch2.app).get('/api/admin/status').set('Cookie', cookie1).expect(401);
    await request(ch1.app).get('/api/admin/status').set('Cookie', cookie2).expect(401);

    // Rename channel 1 only; channel 2 must remain isolated
    await request(ch1.app)
      .put('/api/admin/channel')
      .set('Cookie', cookie1)
      .set('X-Requested-With', 'MiCanalTV-Panel')
      .send({ name: 'CANAL UNO HD' })
      .expect(200);

    const status1 = await request(ch1.app).get('/api/admin/status').set('Cookie', cookie1).expect(200);
    const status2 = await request(ch2.app).get('/api/admin/status').set('Cookie', cookie2).expect(200);
    expect(status1.body.channel.name).toBe('CANAL UNO HD');
    expect(status2.body.channel.name).not.toBe('CANAL UNO HD');

    // Distinct RTMP ports & RTMP_APP paths
    const rtmp1 = await request(ch1.app).get('/api/admin/rtmp').set('Cookie', cookie1).expect(200);
    const rtmp2 = await request(ch2.app).get('/api/admin/rtmp').set('Cookie', cookie2).expect(200);
    expect(rtmp1.body.rtmpServerUrl).toBe('rtmp://tv1.ejemplo.com:1935/live');
    expect(rtmp2.body.rtmpServerUrl).toBe('rtmp://tv2.ejemplo.com:1936/canal2');
    expect(rtmp1.body.rtmpApp).toBe('live');
    expect(rtmp2.body.rtmpApp).toBe('canal2');
  });

  it('7. Resuelve la URL pública RTMP desde X-Forwarded-Host / PUBLIC_HOST y nunca devuelve 127.0.0.1 ni localhost', async () => {
    const prevRtmpHost = process.env.RTMP_HOST;
    const prevPublicHost = process.env.PUBLIC_HOST;
    const prevPublicBaseUrl = process.env.PUBLIC_BASE_URL;
    const prevAppUrl = process.env.APP_URL;

    try {
      process.env.RTMP_HOST = '127.0.0.1';
      delete process.env.PUBLIC_HOST;
      delete process.env.PUBLIC_BASE_URL;
      delete process.env.APP_URL;

      const root = path.join(tmpRoot, 'rtmp-host');
      const { app, engine } = createEngineApp({
        dataDir: path.join(root, 'data'),
        hlsDir: path.join(root, 'hls'),
        adminApiKey: 'rtmp-host-secret-123',
        enablePublicTunnel: false,
        httpPort: 3099,
        instanceId: '3099',
        rtmpPort: 1935,
        rtmpApp: 'live',
      });
      cleanupCallbacks.push(() => engine.destroy());

      // Behind Caddy reverse proxy with X-Forwarded-Host
      const viaCaddy = await request(app)
        .get('/api/admin/rtmp')
        .set('X-Admin-Key', 'rtmp-host-secret-123')
        .set('X-Forwarded-Host', '185-189-1-0.sslip.io')
        .expect(200);
      expect(viaCaddy.body.rtmpServerUrl).toBe('rtmp://185-189-1-0.sslip.io:1935/live');
      expect(viaCaddy.body.fullPushUrl).toBe(
        `rtmp://185-189-1-0.sslip.io:1935/live/${viaCaddy.body.streamKey}`
      );

      // Direct IP via Host header with port
      const viaDirectIp = await request(app)
        .get('/api/admin/rtmp')
        .set('X-Admin-Key', 'rtmp-host-secret-123')
        .set('Host', '185.189.1.0:3000')
        .expect(200);
      expect(viaDirectIp.body.rtmpServerUrl).toBe('rtmp://185.189.1.0:1935/live');

      // Explicit PUBLIC_HOST overrides Host/X-Forwarded-Host and works on rotate-key
      process.env.PUBLIC_HOST = '185.189.1.0';
      const viaPublicHost = await request(app)
        .post('/api/admin/rtmp/rotate-key')
        .set('X-Admin-Key', 'rtmp-host-secret-123')
        .set('X-Forwarded-Host', '185-189-1-0.sslip.io')
        .expect(200);
      expect(viaPublicHost.body.rtmpServerUrl).toBe('rtmp://185.189.1.0:1935/live');

      // Pure localhost request must never expose 127.0.0.1 or localhost
      delete process.env.PUBLIC_HOST;
      const viaLocalhost = await request(app)
        .get('/api/admin/rtmp')
        .set('X-Admin-Key', 'rtmp-host-secret-123')
        .set('Host', 'localhost:3000')
        .expect(200);
      expect(viaLocalhost.body.rtmpServerUrl).not.toContain('127.0.0.1');
      expect(viaLocalhost.body.rtmpServerUrl).not.toContain('localhost');
    } finally {
      if (prevRtmpHost === undefined) delete process.env.RTMP_HOST;
      else process.env.RTMP_HOST = prevRtmpHost;
      if (prevPublicHost === undefined) delete process.env.PUBLIC_HOST;
      else process.env.PUBLIC_HOST = prevPublicHost;
      if (prevPublicBaseUrl === undefined) delete process.env.PUBLIC_BASE_URL;
      else process.env.PUBLIC_BASE_URL = prevPublicBaseUrl;
      if (prevAppUrl === undefined) delete process.env.APP_URL;
      else process.env.APP_URL = prevAppUrl;
    }
  });
});
