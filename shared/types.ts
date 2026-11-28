export type EngineRunStatus = 'ACTIVO' | 'DETENIDO' | 'ERROR';

export type EnginePhase =
  | 'detenido'
  | 'iniciando'
  | 'esperando_rtmp'
  | 'en_vivo'
  | 'activo'
  | 'error';

export type BroadcastModality = 'auto' | 'rtmp';

export type OverlayPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

export interface OverlaySettings {
  enabled: boolean;
  showLogo: boolean;
  logoPosition: OverlayPosition;
  showLiveBadge: boolean;
  tickerEnabled: boolean;
  tickerText: string;
}

export type UserRole = 'owner' | 'client';

export interface ClientAccessPublic {
  configured: boolean;
  username: string;
  enabled: boolean;
  expiresAt: string | null;
  purgeOnExpire: boolean;
  expired: boolean;
  updatedAt: string | null;
}

export interface ChannelProfile {
  name: string;
  description: string;
  timezone: string;
  logoUrl: string;
  tvgId: string;
  groupTitle: string;
  fallbackMediaId: string | null;
  autoResumeOnBoot: boolean;
  returnToAutoAfterLive: boolean;
  audioNormalization: boolean;
  audioNormalizationEnabled?: boolean;
  commercialEveryN: number;
  bumperEnabled?: boolean;
  bumperEveryN?: number;
  overlay: OverlaySettings;
}

export interface MediaItem {
  id: string;
  title: string;
  sourceType: 'url' | 'upload' | 'youtube';
  url: string;
  filePath?: string;
  fileMissing?: boolean;
  youtubeVideoId?: string;
  coverUrl: string;
  enabled: boolean;
  order: number;
  durationSec: number;
  videoCodec: string;
  audioCodec: string;
  hasAudio: boolean;
  width: number;
  height: number;
  isLiveSource: boolean;
  isCommercial?: boolean;
  isBumper?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MediaValidationResult {
  valid: boolean;
  durationSec: number;
  videoCodec: string;
  audioCodec: string;
  hasAudio: boolean;
  width: number;
  height: number;
  isLiveSource: boolean;
  suggestedTitle: string;
  message: string;
}

export interface YouTubeValidationResult {
  valid: boolean;
  videoId: string;
  canonicalUrl: string;
  embedUrl: string;
  title: string;
  authorName: string;
  thumbnailUrl: string;
  embeddable: boolean;
  message: string;
}

export type ScheduleTargetType = 'item' | 'playlist';

export interface ScheduleBlock {
  id: string;
  title: string;
  /** YYYY-MM-DD in channel timezone */
  date: string;
  /** HH:MM in 24h format in channel timezone */
  startTime: string;
  targetType: ScheduleTargetType;
  mediaId: string | null;
  durationMin: number | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export type EngineEventLevel = 'info' | 'warn' | 'error';
export type EngineEventCategory =
  | 'engine'
  | 'rtmp'
  | 'schedule'
  | 'watchdog'
  | 'ai'
  | 'content'
  | 'security';

export interface EngineEvent {
  id: string;
  timestamp: string;
  level: EngineEventLevel;
  category: EngineEventCategory;
  message: string;
}

export interface EngineTelemetry {
  frame: number | null;
  fps: number | null;
  bitrate: string | null;
  speed: string | null;
  outTime: string | null;
  lastSegmentName: string | null;
  lastSegmentUpdatedAt: string | null;
  segmentCount: number;
}

export interface EngineStatusResponse {
  role?: UserRole;
  username?: string | null;
  status: EngineRunStatus;
  phase: EnginePhase;
  modality: BroadcastModality;
  engineRunning: boolean;
  signalReady: boolean;
  rtmpConnected: boolean;
  serverTimeIso: string;
  channelLocalTime: string;
  channelLocalDate: string;
  channel: ChannelProfile;
  currentMedia: MediaItem | null;
  currentMediaStartedAtIso: string | null;
  nextMedia: MediaItem | null;
  activeScheduleBlock: ScheduleBlock | null;
  playlistIndex: number;
  enabledCount: number;
  hlsEnabledCount: number;
  m3u8Url: string | null;
  m3uUrl: string | null;
  epgUrl: string;
  lastError: string | null;
  telemetry: EngineTelemetry;
  watchdogRecoveries: number;
  allowFileUploads: boolean;
  aiConfigured: boolean;
  geminiConfigured?: boolean;
  authMode: 'env' | 'claimed' | 'unclaimed';
  instanceId?: string;
  cookieName?: string;
  recentEvents?: EngineEvent[];
  publicBaseUrl: string;
  isPrivateDevPreview: boolean;
  publicTunnelStatus: 'off' | 'connecting' | 'active' | 'error';
  publicTunnelUrl: string | null;
}

export interface RtmpConfigResponse {
  rtmpPort: number;
  rtmpApp?: string;
  rtmpServerUrl: string;
  streamKey: string;
  fullPushUrl: string;
  armed: boolean;
  connected: boolean;
  returnToAutoAfterLive: boolean;
}

export interface SystemStatsResponse {
  timestampIso: string;
  disk: {
    totalBytes: number;
    usedBytes: number;
    availableBytes: number;
    usedPercent: number;
    uploadsBytes: number;
    uploadsCount: number;
    uploadsDir: string;
    cacheBytes: number;
    hlsBytes: number;
    alertHighUsage: boolean;
    diskWarning: boolean;
    quotaMaxBytes: number | null;
    quotaUsedPercent: number | null;
  };
  memory: {
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
    availableBytes: number;
    usedPercent: number;
    processRssBytes: number;
  };
  cpu: {
    loadAvg: [number, number, number];
    cores: number;
  };
  ffmpeg: {
    running: boolean;
    pid: number | null;
    status: EngineRunStatus;
    phase: EnginePhase;
    uptimeSec: number;
  };
}

export interface AiScheduleProposalItem {
  title: string;
  date: string;
  startTime: string;
  targetType: ScheduleTargetType;
  mediaId: string | null;
  durationMin: number | null;
  reason?: string;
}

export interface AiPlanResponse {
  summary: string;
  model: string;
  blocks: AiScheduleProposalItem[];
  discardedCount: number;
}

export type PanelSection =
  | 'inicio'
  | 'mi-canal'
  | 'contenidos'
  | 'programacion'
  | 'en-vivo'
  | 'transmision'
  | 'configuracion';

export const COMMON_TIMEZONES = [
  'America/Santiago',
  'America/Mexico_City',
  'America/Bogota',
  'America/Lima',
  'America/Argentina/Buenos_Aires',
  'America/Caracas',
  'America/Santo_Domingo',
  'America/Guatemala',
  'America/Costa_Rica',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'Europe/Madrid',
  'UTC',
] as const;
