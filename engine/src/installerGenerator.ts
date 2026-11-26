import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type InstallerPlatform = 'linux' | 'windows';

export interface GenerateInstallerOptions {
  platform: InstallerPlatform;
  panelOrigin: string;
  cloudflareToken?: string;
  customDomain?: string;
}

export interface GeneratedInstaller {
  filename: string;
  adminKey: string;
  runCommand: string;
  scriptContent: string;
}

function buildEngineTarBase64(): Promise<string> {
  return (async () => {
    const projectRoot = process.cwd();
    const tmpStage = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-canal-tv-bundle-'));
    const archivePath = path.join(tmpStage, 'bundle.tar.gz');
    const stageRoot = path.join(tmpStage, 'src');

    try {
      fs.mkdirSync(path.join(stageRoot, 'engine', 'src'), { recursive: true });
      fs.mkdirSync(path.join(stageRoot, 'shared'), { recursive: true });

      // Copy ONLY strictly whitelisted engine & shared files (never .env, data/, or secrets)
      fs.copyFileSync(
        path.join(projectRoot, 'engine', 'package.json'),
        path.join(stageRoot, 'package.json')
      );
      fs.copyFileSync(
        path.join(projectRoot, 'engine', 'Dockerfile'),
        path.join(stageRoot, 'engine', 'Dockerfile')
      );
      fs.copyFileSync(
        path.join(projectRoot, 'shared', 'types.ts'),
        path.join(stageRoot, 'shared', 'types.ts')
      );

      const engineSrcDir = path.join(projectRoot, 'engine', 'src');
      for (const entry of fs.readdirSync(engineSrcDir)) {
        if (entry.endsWith('.ts')) {
          fs.copyFileSync(
            path.join(engineSrcDir, entry),
            path.join(stageRoot, 'engine', 'src', entry)
          );
        }
      }

      await execFileAsync('tar', ['-czf', archivePath, '-C', stageRoot, '.']);
      return fs.readFileSync(archivePath).toString('base64');
    } finally {
      fs.rmSync(tmpStage, { recursive: true, force: true });
    }
  })();
}

function buildComposeYaml(hasCloudflareToken: boolean): string {
  const tunnelCommand = hasCloudflareToken
    ? 'tunnel --no-autoupdate run --token ${CLOUDFLARE_TUNNEL_TOKEN}'
    : 'tunnel --no-autoupdate --url http://mi-canal-tv-engine:8080';

  return `services:
  mi-canal-tv-engine:
    build:
      context: .
      dockerfile: engine/Dockerfile
    container_name: mi-canal-tv-engine
    restart: unless-stopped
    ports:
      - "8080:8080"
      - "1935:1935"
    environment:
      - ENGINE_PORT=8080
      - RTMP_PORT=1935
      - ADMIN_API_KEY=\${ADMIN_API_KEY}
      - PUBLIC_BASE_URL=\${PUBLIC_BASE_URL:-http://localhost:8080}
      - PANEL_ORIGIN=\${PANEL_ORIGIN:-}
      - ALLOW_FILE_UPLOADS=true
      - MAX_UPLOAD_MB=500
      - ENGINE_DATA_DIR=/app/data/engine
      - HLS_OUTPUT_DIR=/app/data/hls
    volumes:
      - engine_data:/app/data/engine
      - hls_live:/app/data/hls

  mi-canal-tv-tunnel:
    image: cloudflare/cloudflared:latest
    container_name: mi-canal-tv-tunnel
    restart: unless-stopped
    depends_on:
      - mi-canal-tv-engine
    command: ${tunnelCommand}

volumes:
  engine_data:
  hls_live:
`;
}

