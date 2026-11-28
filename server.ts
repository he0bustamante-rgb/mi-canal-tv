import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { createEngineApp } from './engine/src/app.ts';

const PORT = Number(process.env.PORT || process.env.ENGINE_PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

async function startServer() {
  const hasNamedTunnel = Boolean((process.env.CLOUDFLARE_TUNNEL_TOKEN || '').trim());
  const enablePublicTunnel =
    process.env.DISABLE_PUBLIC_TUNNEL !== 'true' &&
    (hasNamedTunnel ||
      process.env.ENABLE_PUBLIC_TUNNEL === 'true' ||
      (!IS_PROD && !process.env.PUBLIC_BASE_URL));

  const { app, engine, publicTunnel } = createEngineApp({
    httpPort: PORT,
    enablePublicTunnel,
  });

  if (IS_PROD) {
    const candidateDists = [
      path.resolve(process.cwd(), 'panel', 'dist'),
      path.resolve(process.cwd(), 'dist'),
    ];
    const distDir = candidateDists.find((d) => fs.existsSync(path.join(d, 'index.html')));
    if (distDir) {
      app.use(express.static(distDir, { index: false }));
      app.get('*', (req, res, next) => {
        if (
          req.path.startsWith('/api/') ||
          req.path.startsWith('/live/') ||
          req.path === '/canal.m3u' ||
          req.path === '/epg.xml'
        ) {
          next();
          return;
        }
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const server = app.listen(PORT, '0.0.0.0', async () => {
    console.log(`MI CANAL TV ejecutándose en http://0.0.0.0:${PORT}`);
    try {
      await engine.autoResumeIfNeeded();
    } catch (err) {
      console.error('Error al reanudar el motor:', err);
    }
  });

  const shutdown = () => {
    publicTunnel?.destroy();
    engine.destroy();
    server.close(() => process.exit(0));
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

startServer().catch((err) => {
  console.error('Error iniciando servidor:', err);
  process.exit(1);
});
