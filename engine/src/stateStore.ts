import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  BroadcastModality,
  ChannelProfile,
  ClientAccessPublic,
  EngineEvent,
  EngineEventCategory,
  EngineEventLevel,
  MediaItem,
  ScheduleBlock,
} from '../../shared/types.ts';
import { normalizeTimeZone } from './timeUtils.ts';

export interface PersistedDesiredState {
  running: boolean;
  modality: BroadcastModality;
  currentMediaId: string | null;
}

export interface PersistedClientAccess {
  username: string;
  passwordHash: string;
  passwordSalt: string;
  enabled: boolean;
  expiresAt: string | null;
  purgeOnExpire: boolean;
  updatedAt: string;
}

export interface PersistedEngineState {
  channel: ChannelProfile;
  contents: MediaItem[];
  schedule: ScheduleBlock[];
  events: EngineEvent[];
  rtmpStreamKey: string;
  segmentCounter: number;
  desiredState: PersistedDesiredState;
  claimedAdminHash: string | null;
  runtimeGeminiKey: string | null;
  clientAccess: PersistedClientAccess | null;
  ownerSessionVersion: number;
  clientSessionVersion: number;
  sessionSigningKey: string;
}

export function generateStreamKey(): string {
  return `mctv_${crypto.randomBytes(18).toString('base64url')}`;
}

export function generateRecordId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

export function generateSessionSigningKey(): string {
  return crypto.randomBytes(32).toString('hex');
}

function normalizeChannelFields(raw: Partial<ChannelProfile> | undefined, defaults: ChannelProfile): ChannelProfile {
  const audioNorm =
    typeof raw?.audioNormalizationEnabled === 'boolean'
      ? raw.audioNormalizationEnabled
      : typeof raw?.audioNormalization === 'boolean'
        ? raw.audioNormalization
        : defaults.audioNormalization;

  const rawEveryN =
    typeof raw?.bumperEveryN === 'number' && Number.isFinite(raw.bumperEveryN)
      ? raw.bumperEveryN
      : typeof raw?.commercialEveryN === 'number' && Number.isFinite(raw.commercialEveryN)
        ? raw.commercialEveryN
        : defaults.commercialEveryN;

  const clampedEveryN = Math.max(0, Math.min(20, Math.floor(rawEveryN)));
  const bumperEnabled =
    typeof raw?.bumperEnabled === 'boolean' ? raw.bumperEnabled : clampedEveryN > 0;
  const effectiveEveryN = bumperEnabled ? (clampedEveryN > 0 ? clampedEveryN : 2) : 0;

  return {
    ...defaults,
    ...(raw || {}),
    timezone: normalizeTimeZone(raw?.timezone ?? defaults.timezone),
    audioNormalization: audioNorm,
    audioNormalizationEnabled: audioNorm,
    commercialEveryN: effectiveEveryN,
    bumperEnabled: effectiveEveryN > 0,
    bumperEveryN: effectiveEveryN,
    overlay: {
      ...defaults.overlay,
      ...(raw?.overlay || {}),
    },
  };
}

function createDefaultState(): PersistedEngineState {
  return {
    channel: {
      name: 'MI CANAL TV',
      description: 'Canal privado de televisión online 24/7 con motor FFmpeg persistente.',
      timezone: 'America/Santiago',
      logoUrl: '',
      tvgId: 'mi-canal-tv.local',
      groupTitle: 'MI CANAL TV',
      fallbackMediaId: null,
      autoResumeOnBoot: true,
      returnToAutoAfterLive: true,
      audioNormalization: true,
      audioNormalizationEnabled: true,
      commercialEveryN: 0,
      bumperEnabled: false,
      bumperEveryN: 0,
      overlay: {
        enabled: true,
        showLogo: true,
        logoPosition: 'top-right',
        showLiveBadge: true,
        tickerEnabled: false,
        tickerText: '',
      },
    },
    contents: [],
    schedule: [],
    events: [],
    rtmpStreamKey: generateStreamKey(),
    segmentCounter: 1,
    desiredState: {
      running: false,
      modality: 'auto',
      currentMediaId: null,
    },
    claimedAdminHash: null,
    runtimeGeminiKey: null,
    clientAccess: null,
    ownerSessionVersion: 1,
    clientSessionVersion: 1,
    sessionSigningKey: generateSessionSigningKey(),
  };
}

