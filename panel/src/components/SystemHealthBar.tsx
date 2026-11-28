import { AlertTriangle, Cpu, HardDrive, MemoryStick } from 'lucide-react';
import type { SystemStatsResponse } from '../../../shared/types.ts';

interface SystemHealthBarProps {
  stats: SystemStatsResponse | null;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function formatUptime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0s';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function SystemHealthBar({ stats }: SystemHealthBarProps) {
  if (!stats) return null;

  const diskPct = Math.min(100, Math.max(0, stats.disk.usedPercent));
  const memPct = Math.min(100, Math.max(0, stats.memory.usedPercent));
  const isDiskAlert = stats.disk.diskWarning || stats.disk.alertHighUsage || diskPct >= 85;
  const isDiskWarn = !isDiskAlert && diskPct >= 70;
  const quotaMax = stats.disk.quotaMaxBytes ?? null;
  const quotaPct = stats.disk.quotaUsedPercent ?? null;
  const load1 = stats.cpu?.loadAvg?.[0];

  const diskBarColor = isDiskAlert
    ? 'bg-[#F43F5E]'
    : isDiskWarn
      ? 'bg-[#F59E0B]'
      : 'bg-[#10B981]';

  const memBarColor =
    memPct >= 88 ? 'bg-[#F43F5E]' : memPct >= 72 ? 'bg-[#F59E0B]' : 'bg-[#38BDF8]';

  return (
    <section
      aria-label="Salud del servidor y espacio en disco"
      className={`rounded-xl border px-4 py-3 transition-colors ${
        isDiskAlert
          ? 'bg-[#E11D48]/12 border-[#F43F5E]/60'
          : 'bg-[#111620] border-[#222B3B]'
      }`}
    >
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        {/* Disk & Uploads / Quota Usage */}
        <div className="flex-1 min-w-0 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#CBD5E1] min-w-0 truncate">
              <HardDrive className={`w-3.5 h-3.5 shrink-0 ${isDiskAlert ? 'text-[#F43F5E]' : 'text-[#10B981]'}`} />
              <span>Disco VPS</span>
              <span className="text-[#94A3B8] font-normal truncate">
                · Videos: {formatBytes(stats.disk.uploadsBytes)} ({stats.disk.uploadsCount})
                {quotaMax
                  ? ` / Cuota ${formatBytes(quotaMax)} (${(quotaPct ?? 0).toFixed(0)}%)`
                  : ''}
              </span>
            </span>
            <span
              className={`font-mono-tabular font-bold shrink-0 ${
                isDiskAlert ? 'text-[#FDA4AF]' : isDiskWarn ? 'text-[#FDE68A]' : 'text-white'
              }`}
            >
              {formatBytes(stats.disk.usedBytes)} / {formatBytes(stats.disk.totalBytes)} ({diskPct.toFixed(1)}%)
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-[#0A0D12] border border-[#1E2636] overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${diskBarColor}`}
              style={{ width: `${diskPct}%` }}
            />
          </div>
        </div>

        <div className="hidden lg:block w-px h-7 bg-[#222B3B]" />

        {/* RAM & CPU Load */}
        <div className="lg:w-60 shrink-0 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#CBD5E1]">
              <MemoryStick className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
              <span>RAM</span>
              {typeof load1 === 'number' && (
                <span className="text-[11px] font-mono-tabular text-[#64748B] font-normal">
                  · CPU {load1.toFixed(2)}
                </span>
              )}
            </span>
            <span className="font-mono-tabular text-[#CBD5E1]">
              {formatBytes(stats.memory.usedBytes)} / {formatBytes(stats.memory.totalBytes)} ({memPct.toFixed(0)}%)
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-[#0A0D12] border border-[#1E2636] overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${memBarColor}`}
              style={{ width: `${memPct}%` }}
            />
          </div>
        </div>

        <div className="hidden lg:block w-px h-7 bg-[#222B3B]" />

        {/* FFmpeg Process Health */}
        <div className="flex items-center justify-between lg:justify-start gap-2.5 shrink-0 text-xs">
          <span className="inline-flex items-center gap-1.5 font-semibold text-[#CBD5E1]">
            <Cpu className="w-3.5 h-3.5 text-[#94A3B8] shrink-0" />
            <span>FFmpeg</span>
          </span>
          <span
            className={`inline-flex items-center gap-1.5 font-mono-tabular font-bold ${
              stats.ffmpeg.running
                ? 'text-[#10B981]'
                : stats.ffmpeg.status === 'ERROR'
                  ? 'text-[#F43F5E]'
                  : 'text-[#94A3B8]'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                stats.ffmpeg.running
                  ? 'bg-[#10B981]'
                  : stats.ffmpeg.status === 'ERROR'
                    ? 'bg-[#F43F5E]'
                    : 'bg-[#64748B]'
              }`}
            />
            {stats.ffmpeg.running
              ? `Activo · PID ${stats.ffmpeg.pid ?? '-'} · ${formatUptime(stats.ffmpeg.uptimeSec)}`
              : stats.ffmpeg.status === 'ERROR'
                ? 'Error'
                : 'En espera'}
          </span>
        </div>
      </div>

      {isDiskAlert && (
        <div
          role="alert"
          className="mt-2.5 pt-2.5 border-t border-[#F43F5E]/40 flex items-center gap-2 text-xs text-[#FDA4AF] font-semibold"
        >
          <AlertTriangle className="w-4 h-4 text-[#F43F5E] shrink-0" />
          <span>
            Alerta crítica: disco al {diskPct.toFixed(1)}% (libre: {formatBytes(stats.disk.availableBytes)}). Elimina videos antiguos en Contenidos para evitar que el servidor se detenga.
          </span>
        </div>
      )}
    </section>
  );
}