function buildLinuxScript(params: {
  payloadBase64: string;
  adminKey: string;
  panelOrigin: string;
  cloudflareToken: string;
  publicBaseUrl: string;
  composeYaml: string;
}): string {
  const envLines = [
    `ADMIN_API_KEY=${params.adminKey}`,
    `PUBLIC_BASE_URL=${params.publicBaseUrl}`,
    `PANEL_ORIGIN=${params.panelOrigin}`,
    ...(params.cloudflareToken ? [`CLOUDFLARE_TUNNEL_TOKEN=${params.cloudflareToken}`] : []),
  ].join('\n');

  return `#!/usr/bin/env bash
set -euo pipefail

echo "============================================================"
echo "   MI CANAL TV — Instalador Automatico 24/7 (Docker + HTTPS)"
echo "============================================================"

INSTALL_DIR="\${HOME}/mi-canal-tv-24x7"
mkdir -p "\${INSTALL_DIR}"
cd "\${INSTALL_DIR}"

# 1. Instalar Docker automaticamente si falta (Linux)
if ! command -v docker >/dev/null 2>&1; then
  echo "[1/4] Instalando Docker automaticamente..."
  curl -fsSL https://get.docker.com | sh
  sudo usermod -aG docker "\${USER}" || true
fi

DOCKER_CMD="docker"
if ! docker info >/dev/null 2>&1; then
  if command -v sudo >/dev/null 2>&1; then
    DOCKER_CMD="sudo docker"
  fi
fi

# 2. Extraer motor de transmision
echo "[2/4] Extrayendo archivos del motor en \${INSTALL_DIR}..."
base64 -d <<'EOF_PAYLOAD' | tar -xzf - -C "\${INSTALL_DIR}"
${params.payloadBase64}
EOF_PAYLOAD

# 3. Escribir configuracion (.env) y docker-compose.yml
echo "[3/4] Configurando motor 24/7 y tunel HTTPS..."
cat > "\${INSTALL_DIR}/.env" <<'EOF_ENV'
${envLines}
EOF_ENV
chmod 600 "\${INSTALL_DIR}/.env"

cat > "\${INSTALL_DIR}/docker-compose.yml" <<'EOF_COMPOSE'
${params.composeYaml}
EOF_COMPOSE

# 4. Construir y encender servicios con reinicio automatico 24/7
echo "[4/4] Compilando e iniciando MI CANAL TV 24/7..."
\${DOCKER_CMD} compose up -d --build

sleep 6
TUNNEL_URL="${params.publicBaseUrl}"
if [ -z "${params.cloudflareToken}" ]; then
  DETECTED=\$(${'${DOCKER_CMD}'} logs mi-canal-tv-tunnel 2>&1 | grep -oE 'https://[a-zA-Z0-9-]+\\.trycloudflare\\.com' | tail -n 1 || true)
  if [ -n "\${DETECTED}" ]; then
    TUNNEL_URL="\${DETECTED}"
  fi
fi

echo ""
echo "============================================================"
echo "   LISTO! MI CANAL TV YA ESTA FUNCIONANDO 24/7"
echo "============================================================"
echo "URL HTTPS del motor : \${TUNNEL_URL}"
echo "Clave Administrador : ${params.adminKey}"
echo "Puerto RTMP (OBS)   : 1935"
echo "Carpeta instalada   : \${INSTALL_DIR}"
echo ""
echo "Pega la URL HTTPS y tu Clave Administrador en el panel"
echo "web (secc. CONFIGURACION -> Conectar motor 24/7)."
echo "============================================================"
`;
}

