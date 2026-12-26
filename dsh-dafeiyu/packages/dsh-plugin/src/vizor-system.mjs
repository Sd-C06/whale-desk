/**
 * Cross-platform host telemetry and clock routes
 * for dsh-skin-vizor. Loopback-only, read-only, zero external runtime dependencies.
 */

import os from 'node:os';
import { statfsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

let previousCpu = null;
let cachedMetrics = null;
let extras = { disks: [], gpu: null };
let refreshingDisks = false;
let refreshingGpu = false;
let lastDiskAt = 0;
let lastGpuAt = 0;

function sampleCpuPercent() {
  const cpus = os.cpus();
  if (!Array.isArray(cpus) || cpus.length === 0) return null;
  let total = 0;
  let idle = 0;
  for (const cpu of cpus) {
    const t = cpu.times;
    total += (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.idle || 0) + (t.irq || 0);
    idle += t.idle || 0;
  }
  let usage = null;
  if (previousCpu && total > previousCpu.total) {
    const dTotal = total - previousCpu.total;
    const dIdle = idle - previousCpu.idle;
    usage = Math.max(0, Math.min(100, 100 * (1 - dIdle / dTotal)));
  }
  previousCpu = { total, idle };
  return usage;
}

async function sampleDisks() {
  if (refreshingDisks || Date.now() - lastDiskAt < 15000) return;
  refreshingDisks = true;
  lastDiskAt = Date.now();
  try {
    if (process.platform === 'win32') {
      try {
        const { stdout } = await exec(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID,FreeSpace,Size | ConvertTo-Json -Compress",
          ],
          { timeout: 10000, windowsHide: true, maxBuffer: 200000 },
        );
        if (stdout && stdout.trim()) {
          let rows = JSON.parse(stdout);
          if (!Array.isArray(rows)) rows = [rows];
          extras.disks = rows
            .filter((d) => d && Number(d.Size) > 0)
            .map((d) => {
              const size = Number(d.Size);
              const free = Number(d.FreeSpace);
              return {
                drive: String(d.DeviceID || '').replace(':', ''),
                free,
                total: size,
                percent: Math.round(100 * (1 - free / size)),
              };
            });
          return;
        }
      } catch {
        // Fallback to Node built-in statfsSync on C:\
        try {
          const st = statfsSync('C:\\');
          const total = st.blocks * st.bsize;
          const free = st.bavail * st.bsize;
          if (total > 0) {
            extras.disks = [{ drive: 'C', free, total, percent: Math.round(100 * (1 - free / total)) }];
          }
        } catch {}
      }
    } else {
      try {
        const { stdout } = await exec('df', ['-kP'], { timeout: 5000, maxBuffer: 200000 });
        const lines = stdout.trim().split('\n').slice(1);
        const seen = new Set();
        const disks = [];
        for (const line of lines) {
          const parts = line.trim().split(/\s+/);
          if (parts.length < 6) continue;
          const fsName = parts[0];
          const totalKb = Number(parts[1]);
          const availKb = Number(parts[3]);
          const mount = parts.slice(5).join(' ');
          if (!fsName.startsWith('/dev/') || !Number.isFinite(totalKb) || totalKb <= 0) continue;
          if (mount.startsWith('/System/Volumes/') && mount !== '/System/Volumes/Data') continue;
          const label = mount === '/System/Volumes/Data' ? 'Macintosh HD' : mount;
          if (seen.has(label)) continue;
          seen.add(label);
          const total = totalKb * 1024;
          const free = Math.max(0, availKb * 1024);
          disks.push({
            drive: label,
            free,
            total,
            percent: Math.round(100 * (1 - free / total)),
          });
          if (disks.length >= 4) break;
        }
        if (disks.length) {
          extras.disks = disks;
          return;
        }
      } catch {}
      try {
        const st = statfsSync('/');
        const total = st.blocks * st.bsize;
        const free = st.bavail * st.bsize;
        if (total > 0) {
          extras.disks = [{ drive: '/', free, total, percent: Math.round(100 * (1 - free / total)) }];
        }
      } catch {}
    }
  } finally {
    refreshingDisks = false;
  }
}

async function sampleGpu() {
  if (refreshingGpu || Date.now() - lastGpuAt < 5000) return;
  refreshingGpu = true;
  lastGpuAt = Date.now();
  try {
    const { stdout } = await exec(
      'nvidia-smi',
      ['--query-gpu=name,temperature.gpu,utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'],
      { timeout: 4000, windowsHide: true, maxBuffer: 200000 },
    );
    const firstLine = (stdout || '').trim().split(/\r?\n/)[0];
    if (firstLine) {
      const [name, temperature, utilization, used, total] = firstLine.split(',').map((s) => s.trim());
      if (name) {
        extras.gpu = {
          name,
          temperature: Number.isFinite(Number(temperature)) ? Number(temperature) : null,
          utilization: Number.isFinite(Number(utilization)) ? Number(utilization) : null,
          used: Number.isFinite(Number(used)) ? Number(used) : null,
          total: Number.isFinite(Number(total)) ? Number(total) : null,
        };
      }
    }
  } catch {
    // Non-NVIDIA GPU or nvidia-smi unavailable — silently omit
  } finally {
    refreshingGpu = false;
  }
}

export async function collectMetricsSnapshot() {
  const total = os.totalmem();
  const free = os.freemem();
  const used = Math.max(0, total - free);
  const cpu = sampleCpuPercent();
  cachedMetrics = {
    at: Date.now(),
    cpu: cpu == null ? (cachedMetrics?.cpu ?? 0) : Number(cpu.toFixed(1)),
    memory: total > 0 ? Number(((used / total) * 100).toFixed(1)) : 0,
    used,
    total,
    uptime: os.uptime(),
    hostname: os.hostname(),
    cpuCores: os.cpus().length,
    platform: process.platform,
    ...extras,
  };
  void sampleDisks();
  void sampleGpu();
  return cachedMetrics;
}

function isLoopback(req) {
  const addr = String(req?.socket?.remoteAddress || '');
  return addr === '' || addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

export const SYSTEM_ROUTE_PREFIX = '/api/dsh-skin-vizor/system';

export function installSystemRoutes(ctx, webServer) {
  const server = webServer ?? ctx?.get?.('webServer') ?? ctx?.webServer;
  if (!server || typeof server.register !== 'function') return () => {};
  // Prime CPU baseline immediately so the first client poll has a real delta
  sampleCpuPercent();
  void collectMetricsSnapshot();
  const timer = setInterval(() => {
    void collectMetricsSnapshot();
  }, 2000);
  timer.unref?.();

  const stopTimer = () => clearInterval(timer);

  const route = {
    kind: 'prefix',
    path: SYSTEM_ROUTE_PREFIX,
    handler: async (req, res) => {
      const send = (code, body) => {
        res.writeHead(code, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        });
        res.end(JSON.stringify(body));
      };
      if (!isLoopback(req)) return send(403, { error: 'loopback only' });
      if (req.method !== 'GET') return send(405, { error: 'GET only' });
      const url = new URL(req.url, 'http://127.0.0.1');
      try {
        if (url.pathname.endsWith('/metrics')) {
          const snap = cachedMetrics || (await collectMetricsSnapshot());
          return send(200, snap);
        }
        if (url.pathname.endsWith('/clock')) {
          return send(200, {
            at: Date.now(),
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          });
        }
        return send(404, { error: 'not found' });
      } catch (e) {
        return send(502, { error: e?.message || String(e) });
      }
    },
  };

  const disposeRoute = server.register(route);
  return () => {
    stopTimer();
    disposeRoute?.();
  };
}
