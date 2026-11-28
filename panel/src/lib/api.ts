import type {
  AiPlanResponse,
  AiScheduleProposalItem,
  ChannelProfile,
  ClientAccessPublic,
  EngineEvent,
  EngineStatusResponse,
  MediaItem,
  MediaValidationResult,
  RtmpConfigResponse,
  ScheduleBlock,
  SystemStatsResponse,
  UserRole,
  YouTubeValidationResult,
} from '../../../shared/types.ts';

export type AdminAuthCredential =
  | { kind: 'key'; value: string }
  | { kind: 'firebase'; getToken: (forceRefresh?: boolean) => Promise<string | null> };

export interface AuthModeResponse {
  authMode: 'env' | 'claimed' | 'unclaimed';
  allowFileUploads: boolean;
  clientEnabled?: boolean;
  hasClientConfigured?: boolean;
  instanceId?: string;
}

export interface AuthMeResponse {
  authenticated: boolean;
  role: UserRole;
  username: string;
  authMode: 'env' | 'claimed' | 'unclaimed';
  clientEnabled?: boolean;
  instanceId?: string;
  cookieName?: string;
}

export class EngineApiError extends Error {
  status: number;
  authMode?: 'env' | 'claimed' | 'unclaimed';

  constructor(message: string, status: number, authMode?: 'env' | 'claimed' | 'unclaimed') {
    super(message);
    this.name = 'EngineApiError';
    this.status = status;
    this.authMode = authMode;
  }
}

const DEFAULT_ENGINE_BASE = ((import.meta.env.VITE_ENGINE_URL as string | undefined) || '')
  .trim()
  .replace(/\/+$/, '');

export class EngineApiClient {
  private baseUrl: string;
  private credential: AdminAuthCredential | null = null;

