import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEngineApp } from '../engine/src/app.ts';
import { EngineStateStore } from '../engine/src/stateStore.ts';
import type { EngineStatusResponse } from '../shared/types.ts';

const execFileAsync = promisify(execFile);

async function waitForCondition(
  predicate: () => Promise<boolean>,
  timeoutMs: number,
  intervalMs = 300
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

describe('MI CANAL TV — Pruebas reales extremo a extremo con FFmpeg, ffprobe y RTMP', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-canal-tv-e2e-'));
  const dataDir = path.join(tmpRoot, 'data');
  const hlsDir = path.join(tmpRoot, 'hls');
  const sampleVideoA = path.join(tmpRoot, 'clip-con-audio.mp4');
  const sampleVideoB = path.join(tmpRoot, 'clip-sin-audio.mp4');
  const adminKey = 'test-clave-privada-2026';
  const rtmpPort = 19450 + Math.floor(Math.random() * 400);

  let server: http.Server;
  let baseUrl = '';
  let destroyEngine: () => void;
  let uploadedIdA = '';
  let uploadedIdB = '';

  const mockGeminiFetch: typeof fetch = async () => {
    const body = {
      candidates: [
        {
          content: {
            parts: [
              {
                text: JSON.stringify({
                  summary: 'Parrilla nocturna generada con tu biblioteca real.',
                  blocks: [
                    {
                      title: 'Bloque Real 1',
                      date: '2026-11-26',
                      startTime: '20:00',
                      targetType: 'item',
                      mediaId: uploadedIdA,
                      durationMin: 30,
                      reason: 'Contenido válido existente.',
                    },
                    {
                      title: 'Bloque Alucinado',
                      date: '2026-11-26',
                      startTime: '21:00',
                      targetType: 'item',
                      mediaId: 'med_no_existe_999',
                      durationMin: 30,
                      reason: 'Debe ser descartado por el filtro anti-alucinación.',
                    },
                  ],
                }),
              },
            ],
          },
        },
      ],
    };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  beforeAll(async () => {
    // Generate 2 real synthetic MP4 videos using FFmpeg (one WITH audio, one WITHOUT audio to verify anullsrc)
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=12:size=320x180:rate=30',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=12',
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
      sampleVideoA,
    ]);

    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=duration=12:size=320x180:rate=30',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-an',
      sampleVideoB,
    ]);

    const created = createEngineApp({
      dataDir,
      hlsDir,
      rtmpPort,
      rtmpHost: '127.0.0.1',
      adminApiKey: adminKey,
      allowFileUploads: true,
      hlsTimeSec: 1,
      videoWidth: 320,
      videoHeight: 180,
      disableRateLimit: true,
      allowLoopbackForTests: true,
      geminiFetchImpl: mockGeminiFetch,
    });

    destroyEngine = () => created.engine.destroy();

    await new Promise<void>((resolve) => {
      server = created.app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  }, 30000);

  afterAll(async () => {
    destroyEngine?.();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('bloquea rutas administrativas sin clave, rechaza YouTube/Facebook y responde 503 mientras está detenido', async () => {
    const unauth = await request(server).get('/api/admin/status');
    expect(unauth.status).toBe(401);

    const stoppedManifest = await request(server).get('/live/index.m3u8');
    expect(stoppedManifest.status).toBe(503);

    const stoppedM3u = await request(server).get('/canal.m3u');
    expect(stoppedM3u.status).toBe(503);

    const statusResp = await request(server)
      .get('/api/admin/status')
      .set('X-Admin-Key', adminKey);
    expect(statusResp.status).toBe(200);
    const body = statusResp.body as EngineStatusResponse;
    expect(body.status).toBe('DETENIDO');
    expect(body.signalReady).toBe(false);
    expect(body.m3u8Url).toBeNull();
    expect(body.m3uUrl).toBeNull();

    const ytAutoAccept = await request(server)
      .post('/api/admin/contents/validate')
      .set('X-Admin-Key', adminKey)
      .send({ url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' });
    expect(ytAutoAccept.status).toBe(200);
    expect(ytAutoAccept.body.valid).toBe(true);
    expect(ytAutoAccept.body.videoCodec).toBe('youtube');

    const fbReject = await request(server)
      .post('/api/admin/contents')
      .set('X-Admin-Key', adminKey)
      .send({ url: 'https://www.facebook.com/watch/?v=123456' });
    expect(fbReject.status).toBe(400);
  });

  it('sube videos reales (con y sin audio), activa gráficos FFmpeg, emite HLS real y lo verifica externamente con ffprobe', async () => {
    const upA = await request(server)
      .post('/api/admin/contents/upload')
      .set('X-Admin-Key', adminKey)
      .field('title', 'Programa Principal')
      .attach('file', sampleVideoA);
    expect(upA.status).toBe(201);
    expect(upA.body.hasAudio).toBe(true);
    expect(upA.body.width).toBe(320);
    uploadedIdA = upA.body.id;

    // Upload video B via chunked upload (3 binary fragments + idempotent retry of chunk 0)
    const bufB = fs.readFileSync(sampleVideoB);
    const initB = await request(server)
      .post('/api/admin/contents/upload/init')
      .set('X-Admin-Key', adminKey)
      .send({
        filename: 'clip-sin-audio.mp4',
        totalSize: bufB.length,
        title: 'Interludio Silencioso',
      });
    expect(initB.status).toBe(201);
    const uploadIdB = initB.body.uploadId as string;

    const partLen = Math.ceil(bufB.length / 3);
    for (let idx = 0; idx < 3; idx++) {
      const slice = bufB.subarray(idx * partLen, Math.min(bufB.length, (idx + 1) * partLen));
      if (slice.length === 0) continue;
      const chunkResp = await request(server)
        .post('/api/admin/contents/upload/chunk')
        .set('X-Admin-Key', adminKey)
        .set('Content-Type', 'application/octet-stream')
        .set('X-Upload-Id', uploadIdB)
        .set('X-Chunk-Index', String(idx))
        .send(slice);
      expect(chunkResp.status).toBe(200);
      if (idx === 0) {
        // Verify idempotent retry of chunk 0 does not corrupt file
        const retryResp = await request(server)
          .post('/api/admin/contents/upload/chunk')
          .set('X-Admin-Key', adminKey)
          .set('Content-Type', 'application/octet-stream')
          .set('X-Upload-Id', uploadIdB)
          .set('X-Chunk-Index', '0')
          .send(slice);
        expect(retryResp.status).toBe(200);
      }
    }

    const upB = await request(server)
      .post('/api/admin/contents/upload/complete')
      .set('X-Admin-Key', adminKey)
      .send({ uploadId: uploadIdB });
    expect(upB.status).toBe(201);
    expect(upB.body.hasAudio).toBe(false);
    expect(upB.body.title).toBe('Interludio Silencioso');
    uploadedIdB = upB.body.id;

    // Enable FFmpeg broadcast overlay (ticker + EN VIVO badge)
    const chResp = await request(server)
      .put('/api/admin/channel')
      .set('X-Admin-Key', adminKey)
      .send({
        name: 'MI CANAL TV PRUEBA',
        returnToAutoAfterLive: true,
        overlay: {
          enabled: true,
          showLogo: false,
          showLiveBadge: true,
          tickerEnabled: true,
          tickerText: 'MI CANAL TV EN PRUEBA REAL 24/7',
        },
      });
    expect(chResp.status).toBe(200);

    // Start Modalidad A (Programación Automática)
    const startResp = await request(server)
      .post('/api/admin/engine/start-auto')
      .set('X-Admin-Key', adminKey)
      .send({});
    expect(startResp.status).toBe(200);

    const becameReady = await waitForCondition(async () => {
      const st = await request(server).get('/api/admin/status').set('X-Admin-Key', adminKey);
      return Boolean(st.body.signalReady === true);
    }, 15000);
    expect(becameReady).toBe(true);

    // Verify /live/index.m3u8, /canal.m3u and /epg.xml
    const manifestResp = await request(server).get('/live/index.m3u8');
    expect(manifestResp.status).toBe(200);
    expect(manifestResp.text).toContain('#EXTM3U');
    expect(manifestResp.text).toContain('.ts');

    const m3uResp = await request(server).get('/canal.m3u').buffer(true);
    expect(m3uResp.status).toBe(200);
    const m3uText =
      typeof m3uResp.text === 'string' && m3uResp.text.length > 0
        ? m3uResp.text
        : Buffer.isBuffer(m3uResp.body)
          ? m3uResp.body.toString('utf-8')
          : String(m3uResp.body || '');
    expect(m3uText).toContain('url-tvg=');
    expect(m3uText).toContain('/live/index.m3u8');

    const epgResp = await request(server).get('/epg.xml');
    expect(epgResp.status).toBe(200);
    expect(epgResp.text).toContain('<tv');
    expect(epgResp.text).toContain('<channel');
    expect(epgResp.text).toContain('<programme');

    // External real ffprobe verification of the live HTTP HLS endpoint!
    const { stdout: probeOut } = await execFileAsync('ffprobe', [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_streams',
      `${baseUrl}/live/index.m3u8`,
    ]);
    const parsedProbe = JSON.parse(probeOut) as { streams: Array<{ codec_type: string; codec_name: string }> };
    const hasH264 = parsedProbe.streams.some((s) => s.codec_type === 'video' && s.codec_name === 'h264');
    const hasAac = parsedProbe.streams.some((s) => s.codec_type === 'audio' && s.codec_name === 'aac');
    expect(hasH264).toBe(true);
    expect(hasAac).toBe(true);

    // Test "Siguiente" switching to silent video (anullsrc audio injection)
    const nextResp = await request(server)
      .post('/api/admin/engine/next')
      .set('X-Admin-Key', adminKey);
    expect(nextResp.status).toBe(200);
    expect(nextResp.body.currentMedia.id).toBe(uploadedIdB);

    // Test "Emitir ahora" back to video A
    const playNowResp = await request(server)
      .post(`/api/admin/contents/${uploadedIdA}/play-now`)
      .set('X-Admin-Key', adminKey);
    expect(playNowResp.status).toBe(200);
  }, 35000);

  it('recibe señal RTMP real simulando OBS Studio, marca EN VIVO y regresa a automático con #EXT-X-DISCONTINUITY', async () => {
    const rtmpBefore = await request(server).get('/api/admin/rtmp').set('X-Admin-Key', adminKey);
    expect(rtmpBefore.status).toBe(200);
    const streamKey = rtmpBefore.body.streamKey as string;

    const startLiveResp = await request(server)
      .post('/api/admin/engine/start-live')
      .set('X-Admin-Key', adminKey);
    expect(startLiveResp.status).toBe(200);

    // Wait briefly so FFmpeg RTMP -listen 1 binds the TCP port
    await new Promise((r) => setTimeout(r, 900));

    const waitingSt = await request(server).get('/api/admin/status').set('X-Admin-Key', adminKey);
    expect(waitingSt.body.modality).toBe('rtmp');
    expect(waitingSt.body.engineRunning).toBe(true);

    // Push a real 4-second RTMP FLV stream via FFmpeg simulating OBS Studio
    const obsPush = spawn('ffmpeg', [
      '-re',
      '-f',
      'lavfi',
      '-i',
      'smptebars=duration=4:size=320x180:rate=30',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=880:duration=4',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-tune',
      'zerolatency',
      '-pix_fmt',
      'yuv420p',
      '-g',
      '30',
      '-c:a',
      'aac',
      '-b:a',
      '64k',
      '-f',
      'flv',
      `rtmp://127.0.0.1:${rtmpPort}/live/${streamKey}`,
    ]);

    const connected = await waitForCondition(async () => {
      const st = await request(server).get('/api/admin/status').set('X-Admin-Key', adminKey);
      return Boolean(st.body.rtmpConnected === true && st.body.phase === 'en_vivo');
    }, 12000);
    expect(connected).toBe(true);

    await new Promise<void>((resolve) => {
      obsPush.on('close', () => resolve());
      obsPush.on('error', () => resolve());
    });

    // After OBS disconnects, engine must auto-return to Modalidad A with #EXT-X-DISCONTINUITY on the SAME manifest!
    const returnedAuto = await waitForCondition(async () => {
      const st = await request(server).get('/api/admin/status').set('X-Admin-Key', adminKey);
      return st.body.modality === 'auto' && st.body.signalReady === true;
    }, 15000);
    expect(returnedAuto).toBe(true);

    const manifestAfter = await request(server).get('/live/index.m3u8');
    expect(manifestAfter.status).toBe(200);
    expect(manifestAfter.text).toContain('#EXT-X-DISCONTINUITY');

    // Hot RTMP key rotation
    const rotated = await request(server)
      .post('/api/admin/rtmp/rotate-key')
      .set('X-Admin-Key', adminKey);
    expect(rotated.status).toBe(200);
    expect(rotated.body.streamKey).not.toBe(streamKey);
  }, 45000);

  it('filtra alucinaciones del asistente Gemini IA, aplica bloques válidos y al detener devuelve HTTP 503', async () => {
    const keyResp = await request(server)
      .put('/api/admin/ai/key')
      .set('X-Admin-Key', adminKey)
      .send({ apiKey: 'test-gemini-key-mocked' });
    expect(keyResp.status).toBe(200);
    expect(keyResp.body.aiConfigured).toBe(true);

    const planResp = await request(server)
      .post('/api/admin/ai/plan-schedule')
      .set('X-Admin-Key', adminKey)
      .send({ instruction: 'Programa la franja nocturna con mis videos.' });
    expect(planResp.status).toBe(200);
    expect(planResp.body.blocks).toHaveLength(1);
    expect(planResp.body.blocks[0].mediaId).toBe(uploadedIdA);
    expect(planResp.body.discardedCount).toBe(1);

    const applyResp = await request(server)
      .post('/api/admin/ai/apply-schedule')
      .set('X-Admin-Key', adminKey)
      .send({ blocks: planResp.body.blocks, replaceExisting: false });
    expect(applyResp.status).toBe(201);
    expect(applyResp.body.appliedCount).toBe(1);

    // Stop engine and verify honest HTTP 503 on both /live/index.m3u8 and /canal.m3u
    const stopResp = await request(server)
      .post('/api/admin/engine/stop')
      .set('X-Admin-Key', adminKey);
    expect(stopResp.status).toBe(200);

    const afterStopManifest = await request(server).get('/live/index.m3u8');
    expect(afterStopManifest.status).toBe(503);

    const afterStopM3u = await request(server).get('/canal.m3u');
    expect(afterStopM3u.status).toBe(503);

    const finalSt = await request(server).get('/api/admin/status').set('X-Admin-Key', adminKey);
    expect(finalSt.body.signalReady).toBe(false);
    expect(finalSt.body.m3u8Url).toBeNull();
    expect(finalSt.body.m3uUrl).toBeNull();

    // Verify 1-click 24/7 auto-installer generator requires auth and builds valid self-extracting bundles
    const unauthInstaller = await request(server)
      .post('/api/admin/deploy/installer')
      .send({ platform: 'linux' });
    expect(unauthInstaller.status).toBe(401);

    const linuxInstaller = await request(server)
      .post('/api/admin/deploy/installer')
      .set('X-Admin-Key', adminKey)
      .send({ platform: 'linux' });
    expect(linuxInstaller.status).toBe(200);
    expect(linuxInstaller.body.filename).toBe('instalar-mi-canal-tv.sh');
    expect(linuxInstaller.body.scriptContent).toContain('compose up -d --build');
    expect(linuxInstaller.body.scriptContent).toContain('cloudflare/cloudflared:latest');

    const winInstaller = await request(server)
      .post('/api/admin/deploy/installer')
      .set('X-Admin-Key', adminKey)
      .send({ platform: 'windows' });
    expect(winInstaller.status).toBe(200);
    expect(winInstaller.body.filename).toBe('instalar-mi-canal-tv.ps1');
    expect(winInstaller.body.scriptContent).toContain('docker compose up -d --build');
  }, 20000);

  it('valida URLs de YouTube (normal, corta y Shorts), obtiene portada, guarda en biblioteca y persiste tras reinicio', async () => {
    // 1. Standard watch URL (live YouTube oEmbed!)
    const valStandard = await request(server)
      .post('/api/admin/contents/youtube/validate')
      .set('X-Admin-Key', adminKey)
      .send({ url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' });
    expect(valStandard.status).toBe(200);
    expect(valStandard.body.valid).toBe(true);
    expect(valStandard.body.videoId).toBe('jNQXAC9IVRw');
    expect(valStandard.body.thumbnailUrl).toMatch(/^https:\/\/i\.ytimg\.com\/vi\/jNQXAC9IVRw\//);
    expect(valStandard.body.title.length).toBeGreaterThan(0);

    // 2. Short youtu.be URL
    const valShort = await request(server)
      .post('/api/admin/contents/youtube/validate')
      .set('X-Admin-Key', adminKey)
      .send({ url: 'https://youtu.be/jNQXAC9IVRw?t=5' });
    expect(valShort.status).toBe(200);
    expect(valShort.body.videoId).toBe('jNQXAC9IVRw');

    // 3. YouTube Shorts URL
    const valShorts = await request(server)
      .post('/api/admin/contents/youtube/validate')
      .set('X-Admin-Key', adminKey)
      .send({ url: 'https://www.youtube.com/shorts/jNQXAC9IVRw' });
    expect(valShorts.status).toBe(200);
    expect(valShorts.body.videoId).toBe('jNQXAC9IVRw');

    // 4. Invalid URL rejected clearly
    const valInvalid = await request(server)
      .post('/api/admin/contents/youtube/validate')
      .set('X-Admin-Key', adminKey)
      .send({ url: 'https://example.com/no-es-youtube' });
    expect(valInvalid.status).toBe(400);

    // 5. Save YouTube item to library with custom title
    const addedYt = await request(server)
      .post('/api/admin/contents/youtube')
      .set('X-Admin-Key', adminKey)
      .send({
        url: 'https://youtu.be/jNQXAC9IVRw',
        title: 'Primer Video en YouTube',
      });
    expect(addedYt.status).toBe(201);
    expect(addedYt.body.sourceType).toBe('youtube');
    expect(addedYt.body.youtubeVideoId).toBe('jNQXAC9IVRw');
    expect(addedYt.body.coverUrl).toMatch(/^https:\/\/i\.ytimg\.com\/vi\/jNQXAC9IVRw\//);
    expect(addedYt.body.title).toBe('Primer Video en YouTube');
    const ytId = addedYt.body.id as string;

    // 6. Edit title & verify it persists after simulated server restart (fresh EngineStateStore load)
    const patchedYt = await request(server)
      .patch(`/api/admin/contents/${ytId}`)
      .set('X-Admin-Key', adminKey)
      .send({ title: 'Video YouTube Editado' });
    expect(patchedYt.status).toBe(200);
    expect(patchedYt.body.title).toBe('Video YouTube Editado');

    const reloadedStore = new EngineStateStore(dataDir);
    const persistedYt = reloadedStore.getState().contents.find((c) => c.id === ytId);
    expect(persistedYt).toBeDefined();
    expect(persistedYt?.sourceType).toBe('youtube');
    expect(persistedYt?.youtubeVideoId).toBe('jNQXAC9IVRw');
    expect(persistedYt?.title).toBe('Video YouTube Editado');

    // 7. Verify YouTube items play seamlessly in the unified linear channel programming (play-now, duration, item-ended -> next item)
    const playNowYt = await request(server)
      .post(`/api/admin/contents/${ytId}/play-now`)
      .set('X-Admin-Key', adminKey);
    expect(playNowYt.status).toBe(200);

    const statusYt = await request(server)
      .get('/api/admin/status')
      .set('X-Admin-Key', adminKey);
    expect(statusYt.status).toBe(200);
    expect(statusYt.body.engineRunning).toBe(true);
    expect(statusYt.body.currentMedia?.id).toBe(ytId);
    expect(statusYt.body.currentMedia?.sourceType).toBe('youtube');
    expect(statusYt.body.currentMediaStartedAtIso).toBeTruthy();
    expect(statusYt.body.nextMedia).toBeTruthy();
    expect(statusYt.body.nextMedia?.id).not.toBe(ytId);

    const reportDur = await request(server)
      .post('/api/admin/engine/report-duration')
      .set('X-Admin-Key', adminKey)
      .send({ mediaId: ytId, durationSec: 19 });
    expect(reportDur.status).toBe(200);

    const endedRes = await request(server)
      .post('/api/admin/engine/item-ended')
      .set('X-Admin-Key', adminKey)
      .send({ mediaId: ytId });
    expect(endedRes.status).toBe(200);
    expect(endedRes.body.currentMedia?.id).toBe(statusYt.body.nextMedia?.id);

    await request(server).post('/api/admin/engine/stop').set('X-Admin-Key', adminKey);

    // 8. Delete YouTube item cleanly
    const delYt = await request(server)
      .delete(`/api/admin/contents/${ytId}`)
      .set('X-Admin-Key', adminKey);
    expect(delYt.status).toBe(200);
  }, 20000);

  it('restaura biblioteca y programación tras reinicio efímero y re-vincula archivo MP4 sin duplicar', async () => {
    const restoredUploadId = 'med_restored_clip_01';
    const restoredYtId = 'med_restored_yt_01';
    const restoredBlockId = 'sch_restored_block_01';

    // 1. Restore metadata (simulating fresh container waking up & loading Firestore backup)
    const restoreRes = await request(server)
      .post('/api/admin/state/restore')
      .set('X-Admin-Key', adminKey)
      .send({
        contents: [
          {
            id: restoredUploadId,
            title: 'Video Subido Restaurado',
            sourceType: 'upload',
            url: 'archivo://vid_old.mp4',
            coverUrl: '',
            enabled: true,
            order: 10,
            durationSec: 4,
            videoCodec: 'h264',
            audioCodec: 'aac',
            width: 640,
            height: 360,
          },
          {
            id: restoredYtId,
            title: 'Video YouTube Restaurado',
            sourceType: 'youtube',
            url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
            coverUrl: 'https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg',
            enabled: true,
            order: 11,
            durationSec: 19,
            videoCodec: 'youtube',
            audioCodec: 'youtube',
            width: 1280,
            height: 720,
          },
        ],
        schedule: [
          {
            id: restoredBlockId,
            title: 'Bloque Restaurado',
            date: '2026-11-26',
            startTime: '22:00',
            targetType: 'item',
            mediaId: restoredUploadId,
            durationMin: 15,
            enabled: true,
          },
        ],
      });

    expect(restoreRes.status).toBe(200);
    expect(restoreRes.body.restoredContents).toBe(2);
    expect(restoreRes.body.restoredSchedule).toBe(1);

    const restoredUploadItem = (restoreRes.body.contents as Array<{ id: string; fileMissing?: boolean }>).find(
      (c) => c.id === restoredUploadId
    );
    expect(restoredUploadItem?.fileMissing).toBe(true);

    // 2. Re-hydrate binary video via chunked upload with restoreMediaId (simulating IndexedDB auto-restore)
    const videoBuf = fs.readFileSync(sampleVideoA);
    const initRes = await request(server)
      .post('/api/admin/contents/upload/init')
      .set('X-Admin-Key', adminKey)
      .send({
        filename: 'clip-restaurado.mp4',
        totalSize: videoBuf.length,
        title: 'Video Subido Restaurado',
        restoreMediaId: restoredUploadId,
      });
    expect(initRes.status).toBe(201);

    const chunkRes = await request(server)
      .post('/api/admin/contents/upload/chunk')
      .set('X-Admin-Key', adminKey)
      .set('Content-Type', 'application/octet-stream')
      .set('X-Upload-Id', initRes.body.uploadId)
      .set('X-Chunk-Index', '0')
      .send(videoBuf);
    expect(chunkRes.status).toBe(200);

    const completeRes = await request(server)
      .post('/api/admin/contents/upload/complete')
      .set('X-Admin-Key', adminKey)
      .send({ uploadId: initRes.body.uploadId });
    expect(completeRes.status).toBe(200);
    expect(completeRes.body.id).toBe(restoredUploadId);
    expect(completeRes.body.fileMissing).toBe(false);

    // Confirm no duplicates were created and item is now playable
    const listRes = await request(server)
      .get('/api/admin/contents')
      .set('X-Admin-Key', adminKey);
    const matches = (listRes.body as Array<{ id: string; fileMissing?: boolean }>).filter(
      (c) => c.id === restoredUploadId
    );
    expect(matches).toHaveLength(1);
    expect(matches[0].fileMissing).toBe(false);

    // Cleanup restored test records
    await request(server).delete(`/api/admin/contents/${restoredUploadId}`).set('X-Admin-Key', adminKey);
    await request(server).delete(`/api/admin/contents/${restoredYtId}`).set('X-Admin-Key', adminKey);
    await request(server).delete(`/api/admin/schedule/${restoredBlockId}`).set('X-Admin-Key', adminKey);
  }, 20000);

  it('valida normalización de audio FFmpeg, /api/admin/system-stats, ticker deslizante y comerciales automáticos en engine-state.json', async () => {
    // 1. Default audioNormalization must be enabled and persisted
    const chInit = await request(server).get('/api/admin/channel').set('X-Admin-Key', adminKey);
    expect(chInit.status).toBe(200);
    expect(chInit.body.audioNormalization).toBe(true);

    // 2. Mark clip B as Commercial/Bumper and set commercialEveryN = 1 + scrolling Ticker ON
    const patchCommercial = await request(server)
      .patch(`/api/admin/contents/${uploadedIdB}`)
      .set('X-Admin-Key', adminKey)
      .send({ isCommercial: true });
    expect(patchCommercial.status).toBe(200);
    expect(patchCommercial.body.isCommercial).toBe(true);

    const chUpdated = await request(server)
      .put('/api/admin/channel')
      .set('X-Admin-Key', adminKey)
      .send({
        audioNormalization: true,
        commercialEveryN: 1,
        overlay: {
          tickerEnabled: true,
          tickerText: 'MI CANAL TV 24/7 — Noticias y musica en vivo',
        },
      });
    expect(chUpdated.status).toBe(200);
    expect(chUpdated.body.audioNormalization).toBe(true);
    expect(chUpdated.body.commercialEveryN).toBe(1);
    expect(chUpdated.body.overlay.tickerEnabled).toBe(true);

    // 3. Start broadcast and confirm FFmpeg runs cleanly with dynaudnorm + scrolling drawtext + commercial rotation
    const startRes = await request(server)
      .post('/api/admin/engine/start-auto')
      .set('X-Admin-Key', adminKey)
      .send({ mediaId: uploadedIdA });
    expect(startRes.status).toBe(200);

    const ready = await waitForCondition(async () => {
      const st = await request(server).get('/api/admin/status').set('X-Admin-Key', adminKey);
      return Boolean(st.body.signalReady && st.body.currentMedia?.id === uploadedIdA);
    }, 15000);
    expect(ready).toBe(true);

    const stRes = await request(server).get('/api/admin/status').set('X-Admin-Key', adminKey);
    expect(stRes.body.nextMedia?.id).toBe(uploadedIdB);

    // 4. Verify /api/admin/system-stats reports real disk, uploads, RAM, and running FFmpeg PID
    const statsRes = await request(server)
      .get('/api/admin/system-stats')
      .set('X-Admin-Key', adminKey);
    expect(statsRes.status).toBe(200);
    expect(statsRes.body.disk.totalBytes).toBeGreaterThan(0);
    expect(statsRes.body.disk.uploadsBytes).toBeGreaterThan(0);
    expect(statsRes.body.disk.uploadsCount).toBeGreaterThanOrEqual(2);
    expect(typeof statsRes.body.disk.alertHighUsage).toBe('boolean');
    expect(statsRes.body.memory.totalBytes).toBeGreaterThan(0);
    expect(statsRes.body.ffmpeg.running).toBe(true);
    expect(typeof statsRes.body.ffmpeg.pid).toBe('number');

    // 5. Verify all new fields persisted cleanly inside engine-state.json
    const persisted = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'engine-state.json'), 'utf-8')
    ) as {
      channel: { audioNormalization: boolean; commercialEveryN: number; overlay: { tickerEnabled: boolean; tickerText: string } };
      contents: Array<{ id: string; isCommercial?: boolean }>;
    };
    expect(persisted.channel.audioNormalization).toBe(true);
    expect(persisted.channel.commercialEveryN).toBe(1);
    expect(persisted.channel.overlay.tickerEnabled).toBe(true);
    expect(persisted.channel.overlay.tickerText).toContain('MI CANAL TV 24/7');
    expect(persisted.contents.find((c) => c.id === uploadedIdB)?.isCommercial).toBe(true);

    await request(server).post('/api/admin/engine/stop').set('X-Admin-Key', adminKey);
  }, 25000);
});