export class EngineStateStore {
  public readonly dataDir: string;
  public readonly uploadsDir: string;
  public readonly cacheDir: string;
  public readonly stateFile: string;
  private state: PersistedEngineState;

  constructor(dataDir: string, options: { uploadsDir?: string } = {}) {
    this.dataDir = path.resolve(dataDir);
    this.uploadsDir = path.resolve(options.uploadsDir || path.join(this.dataDir, 'uploads'));
    this.cacheDir = path.join(this.dataDir, 'cache');
    this.stateFile = path.join(this.dataDir, 'engine-state.json');

    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.uploadsDir, { recursive: true });
    fs.mkdirSync(this.cacheDir, { recursive: true });

    this.state = this.loadFromDisk();
    if (!fs.existsSync(this.stateFile)) {
      this.persistAtomic();
    }
  }

  private loadFromDisk(): PersistedEngineState {
    const defaults = createDefaultState();
    try {
      if (fs.existsSync(this.stateFile)) {
        const raw = fs.readFileSync(this.stateFile, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<PersistedEngineState>;
        if (parsed && typeof parsed === 'object') {
          const parsedClient = parsed.clientAccess;
          const validClient: PersistedClientAccess | null =
            parsedClient &&
            typeof parsedClient === 'object' &&
            typeof parsedClient.username === 'string' &&
            parsedClient.username.trim().length > 0 &&
            typeof parsedClient.passwordHash === 'string' &&
            parsedClient.passwordHash.length > 0 &&
            typeof parsedClient.passwordSalt === 'string' &&
            parsedClient.passwordSalt.length > 0
              ? {
                  username: parsedClient.username.trim(),
                  passwordHash: parsedClient.passwordHash,
                  passwordSalt: parsedClient.passwordSalt,
                  enabled: Boolean(parsedClient.enabled),
                  expiresAt:
                    typeof parsedClient.expiresAt === 'string' && parsedClient.expiresAt.trim()
                      ? parsedClient.expiresAt.trim()
                      : null,
                  purgeOnExpire: Boolean(parsedClient.purgeOnExpire),
                  updatedAt:
                    typeof parsedClient.updatedAt === 'string'
                      ? parsedClient.updatedAt
                      : new Date().toISOString(),
                }
              : null;

          const signingKey =
            typeof parsed.sessionSigningKey === 'string' && parsed.sessionSigningKey.length >= 32
              ? parsed.sessionSigningKey
              : defaults.sessionSigningKey;

          return {
            channel: normalizeChannelFields(parsed.channel, defaults.channel),
            contents: Array.isArray(parsed.contents)
              ? parsed.contents.map((item) => {
                  const isBumper = Boolean(item.isBumper ?? item.isCommercial);
                  return {
                    ...item,
                    isCommercial: isBumper,
                    isBumper,
                  };
                })
              : [],
            schedule: Array.isArray(parsed.schedule) ? parsed.schedule : [],
            events: Array.isArray(parsed.events) ? parsed.events.slice(0, 200) : [],
            rtmpStreamKey:
              typeof parsed.rtmpStreamKey === 'string' && parsed.rtmpStreamKey.length >= 16
                ? parsed.rtmpStreamKey
                : defaults.rtmpStreamKey,
            segmentCounter:
              typeof parsed.segmentCounter === 'number' && parsed.segmentCounter >= 1
                ? Math.floor(parsed.segmentCounter)
                : 1,
            desiredState: {
              running: Boolean(parsed.desiredState?.running),
              modality: parsed.desiredState?.modality === 'rtmp' ? 'rtmp' : 'auto',
              currentMediaId: parsed.desiredState?.currentMediaId || null,
            },
            claimedAdminHash:
              typeof parsed.claimedAdminHash === 'string' ? parsed.claimedAdminHash : null,
            runtimeGeminiKey:
              typeof parsed.runtimeGeminiKey === 'string' ? parsed.runtimeGeminiKey : null,
            clientAccess: validClient,
            ownerSessionVersion:
              typeof parsed.ownerSessionVersion === 'number' && parsed.ownerSessionVersion >= 1
                ? Math.floor(parsed.ownerSessionVersion)
                : 1,
            clientSessionVersion:
              typeof parsed.clientSessionVersion === 'number' && parsed.clientSessionVersion >= 1
                ? Math.floor(parsed.clientSessionVersion)
                : 1,
            sessionSigningKey: signingKey,
          };
        }
      }
    } catch {
      // Fallback to clean state if JSON corrupted
    }
    return defaults;
  }

  public persistAtomic(): void {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.stateFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf-8');
    fs.renameSync(tmp, this.stateFile);
  }

  public getState(): PersistedEngineState {
    return this.state;
  }

  public getClientAccessPublic(): ClientAccessPublic {
    const ca = this.state.clientAccess;
    if (!ca) {
      return {
        configured: false,
        username: '',
        enabled: false,
        expiresAt: null,
        purgeOnExpire: false,
        expired: false,
        updatedAt: null,
      };
    }
    const expMs = ca.expiresAt ? Date.parse(ca.expiresAt) : NaN;
    const expired = Number.isFinite(expMs) && Date.now() >= expMs;
    return {
      configured: true,
      username: ca.username,
      enabled: ca.enabled && !expired,
      expiresAt: ca.expiresAt,
      purgeOnExpire: ca.purgeOnExpire,
      expired,
      updatedAt: ca.updatedAt,
    };
  }

  public setClientAccess(next: PersistedClientAccess | null): void {
    this.state.clientAccess = next;
    this.persistAtomic();
  }

  public bumpOwnerSessionVersion(): number {
    this.state.ownerSessionVersion = Math.max(1, Math.floor(this.state.ownerSessionVersion || 1)) + 1;
    this.persistAtomic();
    return this.state.ownerSessionVersion;
  }

  public bumpClientSessionVersion(): number {
    this.state.clientSessionVersion = Math.max(1, Math.floor(this.state.clientSessionVersion || 1)) + 1;
    this.persistAtomic();
    return this.state.clientSessionVersion;
  }

  public resetChannelForClientPurge(): { newStreamKey: string } {
    const newStreamKey = generateStreamKey();
    this.state.contents = [];
    this.state.schedule = [];
    this.state.channel = {
      ...this.state.channel,
      fallbackMediaId: null,
      overlay: {
        ...this.state.channel.overlay,
        tickerEnabled: false,
        tickerText: '',
      },
    };
    this.state.rtmpStreamKey = newStreamKey;
    this.state.clientAccess = null;
    this.state.clientSessionVersion = Math.max(1, Math.floor(this.state.clientSessionVersion || 1)) + 1;
    this.state.desiredState = {
      running: false,
      modality: 'auto',
      currentMediaId: null,
    };
    this.persistAtomic();
    return { newStreamKey };
  }

  public updateChannel(partial: Partial<ChannelProfile>): ChannelProfile {
    const mergedPartial: Partial<ChannelProfile> = { ...partial };

    // Keep audioNormalization <-> audioNormalizationEnabled in sync
    if (typeof partial.audioNormalizationEnabled === 'boolean') {
      mergedPartial.audioNormalization = partial.audioNormalizationEnabled;
    } else if (typeof partial.audioNormalization === 'boolean') {
      mergedPartial.audioNormalizationEnabled = partial.audioNormalization;
    }

    // Keep bumperEnabled/bumperEveryN <-> commercialEveryN in sync
    if (typeof partial.bumperEnabled === 'boolean' && !partial.bumperEnabled) {
      mergedPartial.commercialEveryN = 0;
      mergedPartial.bumperEveryN = 0;
    } else if (typeof partial.bumperEveryN === 'number' && Number.isFinite(partial.bumperEveryN)) {
      const clamped = Math.max(0, Math.min(20, Math.floor(partial.bumperEveryN)));
      mergedPartial.commercialEveryN = clamped;
      mergedPartial.bumperEveryN = clamped;
      mergedPartial.bumperEnabled = clamped > 0;
    } else if (
      typeof partial.commercialEveryN === 'number' &&
      Number.isFinite(partial.commercialEveryN)
    ) {
      const clamped = Math.max(0, Math.min(20, Math.floor(partial.commercialEveryN)));
      mergedPartial.commercialEveryN = clamped;
      mergedPartial.bumperEveryN = clamped;
      mergedPartial.bumperEnabled = clamped > 0;
    }

    this.state.channel = normalizeChannelFields(
      {
        ...this.state.channel,
        ...mergedPartial,
        overlay: {
          ...this.state.channel.overlay,
          ...(partial.overlay || {}),
        },
      },
      this.state.channel
    );
    this.persistAtomic();
    return this.state.channel;
  }

  public setContents(items: MediaItem[]): MediaItem[] {
    this.state.contents = items
      .map((item, idx) => {
        const isBumper = Boolean(item.isBumper ?? item.isCommercial);
        return { ...item, order: idx, isCommercial: isBumper, isBumper };
      })
      .sort((a, b) => a.order - b.order);
    this.persistAtomic();
    return this.state.contents;
  }

  public getEnabledContents(): MediaItem[] {
    return [...this.state.contents]
      .filter((c) => {
        if (!c.enabled) return false;
        if (c.sourceType === 'upload') {
          return Boolean(c.filePath) && fs.existsSync(c.filePath!);
        }
        return true;
      })
      .sort((a, b) => a.order - b.order);
  }

  /**
   * Builds the effective linear broadcast rotation.
   * When commercialEveryN >= 1 and both regular videos and commercial/bumper items exist,
   * inserts 1 commercial (rotating round-robin) after every N regular videos automatically.
   */
  public getEffectiveLinearPlaylist(): MediaItem[] {
    const enabled = this.getEnabledContents();
    const everyN = Math.max(0, Math.min(20, Math.floor(this.state.channel.commercialEveryN || 0)));
    if (everyN <= 0 || enabled.length < 2) {
      return enabled;
    }

    const regular = enabled.filter((c) => !(c.isBumper ?? c.isCommercial));
    const commercials = enabled.filter((c) => Boolean(c.isBumper ?? c.isCommercial));
    if (regular.length === 0 || commercials.length === 0) {
      return enabled;
    }

    const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
    const lcm = (a: number, b: number): number => (a * b) / gcd(a, b);

    // Unroll enough regular slots so the cycle wraps cleanly after a commercial without double breaks
    const targetRegularSlots = Math.min(48, lcm(regular.length, everyN));
    const sequence: MediaItem[] = [];
    let regularSinceBreak = 0;
    let commercialCursor = 0;

    for (let i = 0; i < targetRegularSlots; i++) {
      sequence.push(regular[i % regular.length]);
      regularSinceBreak++;
      if (regularSinceBreak >= everyN) {
        sequence.push(commercials[commercialCursor % commercials.length]);
        commercialCursor++;
        regularSinceBreak = 0;
      }
    }

    return sequence.length > 0 ? sequence : enabled;
  }

  public getBroadcastableEnabledContents(): MediaItem[] {
    return [...this.state.contents]
      .filter((c) => {
        if (!c.enabled || c.sourceType === 'youtube') return false;
        if (c.sourceType === 'upload') {
          return Boolean(c.filePath) && fs.existsSync(c.filePath!);
        }
        return true;
      })
      .sort((a, b) => a.order - b.order);
  }

  public setSchedule(blocks: ScheduleBlock[]): ScheduleBlock[] {
    this.state.schedule = [...blocks].sort((a, b) =>
      `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`)
    );
    this.persistAtomic();
    return this.state.schedule;
  }

  public setDesiredState(desired: Partial<PersistedDesiredState>): void {
    this.state.desiredState = {
      ...this.state.desiredState,
      ...desired,
    };
    this.persistAtomic();
  }

  public bumpSegmentCounter(minNext: number): number {
    if (minNext > this.state.segmentCounter) {
      this.state.segmentCounter = minNext;
      this.persistAtomic();
    }
    return this.state.segmentCounter;
  }

  public rotateRtmpStreamKey(): string {
    this.state.rtmpStreamKey = generateStreamKey();
    this.persistAtomic();
    return this.state.rtmpStreamKey;
  }

  public setClaimedAdminHash(hash: string): void {
    this.state.claimedAdminHash = hash;
    this.persistAtomic();
  }

  public setRuntimeGeminiKey(key: string | null): void {
    this.state.runtimeGeminiKey = key;
    this.persistAtomic();
  }

  public addEvent(
    level: EngineEventLevel,
    category: EngineEventCategory,
    message: string
  ): EngineEvent {
    const evt: EngineEvent = {
      id: generateRecordId('evt'),
      timestamp: new Date().toISOString(),
      level,
      category,
      message: message.slice(0, 300),
    };
    this.state.events = [evt, ...this.state.events].slice(0, 200);
    this.persistAtomic();
    return evt;
  }
}
