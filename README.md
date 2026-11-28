# MI CANAL TV — Motor Broadcast HLS 24/7 + Panel Multi-Rol y Multi-Canal

Plataforma profesional de emisión de televisión por Internet (HLS `/live/index.m3u8`, lista IPTV `/canal.m3u`, guía `/epg.xml` e ingesta OBS RTMP) construida con **Node.js 22**, **TypeScript**, **Express**, **React**, **Tailwind CSS** y **FFmpeg**.

---

## Características principales

- **Motor FFmpeg 24/7**: programación automática en bucle, comerciales/cortinas automáticas cada *N* videos (`1, 2, 3, 4, 5, 10`), normalización dinámica de audio (`dynaudnorm`), logotipo en pantalla y cintillo deslizante en vivo (`drawtext` recargable en caliente sin cortar la transmisión).
- **Ingesta en vivo OBS / RTMP**: recibe señal directa y retorna automáticamente a la parrilla al finalizar.
- **Sistema de 2 roles (Propietario vs. Cliente)** con cookies firmadas HMAC-SHA256 `HttpOnly` persistentes (30 días, sin expirar al cambiar entre WiFi y datos móviles), bloqueo contra fuerza bruta (`15` intentos / `15 min`), expiración automática opcional, suspensión instantánea sin perder videos y purga completa bajo demanda.
- **Monitor de salud del servidor (solo Propietario)**: lectura real de disco, RAM disponible en Linux (`/proc/meminfo`), carga CPU, estado/PID de FFmpeg y cuota opcional por canal (`CLIENT_MAX_STORAGE_MB`).
- **Listo para Multi-Canal en un solo VPS Ubuntu 24.04**: instancias totalmente aisladas por puerto HTTP, puerto RTMP, carpeta de datos y nombre de cookie (`micanaltv_session_<INSTANCE_ID>`).

---

## Instalación en Ubuntu 24.04 (Node.js 22 + FFmpeg + PM2)

```bash
sudo apt update && sudo apt install -y ffmpeg fonts-liberation curl git
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
sudo npm install -g pm2

npm install
npm run build
```

---

## Ejemplo Multi-Canal con PM2 (`ecosystem.config.cjs`)

Crea un archivo `ecosystem.config.cjs` en la raíz del proyecto para ejecutar dos o más canales independientes en el mismo VPS sin colisiones de sesiones, archivos ni puertos RTMP:

```js
module.exports = {
  apps: [
    {
      name: 'canal1',
      script: 'node',
      args: 'server.ts',
      env: {
        NODE_ENV: 'production',
        PORT: '3001',
        INSTANCE_ID: 'canal1',
        RTMP_PORT: '1935',
        RTMP_APP: 'live',
        RTMP_HOST: 'TU_IP_O_DOMINIO',
        PUBLIC_BASE_URL: 'https://canal1.tudominio.com',
        OWNER_PASSWORD: 'CAMBIA_ESTA_CLAVE_MAESTRA_1',
        SESSION_SECRET: 'CAMBIA_ESTE_SECRETO_HMAC_CANAL_1',
        DATA_DIR: '/var/lib/micanaltv/canal1/engine',
        UPLOAD_STORAGE_DIR: '/var/lib/micanaltv/canal1/uploads',
        HLS_OUTPUT_DIR: '/var/lib/micanaltv/canal1/hls',
        CLIENT_MAX_STORAGE_MB: '20480',
      },
    },
    {
      name: 'canal2',
      script: 'node',
      args: 'server.ts',
      env: {
        NODE_ENV: 'production',
        PORT: '3002',
        INSTANCE_ID: 'canal2',
        RTMP_PORT: '1936',
        RTMP_APP: 'live',
        RTMP_HOST: 'TU_IP_O_DOMINIO',
        PUBLIC_BASE_URL: 'https://canal2.tudominio.com',
        OWNER_PASSWORD: 'CAMBIA_ESTA_CLAVE_MAESTRA_2',
        SESSION_SECRET: 'CAMBIA_ESTE_SECRETO_HMAC_CANAL_2',
        DATA_DIR: '/var/lib/micanaltv/canal2/engine',
        UPLOAD_STORAGE_DIR: '/var/lib/micanaltv/canal2/uploads',
        HLS_OUTPUT_DIR: '/var/lib/micanaltv/canal2/hls',
        CLIENT_MAX_STORAGE_MB: '20480',
      },
    },
  ],
};
```

Inicia ambos canales y actívalos al reinicio del VPS:

```bash
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup
```

Apunta tu proxy inverso (Nginx / Caddy / Cloudflare Tunnel) de `canal1.tudominio.com -> http://127.0.0.1:3001` y `canal2.tudominio.com -> http://127.0.0.1:3002`, y abre en tu firewall únicamente los puertos RTMP necesarios (`1935/tcp`, `1936/tcp`) para OBS Studio.