  constructor(baseUrl = DEFAULT_ENGINE_BASE) {
    this.baseUrl = baseUrl;
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  setBaseUrl(url: string): void {
    this.baseUrl = url.trim().replace(/\/+$/, '');
  }

  setCredential(cred: AdminAuthCredential | null): void {
    this.credential = cred;
  }

  hasCredential(): boolean {
    return this.credential !== null;
  }

  private resolveUrl(path: string): string {
    return `${this.baseUrl}${path}`;
  }

  private async buildAuthHeaders(forceRefresh = false): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      'X-Requested-With': 'MiCanalTV-Panel',
    };
    if (!this.credential) return headers;
    if (this.credential.kind === 'key') {
      headers['X-Admin-Key'] = this.credential.value;
    } else {
      try {
        const token = await this.credential.getToken(forceRefresh);
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }
      } catch {
        // Network switch / temporary Google token refresh hiccup:
        // fall through so the persistent HttpOnly session cookie can still authenticate the request.
      }
    }
    return headers;
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
    includeAuth = true,
    hasRetriedAuth = false
  ): Promise<T> {
    const headers: Record<string, string> = {
      'X-Requested-With': 'MiCanalTV-Panel',
      ...(includeAuth ? await this.buildAuthHeaders(hasRetriedAuth) : {}),
      ...((init.headers as Record<string, string> | undefined) || {}),
    };
    if (init.body && typeof init.body === 'string' && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    let response: Response;
    try {
      response = await fetch(this.resolveUrl(path), {
        ...init,
        credentials: 'include',
        headers,
      });
    } catch {
      throw new EngineApiError(
        'No se pudo conectar con el motor de transmisión. Verifica que el servidor esté encendido.',
        0
      );
    }

    if (
      response.status === 401 &&
      includeAuth &&
      !hasRetriedAuth &&
      this.credential?.kind === 'firebase'
    ) {
      return this.request<T>(path, init, includeAuth, true);
    }

    const contentType = response.headers.get('content-type') || '';
    const isJson = contentType.includes('application/json');
    const body = isJson ? await response.json().catch(() => null) : await response.text().catch(() => '');

    if (!response.ok) {
      const msg =
        (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
          ? body.error
          : '') || `Error HTTP ${response.status} al comunicarse con el motor.`;
      const authMode =
        body && typeof body === 'object' && 'authMode' in body
          ? (body.authMode as 'env' | 'claimed' | 'unclaimed')
          : undefined;
      throw new EngineApiError(msg, response.status, authMode);
    }

    return body as T;
  }

  async getAuthMode(): Promise<AuthModeResponse> {
    return this.request<AuthModeResponse>('/api/auth/mode', { method: 'GET' }, false);
  }

  async bootstrapAdminKey(adminKey: string): Promise<{ ok: boolean; authMode: 'claimed' }> {
    return this.request(
      '/api/admin/bootstrap',
      {
        method: 'POST',
        body: JSON.stringify({ adminKey }),
      },
      false
    );
  }

  async loginSession(): Promise<{ ok: boolean; role?: UserRole; username?: string; authKind: string }> {
    return this.request('/api/auth/login', { method: 'POST', body: JSON.stringify({ role: 'owner' }) }, true);
  }

  async loginOwner(adminKey: string): Promise<{ ok: boolean; role: UserRole; username: string; authKind: string }> {
    return this.request(
      '/api/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({ role: 'owner', adminKey }),
      },
      false
    );
  }

  async loginClient(
    username: string,
    password: string
  ): Promise<{ ok: boolean; role: UserRole; username: string; authKind: string }> {
    return this.request(
      '/api/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({ role: 'client', username, password }),
      },
      false
    );
  }

  async getMe(): Promise<AuthMeResponse | null> {
    try {
      return await this.request<AuthMeResponse>('/api/auth/me', { method: 'GET' }, false);
    } catch {
      return null;
    }
  }

  async logoutSession(): Promise<{ ok: boolean }> {
    return this.request('/api/auth/logout', { method: 'POST' }, false);
  }

  async checkSession(): Promise<EngineStatusResponse | null> {
    try {
      return await this.request<EngineStatusResponse>('/api/admin/status', { method: 'GET' }, false);
    } catch {
      return null;
    }
  }

  async getStatus(): Promise<EngineStatusResponse> {
    return this.request<EngineStatusResponse>('/api/admin/status');
  }

  async getSystemStats(): Promise<SystemStatsResponse> {
    return this.request<SystemStatsResponse>('/api/admin/system-stats');
  }

  async getChannel(): Promise<ChannelProfile> {
    return this.request<ChannelProfile>('/api/admin/channel');
  }

  async updateChannel(patch: Partial<ChannelProfile>): Promise<ChannelProfile> {
    return this.request<ChannelProfile>('/api/admin/channel', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  }

  async updateTicker(input: {
    tickerEnabled?: boolean;
    tickerText?: string;
  }): Promise<{ ok: boolean; tickerEnabled: boolean; tickerText: string; hotReloaded: boolean }> {
    return this.request('/api/admin/ticker', {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  }

  async getContents(): Promise<MediaItem[]> {
    return this.request<MediaItem[]>('/api/admin/contents');
  }

  async validateContentUrl(url: string): Promise<MediaValidationResult> {
    return this.request<MediaValidationResult>('/api/admin/contents/validate', {
      method: 'POST',
      body: JSON.stringify({ url }),
    });
  }

  async addContentUrl(input: {
    url: string;
    title?: string;
    coverUrl?: string;
    enabled?: boolean;
    isCommercial?: boolean;
    isBumper?: boolean;
  }): Promise<MediaItem> {
    return this.request<MediaItem>('/api/admin/contents', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async validateYouTubeUrl(url: string): Promise<YouTubeValidationResult> {
    return this.request<YouTubeValidationResult>('/api/admin/contents/youtube/validate', {
      method: 'POST',
      body: JSON.stringify({ url }),
    });
  }

  async addYouTubeContent(input: {
    url: string;
    title?: string;
    coverUrl?: string;
    enabled?: boolean;
  }): Promise<MediaItem> {
    return this.request<MediaItem>('/api/admin/contents/youtube', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  private async sendBinaryChunk(
    uploadId: string,
    chunkIndex: number,
    chunk: Blob,
    onChunkLoaded: (loadedBytes: number) => void,
    hasRetriedAuth = false
  ): Promise<void> {
    const authHeaders = await this.buildAuthHeaders(hasRetriedAuth);

    const statusAndMsg = await new Promise<{ status: number; errorMsg: string }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', this.resolveUrl('/api/admin/contents/upload/chunk'));
      xhr.withCredentials = true;
      for (const [k, v] of Object.entries(authHeaders)) {
        xhr.setRequestHeader(k, v);
      }
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.setRequestHeader('X-Upload-Id', uploadId);
      xhr.setRequestHeader('X-Chunk-Index', String(chunkIndex));

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) {
          onChunkLoaded(ev.loaded);
        }
      };

      xhr.onerror = () => {
        reject(new EngineApiError('Error de red al enviar un fragmento del video.', 0));
      };

      xhr.ontimeout = () => {
        reject(new EngineApiError('Tiempo de espera agotado al subir el fragmento.', 0));
      };

      xhr.timeout = 120000;

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          onChunkLoaded(chunk.size);
          resolve({ status: xhr.status, errorMsg: '' });
          return;
        }
        let errorMsg = `Error HTTP ${xhr.status} al subir el archivo.`;
        try {
          const parsed = JSON.parse(xhr.responseText || '{}') as { error?: string };
          if (parsed.error) errorMsg = parsed.error;
        } catch {
          // ignore
        }
        resolve({ status: xhr.status, errorMsg });
      };

      xhr.send(chunk);
    });

    if (
      statusAndMsg.status === 401 &&
      !hasRetriedAuth &&
      this.credential?.kind === 'firebase'
    ) {
      return this.sendBinaryChunk(uploadId, chunkIndex, chunk, onChunkLoaded, true);
    }

    if (statusAndMsg.status < 200 || statusAndMsg.status >= 300) {
      throw new EngineApiError(statusAndMsg.errorMsg, statusAndMsg.status);
    }
  }

  async restoreState(payload: {
    channel?: Partial<ChannelProfile>;
    contents: MediaItem[];
    schedule: ScheduleBlock[];
  }): Promise<{
    ok: boolean;
    restoredContents: number;
    restoredSchedule: number;
    contents: MediaItem[];
  }> {
    return this.request('/api/admin/state/restore', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async uploadContentFile(
    file: File,
    meta: {
      title?: string;
      coverUrl?: string;
      isBumper?: boolean;
      isCommercial?: boolean;
      restoreMediaId?: string;
    },
    onProgress?: (percent: number) => void
  ): Promise<MediaItem> {
    if (file.size <= 0) {
      throw new EngineApiError('El archivo seleccionado está vacío.', 400);
    }

    const initResp = await this.request<{ uploadId: string; chunkSize: number }>(
      '/api/admin/contents/upload/init',
      {
        method: 'POST',
        body: JSON.stringify({
          filename: file.name || 'video.mp4',
          totalSize: file.size,
          title: meta.title || '',
          coverUrl: meta.coverUrl || '',
          ...(meta.isBumper !== undefined ? { isBumper: meta.isBumper, isCommercial: meta.isBumper } : {}),
          ...(meta.isCommercial !== undefined && meta.isBumper === undefined
            ? { isCommercial: meta.isCommercial, isBumper: meta.isCommercial }
            : {}),
          ...(meta.restoreMediaId ? { restoreMediaId: meta.restoreMediaId } : {}),
        }),
      }
    );

    const { uploadId } = initResp;
    const chunkSize = Math.max(1024 * 1024, Math.min(initResp.chunkSize || 4 * 1024 * 1024, 4 * 1024 * 1024));
    const totalChunks = Math.ceil(file.size / chunkSize);

    try {
      let uploadedBaseBytes = 0;

      for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
        const start = chunkIndex * chunkSize;
        const end = Math.min(file.size, start + chunkSize);
        const slice = file.slice(start, end);

        let lastErr: unknown = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            await this.sendBinaryChunk(uploadId, chunkIndex, slice, (loaded) => {
              if (onProgress) {
                const totalLoaded = Math.min(file.size, uploadedBaseBytes + loaded);
                onProgress(Math.min(99, Math.round((totalLoaded / file.size) * 100)));
              }
            });
            lastErr = null;
            break;
          } catch (err) {
            lastErr = err;
            const retryable =
              err instanceof EngineApiError && (err.status === 0 || err.status >= 500 || err.status === 429);
            if (!retryable || attempt === 2) throw err;
            await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
          }
        }
        if (lastErr) throw lastErr;
        uploadedBaseBytes = end;
      }

      if (onProgress) onProgress(100);

      return await this.request<MediaItem>('/api/admin/contents/upload/complete', {
        method: 'POST',
        body: JSON.stringify({ uploadId }),
      });
    } catch (err) {
      // Best-effort cleanup of incomplete upload session
      void this.request(`/api/admin/contents/upload/${encodeURIComponent(uploadId)}`, {
        method: 'DELETE',
      }).catch(() => {});
      throw err;
    }
  }

  async patchContent(
    id: string,
    patch: Partial<Pick<MediaItem, 'title' | 'coverUrl' | 'enabled' | 'isCommercial' | 'isBumper'>>
  ): Promise<MediaItem> {
    return this.request<MediaItem>(`/api/admin/contents/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }

  async reorderContents(orderedIds: string[]): Promise<MediaItem[]> {
    return this.request<MediaItem[]>('/api/admin/contents/reorder', {
      method: 'POST',
      body: JSON.stringify({ orderedIds }),
    });
  }

  async deleteContent(id: string): Promise<{ deleted: boolean; id: string }> {
    return this.request(`/api/admin/contents/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  async playNow(id: string): Promise<{ ok: boolean }> {
    return this.request(`/api/admin/contents/${encodeURIComponent(id)}/play-now`, {
      method: 'POST',
    });
  }

  async startAuto(mediaId?: string): Promise<{ ok: boolean }> {
    return this.request('/api/admin/engine/start-auto', {
      method: 'POST',
      body: JSON.stringify(mediaId ? { mediaId } : {}),
    });
  }

  async nextContent(): Promise<{ ok: boolean; currentMedia: MediaItem | null }> {
    return this.request('/api/admin/engine/next', { method: 'POST' });
  }

  async reportItemEnded(mediaId: string): Promise<{ ok: boolean; currentMedia: MediaItem | null }> {
    return this.request('/api/admin/engine/item-ended', {
      method: 'POST',
      body: JSON.stringify({ mediaId }),
    });
  }

  async reportMediaDuration(mediaId: string, durationSec: number): Promise<{ ok: boolean }> {
    return this.request('/api/admin/engine/report-duration', {
      method: 'POST',
      body: JSON.stringify({ mediaId, durationSec }),
    });
  }

  async startLive(): Promise<{ ok: boolean }> {
    return this.request('/api/admin/engine/start-live', { method: 'POST' });
  }

  async stopEngine(): Promise<{ ok: boolean }> {
    return this.request('/api/admin/engine/stop', { method: 'POST' });
  }

  async getRtmpConfig(): Promise<RtmpConfigResponse> {
    return this.request<RtmpConfigResponse>('/api/admin/rtmp');
  }

  async rotateRtmpKey(): Promise<{
    ok: boolean;
    streamKey: string;
    rtmpServerUrl: string;
    fullPushUrl: string;
  }> {
    return this.request('/api/admin/rtmp/rotate-key', { method: 'POST' });
  }

  async getSchedule(): Promise<ScheduleBlock[]> {
    return this.request<ScheduleBlock[]>('/api/admin/schedule');
  }

  async createScheduleBlock(input: {
    title: string;
    date: string;
    startTime: string;
    targetType: 'item' | 'playlist';
    mediaId: string | null;
    durationMin: number | null;
    enabled?: boolean;
  }): Promise<ScheduleBlock> {
    return this.request<ScheduleBlock>('/api/admin/schedule', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async patchScheduleBlock(
    id: string,
    patch: Partial<{
      title: string;
      date: string;
      startTime: string;
      targetType: 'item' | 'playlist';
      mediaId: string | null;
      durationMin: number | null;
      enabled: boolean;
    }>
  ): Promise<ScheduleBlock> {
    return this.request<ScheduleBlock>(`/api/admin/schedule/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }

  async deleteScheduleBlock(id: string): Promise<{ deleted: boolean; id: string }> {
    return this.request(`/api/admin/schedule/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  async getEvents(): Promise<EngineEvent[]> {
    return this.request<EngineEvent[]>('/api/admin/events');
  }

  async planScheduleWithAi(instruction: string): Promise<AiPlanResponse> {
    return this.request<AiPlanResponse>('/api/admin/ai/plan-schedule', {
      method: 'POST',
      body: JSON.stringify({ instruction }),
    });
  }

  async applyAiSchedule(
    blocks: AiScheduleProposalItem[],
    replaceExisting = false
  ): Promise<{ ok: boolean; appliedCount: number; schedule: ScheduleBlock[] }> {
    return this.request('/api/admin/ai/apply-schedule', {
      method: 'POST',
      body: JSON.stringify({ blocks, replaceExisting }),
    });
  }

  async generateAutoInstaller(input: {
    platform: 'linux' | 'windows';
    cloudflareToken?: string;
    customDomain?: string;
  }): Promise<{
    filename: string;
    adminKey: string;
    runCommand: string;
    scriptContent: string;
  }> {
    return this.request('/api/admin/deploy/installer', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  // Owner-only Client Access, Sessions & Backup APIs
  async getClientAccess(): Promise<{
    clientAccess: ClientAccessPublic | null;
    clientSessionVersion: number;
    ownerSessionVersion: number;
  }> {
    return this.request('/api/admin/client-access');
  }

  async saveClientAccess(input: {
    username: string;
    password?: string;
    expiresAt?: string | null;
    purgeOnExpire?: boolean;
  }): Promise<{ ok: boolean; clientAccess: ClientAccessPublic }> {
    return this.request('/api/admin/client-access', {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  }

  async toggleClientAccess(
    enabled?: boolean
  ): Promise<{ ok: boolean; clientAccess: ClientAccessPublic; broadcastStopped: boolean }> {
    return this.request('/api/admin/client-access/toggle', {
      method: 'POST',
      body: JSON.stringify(enabled !== undefined ? { enabled } : {}),
    });
  }

  async purgeClientAccess(): Promise<{ ok: boolean; purged: boolean; clientAccess: null }> {
    return this.request('/api/admin/client-access/purge', {
      method: 'POST',
    });
  }

  async revokeSessions(scope: 'all' | 'client' | 'owner' = 'all'): Promise<{
    ok: boolean;
    scope: string;
    ownerSessionVersion: number;
    clientSessionVersion: number;
  }> {
    return this.request('/api/admin/sessions/revoke-all', {
      method: 'POST',
      body: JSON.stringify({ scope }),
    });
  }

  async downloadBackup(): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('/api/admin/backup', {
      method: 'GET',
    });
  }
}

export const engineApi = new EngineApiClient();
