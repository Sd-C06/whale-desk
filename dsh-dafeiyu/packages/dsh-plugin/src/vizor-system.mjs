/**
 * Cross-platform host telemetry, weather, city search, IP geolocation, and clock routes
 * for dsh-skin-vizor. Loopback-only, read-only, zero external runtime dependencies.
 */

import os from 'node:os';
import { statfsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

const FALLBACK_CITIES = [
  { id: 'cn-bj', name: '北京', en: 'Beijing', admin1: '北京', country: '中国', latitude: 39.9042, longitude: 116.4074, timezone: 'Asia/Shanghai' },
  { id: 'cn-sh', name: '上海', en: 'Shanghai', admin1: '上海', country: '中国', latitude: 31.2304, longitude: 121.4737, timezone: 'Asia/Shanghai' },
  { id: 'cn-hz', name: '杭州', en: 'Hangzhou', admin1: '浙江', country: '中国', latitude: 30.2741, longitude: 120.1551, timezone: 'Asia/Shanghai' },
  { id: 'cn-sz', name: '深圳', en: 'Shenzhen', admin1: '广东', country: '中国', latitude: 22.5431, longitude: 114.0579, timezone: 'Asia/Shanghai' },
  { id: 'cn-gz', name: '广州', en: 'Guangzhou', admin1: '广东', country: '中国', latitude: 23.1291, longitude: 113.2644, timezone: 'Asia/Shanghai' },
  { id: 'cn-cd', name: '成都', en: 'Chengdu', admin1: '四川', country: '中国', latitude: 30.5728, longitude: 104.0668, timezone: 'Asia/Shanghai' },
  { id: 'cn-nj', name: '南京', en: 'Nanjing', admin1: '江苏', country: '中国', latitude: 32.0603, longitude: 118.7969, timezone: 'Asia/Shanghai' },
  { id: 'cn-wh', name: '武汉', en: 'Wuhan', admin1: '湖北', country: '中国', latitude: 30.5928, longitude: 114.3055, timezone: 'Asia/Shanghai' },
  { id: 'cn-xa', name: '西安', en: 'Xian', admin1: '陕西', country: '中国', latitude: 34.3416, longitude: 108.9398, timezone: 'Asia/Shanghai' },
  { id: 'cn-hk', name: '香港', en: 'Hong Kong', admin1: '香港', country: '中国', latitude: 22.3193, longitude: 114.1694, timezone: 'Asia/Hong_Kong' },
  { id: 'cn-tp', name: '台北', en: 'Taipei', admin1: '台湾', country: '中国', latitude: 25.0330, longitude: 121.5654, timezone: 'Asia/Taipei' },
  { id: 'jp-tyo', name: 'Tokyo', en: '东京', admin1: 'Tokyo', country: 'Japan', latitude: 35.6762, longitude: 139.6503, timezone: 'Asia/Tokyo' },
  { id: 'sg-sin', name: 'Singapore', en: '新加坡', admin1: 'Singapore', country: 'Singapore', latitude: 1.3521, longitude: 103.8198, timezone: 'Asia/Singapore' },
  { id: 'us-sf', name: 'San Francisco', en: '旧金山', admin1: 'California', country: 'United States', latitude: 37.7749, longitude: -122.4194, timezone: 'America/Los_Angeles' },
  { id: 'us-ny', name: 'New York', en: '纽约', admin1: 'New York', country: 'United States', latitude: 40.7128, longitude: -74.0060, timezone: 'America/New_York' },
  { id: 'uk-lon', name: 'London', en: '伦敦', admin1: 'England', country: 'United Kingdom', latitude: 51.5074, longitude: -0.1278, timezone: 'Europe/London' },
];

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

const weatherCache = new Map();
let locateCache = null;

async function fetchJson(url, timeoutMs = 10000) {
  const response = await fetch(url, {
    headers: { 'user-agent': 'dsh-skin-vizor/1.0' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error('上游接口返回 ' + response.status);
  return response.json();
}

export async function searchCities(query) {
  const q = String(query || '').trim().slice(0, 100);
  if (!q) return [];
  try {
    const url = 'https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(q) + '&count=8&language=zh&format=json';
    const data = await fetchJson(url, 8000);
    if (Array.isArray(data.results) && data.results.length > 0) {
      return data.results.map((r) => ({
        id: r.id,
        name: r.name,
        admin1: r.admin1 || '',
        country: r.country || '',
        latitude: Number(r.latitude),
        longitude: Number(r.longitude),
        timezone: r.timezone || 'auto',
      }));
    }
  } catch {
    // Fall through to local city matcher
  }
  const lower = q.toLowerCase();
  return FALLBACK_CITIES.filter(
    (c) =>
      c.name.toLowerCase().includes(lower) ||
      (c.en && c.en.toLowerCase().includes(lower)) ||
      c.admin1.toLowerCase().includes(lower) ||
      c.country.toLowerCase().includes(lower),
  );
}

export async function fetchWeather(lat, lon) {
  const key = lat.toFixed(3) + ',' + lon.toFixed(3);
  const old = weatherCache.get(key);
  if (old && Date.now() - old.at < 900000) return old.data;
  const url =
    'https://api.open-meteo.com/v1/forecast?latitude=' +
    encodeURIComponent(lat) +
    '&longitude=' +
    encodeURIComponent(lon) +
    '&current=temperature_2m,relative_humidity_2m,weather_code&daily=weather_code,temperature_2m_max,temperature_2m_min&forecast_days=3&timezone=auto';
  const data = await fetchJson(url, 12000);
  const normalized = { ...data, provider: 'Open-Meteo' };
  weatherCache.set(key, { at: Date.now(), data: normalized });
  return normalized;
}

export async function locateApproximateCity() {
  if (locateCache && Date.now() - locateCache.at < 6 * 3600 * 1000) return locateCache.data;
  const providers = [
    async () => {
      const d = await fetchJson('https://ipwho.is/', 6000);
      if (d && d.success !== false && Number.isFinite(Number(d.latitude)) && Number.isFinite(Number(d.longitude))) {
        return {
          name: d.city || d.region || 'Local',
          admin1: d.region || '',
          country: d.country || '',
          latitude: Number(d.latitude),
          longitude: Number(d.longitude),
          timezone: (d.timezone && d.timezone.id) || Intl.DateTimeFormat().resolvedOptions().timeZone,
          approximate: true,
        };
      }
      return null;
    },
    async () => {
      const d = await fetchJson('https://get.geojs.io/v1/ip/geo.json', 6000);
      if (d && Number.isFinite(Number(d.latitude)) && Number.isFinite(Number(d.longitude))) {
        return {
          name: d.city || d.region || 'Local',
          admin1: d.region || '',
          country: d.country || '',
          latitude: Number(d.latitude),
          longitude: Number(d.longitude),
          timezone: d.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
          approximate: true,
        };
      }
      return null;
    },
  ];
  for (const probe of providers) {
    try {
      const result = await probe();
      if (result) {
        locateCache = { at: Date.now(), data: result };
        return result;
      }
    } catch {}
  }
  throw new Error('自动网络定位暂不可用，请手动搜索城市');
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
        if (url.pathname.endsWith('/cities')) {
          const list = await searchCities(url.searchParams.get('q') || '');
          return send(200, list);
        }
        if (url.pathname.endsWith('/weather')) {
          const lat = Number(url.searchParams.get('latitude'));
          const lon = Number(url.searchParams.get('longitude'));
          if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
            return send(400, { error: 'invalid coordinates' });
          }
          const data = await fetchWeather(lat, lon);
          return send(200, data);
        }
        if (url.pathname.endsWith('/locate')) {
          const city = await locateApproximateCity();
          return send(200, city);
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