function buildWindowsScript(params: {
  payloadBase64: string;
  adminKey: string;
  panelOrigin: string;
  cloudflareToken: string;
  publicBaseUrl: string;
  composeYaml: string;
}): string {
  const envLines = [
    `ADMIN_API_KEY=${params.adminKey}`,
    `PUBLIC_BASE_URL=${params.publicBaseUrl}`,
    `PANEL_ORIGIN=${params.panelOrigin}`,
    ...(params.cloudflareToken ? [`CLOUDFLARE_TUNNEL_TOKEN=${params.cloudflareToken}`] : []),
  ].join('\r\n');

  return `$ErrorActionPreference = "Stop"
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "   MI CANAL TV - Instalador Automatico 24/7 para Windows" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  Write-Host "Docker Desktop no esta instalado. Instalando con winget..." -ForegroundColor Yellow
  winget install -e --id Docker.DockerDesktop --accept-package-agreements --accept-source-agreements
  Write-Host "Abre Docker Desktop una vez y vuelve a ejecutar este archivo." -ForegroundColor Yellow
  exit 1
}

$InstallDir = Join-Path $env:USERPROFILE "mi-canal-tv-24x7"
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
Set-Location $InstallDir

Write-Host "[1/3] Extrayendo archivos del motor..." -ForegroundColor Green
$Payload = @'
${params.payloadBase64}
'@
$TarPath = Join-Path $InstallDir "bundle.tar.gz"
[IO.File]::WriteAllBytes($TarPath, [Convert]::FromBase64String($Payload.Trim()))
tar -xzf $TarPath -C $InstallDir
Remove-Item $TarPath -Force

Write-Host "[2/3] Configurando motor 24/7 y tunel HTTPS..." -ForegroundColor Green
@'
${envLines}
'@ | Set-Content -Encoding ASCII (Join-Path $InstallDir ".env")

@'
${params.composeYaml}
'@ | Set-Content -Encoding ASCII (Join-Path $InstallDir "docker-compose.yml")

Write-Host "[3/3] Iniciando MI CANAL TV 24/7 con Docker..." -ForegroundColor Green
docker compose up -d --build
Start-Sleep -Seconds 6

$TunnelUrl = "${params.publicBaseUrl}"
if ([string]::IsNullOrWhiteSpace("${params.cloudflareToken}")) {
  $Logs = docker logs mi-canal-tv-tunnel 2>&1 | Out-String
  $Match = [regex]::Match($Logs, 'https://[a-zA-Z0-9-]+\\.trycloudflare\\.com')
  if ($Match.Success) { $TunnelUrl = $Match.Value }
}

Write-Host ""
Write-Host "============================================================" -ForegroundColor Green
Write-Host "   LISTO! MI CANAL TV YA ESTA FUNCIONANDO 24/7" -ForegroundColor Green
Write-Host "============================================================" -ForegroundColor Green
Write-Host "URL HTTPS del motor : $TunnelUrl"
Write-Host "Clave Administrador : ${params.adminKey}"
Write-Host "Puerto RTMP (OBS)   : 1935"
Write-Host "Carpeta instalada   : $InstallDir"
Write-Host ""
Write-Host "Pega esa URL HTTPS y tu Clave Administrador en CONFIGURACION."
`;
}

export async function generateAutoInstaller(
  options: GenerateInstallerOptions
): Promise<GeneratedInstaller> {
  const payloadBase64 = await buildEngineTarBase64();
  const adminKey = `mctv_${crypto.randomBytes(18).toString('hex')}`;
  const cloudflareToken = (options.cloudflareToken || '').trim();
  const customDomain = (options.customDomain || '').trim().replace(/\/+$/, '');
  const publicBaseUrl = customDomain || 'http://localhost:8080';
  const panelOrigin = (options.panelOrigin || '').trim().replace(/\/+$/, '');
  const composeYaml = buildComposeYaml(Boolean(cloudflareToken));

  if (options.platform === 'windows') {
    return {
      filename: 'instalar-mi-canal-tv.ps1',
      adminKey,
      runCommand: 'powershell -ExecutionPolicy Bypass -File .\\instalar-mi-canal-tv.ps1',
      scriptContent: buildWindowsScript({
        payloadBase64,
        adminKey,
        panelOrigin,
        cloudflareToken,
        publicBaseUrl,
        composeYaml,
      }),
    };
  }

  return {
    filename: 'instalar-mi-canal-tv.sh',
    adminKey,
    runCommand: 'bash instalar-mi-canal-tv.sh',
    scriptContent: buildLinuxScript({
      payloadBase64,
      adminKey,
      panelOrigin,
      cloudflareToken,
      publicBaseUrl,
      composeYaml,
    }),
  };
}
