import 'dotenv/config';
import { createEngineApp } from './app.ts';

const PORT = Number(process.env.ENGINE_PORT || process.env.PORT || 8080);

async function main() {
  const { app, engine } = createEngineApp();

  const server = app.listen(PORT, '0.0.0.0', async () => {
    console.log(`MI CANAL TV Engine escuchando en http://0.0.0.0:${PORT}`);
    console.log(`Receptor RTMP configurado en puerto ${engine.rtmpPort}`);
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
