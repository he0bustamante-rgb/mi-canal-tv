# INFRAESTRUCTURA Y COSTO CERO REAL — MI CANAL TV

Este documento explica con total transparencia cómo separar el **panel administrativo** (`panel/`) del **motor de transmisión FFmpeg persistente** (`engine/`), qué ofrece realmente cada capa gratuita de Google y cuáles son las opciones reales de costo cero para emitir televisión HLS 24/7 sin depender de tener el teléfono o el navegador abiertos.

---

## 1. Arquitectura separada (Panel vs. Motor FFmpeg)

| Componente | Carpeta | Función real | Dónde conviene alojarlo |
| :--- | :--- | :--- | :--- |
| **Panel Administrativo** | `panel/` | Interfaz React + Tailwind + HLS.js + Firebase Auth/Firestore. Solo envía órdenes y respalda configuración/listas/horarios. | Firebase Hosting (plan Spark gratuito) o el mismo contenedor del motor. |
| **Motor de Transmisión** | `engine/` | Proceso persistente Node.js + FFmpeg 24/7, receptor RTMP (puerto `1935`), escritura continua de `/live/index.m3u8` + `seg_XXXXXX.ts`, `/canal.m3u` y `/epg.xml`. | Equipo propio con Docker + Cloudflare Tunnel, o servidor VPS Always Free (Oracle Cloud). |

> **Regla crítica:** Firebase Storage **NO** debe usarse para distribuir segmentos `.ts` HLS (un canal a 2.5 Mbps consume ~1.1 GB por hora por espectador y agotaría cualquier cuota gratuita en minutos). Los segmentos `.ts` se escriben y sirven directamente desde el disco local (o RAM/tmpfs) del motor `engine/`.

---

## 2. Evaluación transparente de las cuotas gratuitas de Google

### A) Firebase Plan Spark (100% gratis, ideal para el Panel y respaldo de datos)
- **Firebase Authentication (Google):** gratuito para uso privado de un único administrador.
- **Cloud Firestore (plan Spark):** 50,000 lecturas / 20,000 escrituras / 1 GiB de almacenamiento al día. Más que suficiente para respaldar la configuración del canal, la lista de contenidos y los bloques horarios.
- **Firebase Hosting (plan Spark):** 10 GB almacenamiento / 360 MB/día de transferencia para servir la app estática `panel/`.

### B) Gemini API Gratuita (Google AI Studio)
- El modelo `gemini-2.5-flash` cuenta con nivel gratuito en Google AI Studio con límites de peticiones por minuto y por día (sin costo para planificar parrillas horarias ocasionales).
- El asistente es **100% opcional**: si no se configura `GEMINI_API_KEY`, el canal opera normalmente sin IA.

### C) Limitaciones concretas de Google Cloud para streaming de video 24/7
1. **Google AI Studio (Preview):** entorno pensado para desarrollo y pruebas, NO para transmisión continua 24/7 ni recepción RTMP pública en el puerto `1935` (la instancia puede suspenderse por inactividad).
2. **Google Cloud Run:**
   - Está diseñado para tráfico HTTP sin estado (no expone RTMP TCP `1935` de forma directa).
   - Su cuota gratuita está pensada para microservicios esporádicos, requiere tarjeta de facturación activa para producción y el tráfico saliente (*egress*) de video continuo genera costos rápidamente si hay espectadores conectados.
3. **Google Compute Engine `e2-micro` (Always Free):**
   - Exige cuenta de facturación (tarjeta) activa.
   - Solo incluye **1 GB/mes de tráfico saliente (egress) gratuito** desde EE. UU. (excluyendo varias regiones).
   - Un único flujo HLS a **2 Mbps** consume ~**0.9 GB por hora** (~650 GB/mes para un solo espectador 24/7), por lo que **1 GB/mes se agota en ~65 minutos**.
   - Además, `e2-micro` (0.25 vCPU sostenido / 1 GB RAM) se satura fácilmente transcodificando H.264 720p30 en tiempo real con FFmpeg.

---

## 3. Alternativas reales de COSTO CERO para el motor `engine/`

### Opción 1 (Recomendada y 100% sin tarjeta): PC/Laptop antigua, Mini-PC o Raspberry Pi en casa + Docker + Cloudflare Tunnel
- **Costo:** $0/mes (usa tu propia conexión de Internet y hardware existente).
- **Cómo funciona:**
  1. Ejecutas `docker compose up -d` dentro de `engine/`.
  2. Publicas el puerto HTTP (`8080`) con **Cloudflare Tunnel** (`cloudflared`) con HTTPS gratis para entregar `/live/index.m3u8`, `/canal.m3u`, `/epg.xml` y el panel.
  3. Para OBS Studio en tu misma red local, envías directamente a `rtmp://<IP_LOCAL>:1935/live/<clave_rtmp>` (sin abrir puertos al exterior). Si transmites desde fuera de casa, usa Tailscale/WireGuard gratis o reenvío del puerto `1935`.
- **Ventaja:** sin límites artificiales de egress de nube, disco propio para archivos MP4 subidos y control físico total.

### Opción 2 (Nube gratuita de alto ancho de banda): Oracle Cloud Always Free (ARM Ampere A1)
- **Incluye gratis:** hasta 4 OCPUs ARM + 24 GB RAM + 200 GB disco + **10 TB/mes de tráfico saliente (egress) gratuito**.
- **Nota honesta:** Oracle solicita tarjeta para verificación de identidad al crear la cuenta (aunque no cobra dentro de los recursos Always Free).
- Con 2–4 núcleos ARM y 10 TB/mes puedes ejecutar `engine/` con Docker, recibir OBS en el puerto `1935` y entregar HLS estable 24/7 a múltiples dispositivos IPTV sin pagar mensualidad.

---

## 4. Despliegue rápido independiente del motor (`engine/`)

```bash
cd engine
cp ../.env.example .env
# Edita .env y define ADMIN_API_KEY, PUBLIC_BASE_URL, RTMP_HOST y (opcional) GEMINI_API_KEY
docker compose up -d --build
```

Puertos del motor:
- `8080/tcp`: API administrativa (`/api/admin/*`), señal HLS (`/live/index.m3u8`, `/live/seg_XXXXXX.ts`), lista IPTV (`/canal.m3u`) y guía EPG (`/epg.xml`).
- `1935/tcp`: Receptor RTMP real para OBS Studio (`rtmp://<HOST>:1935/live/<CLAVE_PRIVADA>`).
