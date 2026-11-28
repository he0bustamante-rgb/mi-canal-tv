import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createEngineApp } from './app.ts';

const PORT = Number(process.env.PORT || process.env.ENGINE_PORT || 3000);

async function main() {
  const { app, engine } = createEngineApp({ httpPort: PORT });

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

  const server = app.listen(PORT, '0.0.0.0', async () => {
    console.log(`MI CANAL TV Engine escuchando en http://0.0.0.0:${PORT}`);
    console.log(`Receptor RTMP configurado en puerto ${engine.rtmpPort}/${engine.rtmpApp}`);
    try {
      await engine.autoResumeIfNeeded();
    } catch (err) {
      console.error('Error al reanudar estado previo del motor:', err);
    }
  });

  const shutdown = () => {
    console.log('Cerrando MI CANAL TV Engine...');
    engine.destroy();
    server.close(() => process.exit(0));
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Error fatal al iniciar el motor:', err);
  process.exit(1);
});
