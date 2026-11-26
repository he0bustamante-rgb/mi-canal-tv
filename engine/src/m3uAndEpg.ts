import type { ChannelProfile, MediaItem, ScheduleBlock } from '../../shared/types.ts';
import { sanitizeM3uText } from './security.ts';
import { formatXmltvUtc, localDateTimeToUtc } from './timeUtils.ts';

function escapeXml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildChannelM3u(channel: ChannelProfile, publicBaseUrl: string): string {
  const base = publicBaseUrl.replace(/\/+$/, '');
  const epgUrl = `${base}/epg.xml`;
  const liveUrl = `${base}/live/index.m3u8`;

  const tvgId = sanitizeM3uText(channel.tvgId || 'mi-canal-tv', 64);
  const tvgName = sanitizeM3uText(channel.name || 'MI CANAL TV', 80);
  const groupTitle = sanitizeM3uText(channel.groupTitle || channel.name || 'MI CANAL TV', 80);
  const logoAttr =
    channel.logoUrl && /^https?:\/\//i.test(channel.logoUrl)
      ? ` tvg-logo="${sanitizeM3uText(channel.logoUrl, 400)}"`
      : '';

  return [
    `#EXTM3U url-tvg="${epgUrl}"`,
    `#EXTINF:-1 tvg-id="${tvgId}" tvg-name="${tvgName}"${logoAttr} group-title="${groupTitle}",${tvgName}`,
    liveUrl,
    '',
  ].join('\n');
}

export function buildXmltvEpg(options: {
  channel: ChannelProfile;
  contents: MediaItem[];
  schedule: ScheduleBlock[];
  currentMedia: MediaItem | null;
  activeBlock: ScheduleBlock | null;
  isLiveRtmp: boolean;
  now?: Date;
}): string {
  const { channel, contents, schedule, currentMedia, activeBlock, isLiveRtmp } = options;
  const now = options.now || new Date();
  const tvgId = escapeXml(channel.tvgId || 'mi-canal-tv');
  const displayName = escapeXml(channel.name || 'MI CANAL TV');
  const mediaById = new Map(contents.map((m) => [m.id, m]));
  const enabled = contents.filter((m) => m.enabled).sort((a, b) => a.order - b.order);

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<tv generator-info-name="MI CANAL TV Engine">',
    `  <channel id="${tvgId}">`,
    `    <display-name lang="es">${displayName}</display-name>`,
  ];

  if (channel.logoUrl && /^https?:\/\//i.test(channel.logoUrl)) {
    lines.push(`    <icon src="${escapeXml(channel.logoUrl)}" />`);
  }
  lines.push('  </channel>');

  const programmes: Array<{ start: Date; stop: Date; title: string; desc: string }> = [];

  // 1. Current live/active item right now
  if (isLiveRtmp) {
    programmes.push({
      start: now,
      stop: new Date(now.getTime() + 60 * 60 * 1000),
      title: `${channel.name} - Transmisión En Vivo`,
      desc: 'Señal en vivo vía RTMP.',
    });
  } else if (currentMedia) {
    const durMs = Math.max(60, currentMedia.durationSec || 1800) * 1000;
    programmes.push({
      start: now,
      stop: new Date(now.getTime() + durMs),
      title: activeBlock ? `${activeBlock.title}: ${currentMedia.title}` : currentMedia.title,
      desc: activeBlock
        ? `Bloque programado (${activeBlock.startTime})`
        : channel.description || 'Programación automática continua.',
    });
  }

  // 2. Explicit scheduled blocks
  for (const blk of schedule) {
    if (!blk.enabled) continue;
    const start = localDateTimeToUtc(blk.date, blk.startTime, channel.timezone);
    const linked = blk.mediaId ? mediaById.get(blk.mediaId) : null;
    const durMin =
      blk.durationMin ||
      (linked && linked.durationSec > 0 ? Math.max(1, Math.round(linked.durationSec / 60)) : 30);
    const stop = new Date(start.getTime() + durMin * 60 * 1000);
    programmes.push({
      start,
      stop,
      title: blk.title,
      desc:
        blk.targetType === 'playlist'
          ? 'Emisión de lista completa programada.'
          : linked
            ? `Contenido programado: ${linked.title}`
            : 'Bloque programado.',
    });
  }

  // 3. Forward continuous playlist projection (up to 12 hours)
  if (enabled.length > 0) {
    let cursorMs =
      programmes.length > 0
        ? Math.max(now.getTime(), programmes[0].stop.getTime())
        : now.getTime();
    const horizonMs = now.getTime() + 12 * 60 * 60 * 1000;
    let idx = currentMedia ? enabled.findIndex((m) => m.id === currentMedia.id) + 1 : 0;
    let guard = 0;

    while (cursorMs < horizonMs && guard < 48) {
      const item = enabled[idx % enabled.length];
      const durMs = Math.max(300, item.durationSec || 1800) * 1000;
      const start = new Date(cursorMs);
      const stop = new Date(cursorMs + durMs);
      programmes.push({
        start,
        stop,
        title: item.title,
        desc: channel.description || 'Programación automática continua.',
      });
      cursorMs += durMs;
      idx++;
      guard++;
    }
  }

  programmes.sort((a, b) => a.start.getTime() - b.start.getTime());

  for (const p of programmes) {
    lines.push(
      `  <programme start="${formatXmltvUtc(p.start)}" stop="${formatXmltvUtc(p.stop)}" channel="${tvgId}">`
    );
    lines.push(`    <title lang="es">${escapeXml(p.title)}</title>`);
    lines.push(`    <desc lang="es">${escapeXml(p.desc)}</desc>`);
    lines.push('  </programme>');
  }

  lines.push('</tv>', '');
  return lines.join('\n');
}
