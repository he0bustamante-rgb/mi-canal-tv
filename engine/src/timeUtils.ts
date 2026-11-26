export function isValidIanaTimeZone(tz: string): boolean {
  if (!tz || typeof tz !== 'string') return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function normalizeTimeZone(tz?: string): string {
  if (tz && isValidIanaTimeZone(tz)) return tz;
  return 'America/Santiago';
}

export interface ChannelLocalClock {
  date: string; // YYYY-MM-DD
  time: string; // HH:MM:SS
  hhmm: string; // HH:MM
  totalMinutes: number;
}

export function getChannelLocalClock(timeZone: string, now = new Date()): ChannelLocalClock {
  const tz = normalizeTimeZone(timeZone);
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(now);
  let year = '2026';
  let month = '01';
  let day = '01';
  let hour = '00';
  let minute = '00';
  let second = '00';

  for (const p of parts) {
    if (p.type === 'year') year = p.value;
    if (p.type === 'month') month = p.value;
    if (p.type === 'day') day = p.value;
    if (p.type === 'hour') hour = String(Number(p.value) % 24).padStart(2, '0');
    if (p.type === 'minute') minute = p.value.padStart(2, '0');
    if (p.type === 'second') second = p.value.padStart(2, '0');
  }

  return {
    date: `${year}-${month}-${day}`,
    time: `${hour}:${minute}:${second}`,
    hhmm: `${hour}:${minute}`,
    totalMinutes: Number(hour) * 60 + Number(minute),
  };
}

export function parseHHMMToMinutes(hhmm: string): number {
  const [h, m] = String(hhmm || '00:00').split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

/**
 * Formats a UTC Date into standard XMLTV timestamp: YYYYMMDDHHMMSS +0000
 */
export function formatXmltvUtc(date: Date): string {
  const y = date.getUTCFullYear();
  const mo = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  const h = String(date.getUTCHours()).padStart(2, '0');
  const mi = String(date.getUTCMinutes()).padStart(2, '0');
  const s = String(date.getUTCSeconds()).padStart(2, '0');
  return `${y}${mo}${d}${h}${mi}${s} +0000`;
}

/**
 * Converts a local date+time in a given IANA timezone to an approximate UTC Date.
 */
export function localDateTimeToUtc(dateYmd: string, hhmm: string, timeZone: string): Date {
  const tz = normalizeTimeZone(timeZone);
  const [year, month, day] = dateYmd.split('-').map(Number);
  const [hour, minute] = hhmm.split(':').map(Number);

  // Start with UTC guess and adjust by timezone offset at that instant
  const utcGuess = new Date(Date.UTC(year, month - 1, day, hour, minute, 0));
  const localAtGuess = getChannelLocalClock(tz, utcGuess);
  const [gy, gm, gd] = localAtGuess.date.split('-').map(Number);
  const [gh, gmin] = localAtGuess.hhmm.split(':').map(Number);
  const renderedAsUtcMs = Date.UTC(gy, gm - 1, gd, gh, gmin, 0);
  const offsetMs = renderedAsUtcMs - utcGuess.getTime();
  return new Date(utcGuess.getTime() - offsetMs);
}
