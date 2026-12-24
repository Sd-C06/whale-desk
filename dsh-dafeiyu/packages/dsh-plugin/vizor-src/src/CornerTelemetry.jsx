import React, { useState, useEffect, useRef } from 'react';
import { GeoGlobe } from './GeoGlobe';
import { RouteParticleView } from './RouteParticleView';
import { apiUrl } from './config';

function formatUptime(seconds) {
  if (seconds == null || seconds < 0) return '待采样';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return `${h}h ${m}m`;
}

const describe = (c) =>
  c === 0 ? '晴' : c <= 3 ? '多云' : c <= 48 ? '雾' : c <= 67 ? '雨' : c <= 77 ? '雪' : c <= 82 ? '阵雨' : c <= 86 ? '阵雪' : '雷雨';

function diskLabel(drive, platform) {
  if (platform && platform !== 'win32') return drive;
  const key = String(drive || '').toUpperCase();
  if (key === 'C') return 'C: 系统盘';
  return `${key}: 本地盘`;
}

async function fetchBridge(endpoint) {
  const response = await fetch(apiUrl('api/dsh-skin-vizor/system/' + endpoint), {
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('数据服务暂不可用 (' + response.status + ')');
  return response.json();
}

async function fetchWeatherWithFallback(lat, lon) {
  try {
    return await fetchBridge('weather?latitude=' + encodeURIComponent(lat) + '&longitude=' + encodeURIComponent(lon));
  } catch {
    const direct =
      'https://api.open-meteo.com/v1/forecast?latitude=' +
      encodeURIComponent(lat) +
      '&longitude=' +
      encodeURIComponent(lon) +
      '&current=temperature_2m,relative_humidity_2m,weather_code&daily=weather_code,temperature_2m_max,temperature_2m_min&forecast_days=3&timezone=auto';
    const res = await fetch(direct, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error('天气接口暂不可用');
    const data = await res.json();
    return { ...data, provider: 'Open-Meteo' };
  }
}

async function searchCityWithFallback(q) {
  try {
    return await fetchBridge('cities?q=' + encodeURIComponent(q));
  } catch {
    const direct =
      'https://geocoding-api.open-meteo.com/v1/search?name=' +
      encodeURIComponent(q) +
      '&count=8&language=zh&format=json';
    const res = await fetch(direct, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error('城市搜索暂不可用');
    const data = await res.json();
    return Array.isArray(data.results) ? data.results : [];
  }
}

export function CornerTelemetry() {
  const weatherPanelRef = useRef(null);
  const [panelSize, setPanelSize] = useState(null);

  useEffect(() => {
    const el = weatherPanelRef.current;
    if (!el) return;
    const measure = () => {
      const b = el.getBoundingClientRect();
      if (b.height > 0) setPanelSize({ height: b.height, width: b.width });
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);

  const [now, setNow] = useState(() => new Date());
  const [sys, setSys] = useState(null);
  const [history, setHistory] = useState([]);
  const [samples, setSamples] = useState([]);
  const [gpuHistory, setGpuHistory] = useState([]);
  const [error, setError] = useState('连接采样接口…');

  const [city, setCity] = useState(() => {
    try {
      const raw = localStorage.getItem('vizor.weather.city');
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });
  const [query, setQuery] = useState('');
  const [options, setOptions] = useState([]);
  const [weather, setWeather] = useState(null);
  const [msg, setMsg] = useState('');
  const [editing, setEditing] = useState(false);

  // 3D Route State
  const [showRoute, setShowRoute] = useState(false);
  const [destQuery, setDestQuery] = useState('');
  const [destOptions, setDestOptions] = useState([]);
  const [destTarget, setDestTarget] = useState(null);
  const [routeData, setRouteData] = useState(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeMsg, setRouteMsg] = useState('');

  // Clock sync with host route
  useEffect(() => {
    let alive = true;
    let offset = 0;
    const tick = () => setNow(new Date(Date.now() + offset));
    const sync = async () => {
      tick();
      try {
        const x = await fetchBridge('clock');
        if (alive && Number.isFinite(x?.at)) {
          offset = x.at - Date.now();
          tick();
        }
      } catch {}
    };
    const onVisible = () => {
      if (!document.hidden) sync();
    };
    sync();
    const t = setInterval(tick, 1000);
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      clearInterval(t);
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // Real-time CPU / RAM / GPU / Disk telemetry polling (2s)
  useEffect(() => {
    let alive = true;
    let busy = false;
    async function poll() {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const x = await Promise.race([
          fetchBridge('metrics'),
          new Promise((_, reject) => setTimeout(() => reject(new Error('采样超时，正在重连…')), 9000)),
        ]);
        if (!Number.isFinite(x?.cpu) || !Number.isFinite(x?.memory) || !Number.isFinite(x?.total)) {
          throw new Error('硬件采样数据无效');
        }
        if (alive) {
          setSys(x);
          setSamples((rows) =>
            [{ at: x.at || Date.now(), cpu: x.cpu, memory: x.memory, gpu: x.gpu?.utilization }, ...rows].slice(0, 12),
          );
          setHistory((h) => [...h.slice(-39), x.cpu]);
          if (x.gpu?.utilization != null) {
            setGpuHistory((g) => [...g.slice(-39), x.gpu.utilization]);
          }
          setError('实时采样 · 2s');
        }
      } catch (e) {
        if (alive) {
          setError(e?.message || '采样暂不可用');
        }
      } finally {
        busy = false;
      }
    }
    poll();
    const t = setInterval(poll, 2000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  function choose(c) {
    setCity(c);
    try {
      localStorage.setItem('vizor.weather.city', JSON.stringify(c));
    } catch {}
    setEditing(false);
    setOptions([]);
    setMsg('');
  }

  async function locateCity() {
    setMsg('正在自动定位城市…');
    try {
      const c = await fetchBridge('locate');
      if (c && Number.isFinite(Number(c.latitude)) && Number.isFinite(Number(c.longitude))) {
        choose(c);
        return;
      }
      throw new Error('未获取到有效城市坐标');
    } catch (e) {
      setMsg(e?.message || '自动定位不可用，请输入城市查询');
      setEditing(true);
    }
  }

  useEffect(() => {
    if (!city) locateCity();
  }, []);

  // Weather polling (15m) with localStorage cache
  useEffect(() => {
    if (!city) return;
    let alive = true;
    setWeather(null);
    try {
      const cached = JSON.parse(localStorage.getItem('vizor.weather.cache') || 'null');
      if (cached?.lat === city.latitude && cached?.lon === city.longitude && cached?.data?.current) {
        setWeather(cached.data);
      }
    } catch {}

    async function load() {
      setMsg('更新天气…');
      try {
        const w = await fetchWeatherWithFallback(city.latitude, city.longitude);
        if (alive) {
          setWeather(w);
          try {
            localStorage.setItem('vizor.weather.cache', JSON.stringify({ lat: city.latitude, lon: city.longitude, data: w }));
          } catch {}
          setMsg('');
        }
      } catch {
        if (alive) setMsg('天气更新失败，可稍后重试');
      }
    }
    load();
    const t = setInterval(load, 900000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [city]);

  async function search(e) {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;
    setMsg('搜索城市…');
    try {
      const r = await searchCityWithFallback(q);
      setOptions(r);
      setMsg(r.length ? '请选择城市' : '未找到，请尝试城市拼音或英文');
    } catch {
      setMsg('城市查询暂不可用，请稍后重试');
    }
  }

  async function searchDestination(e) {
    e.preventDefault();
    const q = destQuery.trim();
    if (!q) return;
    setRouteMsg('检索目的地坐标…');
    setDestOptions([]);
    try {
      let list = [];
      try {
        const local = await searchCityWithFallback(q);
        if (Array.isArray(local) && local.length > 0) {
          list = local.map((item) => ({
            name: item.name,
            admin: `${item.admin1 || ''} ${item.country || ''}`.trim(),
            lat: Number(item.latitude),
            lon: Number(item.longitude),
          }));
        }
      } catch {}

      if (list.length === 0) {
        const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(q)}&limit=5`;
        const res = await fetch(url, {
          headers: { 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' },
          signal: AbortSignal.timeout(6000),
        });
        if (res.ok) {
          const data = await res.json();
          list = data.map((d) => ({
            name: d.display_name.split(',')[0],
            admin: d.display_name,
            lat: parseFloat(d.lat),
            lon: parseFloat(d.lon),
          }));
        }
      }

      if (list.length > 0) {
        setDestOptions(list);
        setRouteMsg('请选择目标点');
      } else {
        setRouteMsg('未检索到匹配位置，请尝试更详细的名称');
      }
    } catch {
      setRouteMsg('目的地检索超时，请重试');
    }
  }

  async function selectDestination(dest) {
    setDestTarget(dest);
    setDestOptions([]);
    setRouteLoading(true);
    setRouteMsg(`正在规划前往「${dest.name}」的路线…`);

    const startLon = Number(city?.longitude) || 116.4074;
    const startLat = Number(city?.latitude) || 39.9042;

    try {
      const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${startLon},${startLat};${dest.lon},${dest.lat}?overview=full&geometries=geojson`;
      const res = await fetch(osrmUrl, { signal: AbortSignal.timeout(9000) });
      if (res.ok) {
        const json = await res.json();
        if (json.routes && json.routes.length > 0) {
          const r = json.routes[0];
          setRouteData({
            points: r.geometry.coordinates,
            distance: r.distance,
            duration: r.duration,
          });
          setRouteMsg('');
          setShowRoute(true);
          return;
        }
      }
      throw new Error('OSRM 未返回有效路径');
    } catch {
      const segCount = 40;
      const pts = [];
      for (let i = 0; i <= segCount; i++) {
        const t = i / segCount;
        pts.push([startLon + (dest.lon - startLon) * t, startLat + (dest.lat - startLat) * t]);
      }
      setRouteData({
        points: pts,
        distance: Math.hypot((dest.lon - startLon) * 111000, (dest.lat - startLat) * 111000),
        duration: null,
      });
      setRouteMsg('已切换为直线轨迹');
      setShowRoute(true);
    } finally {
      setRouteLoading(false);
    }
  }

  const startPoint = {
    name: city?.name || '当前参考点',
    lat: Number(city?.latitude) || 39.9042,
    lon: Number(city?.longitude) || 116.4074,
  };

  return (
    <>
      <section ref={weatherPanelRef} className="vz-weather-panel" aria-label="时间和天气">
        <div className="vz-widget-caption">
          <i /> LOCAL NODE <span>位置 / 路线</span>
        </div>
        <div className="vz-clock">
          {now.toLocaleTimeString('zh-CN', { hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' })}
        </div>
        <div className="vz-date">{now.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })}</div>

        <GeoGlobe city={city} />

        {city && !editing && (
          <div className="vz-geo-actions">
            <button type="button" className="vz-city" onClick={() => setEditing(true)}>
              {city.name}
              {city.approximate ? '（网络定位）' : ''} · 更换城市 ↗
            </button>
            <button
              type="button"
              className={`vz-route-btn ${showRoute ? 'active' : ''}`}
              onClick={() => setShowRoute((v) => !v)}
              title="输入目的地并生成 3D 粒子路线"
            >
              {showRoute ? '收起 3D 路线 −' : '3D 粒子路线 +'}
            </button>
          </div>
        )}

        {showRoute && (
          <div className="vz-route-query-box">
            <form onSubmit={searchDestination}>
              <input
                aria-label="目的地"
                placeholder="输入目的地（如: 上海 / Tokyo）"
                value={destQuery}
                onChange={(e) => setDestQuery(e.target.value)}
                maxLength={60}
              />
              <button type="submit" disabled={routeLoading}>
                {routeLoading ? '计算…' : '路线'}
              </button>
            </form>
            {routeMsg && <div className="vz-route-status">{routeMsg}</div>}
            {destOptions.length > 0 && (
              <div className="vz-dest-options">
                {destOptions.map((opt, i) => (
                  <button type="button" key={i} onClick={() => selectDestination(opt)} className="vz-dest-opt-btn">
                    <strong>{opt.name}</strong>
                    <small>{opt.admin}</small>
                  </button>
                ))}
              </div>
            )}
            {routeData && (
              <RouteParticleView start={startPoint} target={destTarget} route={routeData} onClose={() => setShowRoute(false)} />
            )}
          </div>
        )}

        {(!city || editing) && (
          <form onSubmit={search}>
            <input
              aria-label="城市"
              placeholder="输入城市或拼音"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              maxLength={60}
            />
            <button type="submit">查询</button>
            <button type="button" onClick={locateCity}>
              自动定位
            </button>
            {options.map((c) => (
              <button type="button" key={c.id || c.name} onClick={() => choose(c)}>
                {c.name} · {c.admin1} {c.country}
              </button>
            ))}
          </form>
        )}

        {weather?.current && (
          <>
            <div className="vz-weather-now">
              <b>{Math.round(weather.current.temperature_2m)}°</b>
              <span>
                {describe(weather.current.weather_code)}
                <small>湿度 {weather.current.relative_humidity_2m}%</small>
              </span>
            </div>
            {Array.isArray(weather.daily?.time) && (
              <div className="vz-forecast">
                {weather.daily.time.slice(0, 3).map((d, i) => (
                  <div key={d}>
                    <span>{['今天', '明天', '后天'][i]}</span>
                    <b>{describe(weather.daily.weather_code[i])}</b>
                    <small>
                      {Math.round(weather.daily.temperature_2m_min[i])}° / {Math.round(weather.daily.temperature_2m_max[i])}°
                    </small>
                  </div>
                ))}
              </div>
            )}
            <footer>
              {weather.provider || 'Open-Meteo'} · {String(weather.current.time || '').slice(11, 16) || '最近'} 更新 ·{' '}
              {weather.timezone || city?.timezone || '当地时间'}
            </footer>
          </>
        )}
        {msg && <p>{msg}</p>}
      </section>

      <section
        className="vz-sys-panel"
        aria-label="系统硬件实时遥测"
        style={panelSize ? { height: panelSize.height, width: panelSize.width } : undefined}
      >
        <div className="vz-widget-caption">
          <i /> SYSTEM NODE <span>硬件 / 遥测</span>
        </div>
        <div className="vz-clock">
          {sys?.cpu != null ? Math.round(sys.cpu) : '—'}
          <em>%</em>
        </div>
        <div className="vz-date">
          CPU 负载 · {sys?.hostname || '本机'} · 已运行 {formatUptime(sys?.uptime)}
        </div>

        <div className="vz-geo vz-sys-chart">
          <svg viewBox="0 0 220 64" preserveAspectRatio="none" aria-label="CPU 与 GPU 负载历史">
            <path d="M0 63H220M0 32H220M0 1H220" stroke="#adcfe31a" fill="none" />
            <polyline
              fill="none"
              stroke="#9cdef1"
              strokeWidth="1.4"
              points={history.map((v, i) => `${(i * 220) / 39},${63 - v * 0.62}`).join(' ')}
            />
            <polyline
              fill="none"
              stroke="#ffd27d"
              strokeWidth="1.1"
              points={gpuHistory.map((v, i) => `${(i * 220) / 39},${63 - v * 0.62}`).join(' ')}
            />
          </svg>
          <div className="vz-geo-name">
            <i />
            负载曲线
            <small>CPU 峰值 {history.length ? Math.round(Math.max(...history)) : '—'}% · GPU 金线</small>
          </div>
          <div className="vz-geo-source">
            {sys?.gpu?.name || 'GPU 采样待检测'}
            {sys?.gpu?.temperature != null ? ` · ${sys.gpu.temperature}°C` : ''}
          </div>
        </div>

        <div className="vz-weather-now">
          <b>{sys?.memory != null ? Math.round(sys.memory) : '—'}%</b>
          <span>
            内存
            <small>
              {sys ? `已用 ${(sys.used / 1073741824).toFixed(1)} / ${(sys.total / 1073741824).toFixed(1)} GB` : '待采样'}
            </small>
          </span>
        </div>

        <div className="vz-forecast">
          <div>
            <span>CPU</span>
            <b>{sys?.cpu != null ? Math.round(sys.cpu) + '%' : '—'}</b>
            <small>{sys?.cpuCores != null ? `${sys.cpuCores} 线程` : '—'}</small>
          </div>
          <div>
            <span>内存</span>
            <b>{sys?.memory != null ? Math.round(sys.memory) + '%' : '—'}</b>
            <small>{sys ? `余 ${((sys.total - sys.used) / 1073741824).toFixed(1)} GB` : '—'}</small>
          </div>
          <div>
            <span>GPU</span>
            <b>{sys?.gpu?.utilization != null ? Math.round(sys.gpu.utilization) + '%' : '—'}</b>
            <small>{sys?.gpu?.total ? `显存 ${(sys.gpu.used / 1024).toFixed(1)}/${(sys.gpu.total / 1024).toFixed(0)}G` : '—'}</small>
          </div>
        </div>

        <div className="vz-geo-coords vz-sys-rows">
          {sys?.disks?.length ? (
            sys.disks.slice(0, 4).map((d) => (
              <span key={d.drive}>
                {diskLabel(d.drive, sys.platform)}
                <b>
                  {Math.round(d.free / 1073741824)} GB 可用 · {d.percent}%
                </b>
              </span>
            ))
          ) : (
            <span>
              存储<b>待采样</b>
            </span>
          )}
          <span>
            最近采样<b>{sys?.at ? new Date(sys.at).toLocaleTimeString('zh-CN', { hour12: false }) : '—'}</b>
          </span>
        </div>

        <div className="vz-stream-fill" aria-label="实时硬件采样数据流">
          <div className="vz-stream-title">
            <span>
              <i /> TELEMETRY STREAM
            </span>
            <b>{sys ? 'LIVE' : 'WAIT'}</b>
          </div>
          <div className="vz-stream-bus" aria-hidden="true">
            {['CPU', 'RAM', 'GPU'].map((label, i) => (
              <div className={'vz-stream-lane lane-' + i} key={label}>
                <span>{label}</span>
                <div>
                  <i />
                  <b />
                  <em />
                </div>
                <strong>
                  {[sys?.cpu, sys?.memory, sys?.gpu?.utilization][i] != null
                    ? Math.round([sys?.cpu, sys?.memory, sys?.gpu?.utilization][i]) + '%'
                    : '—'}
                </strong>
              </div>
            ))}
          </div>
          <div className="vz-stream-columns">
            <span>采样时间</span>
            <span>CPU</span>
            <span>RAM</span>
            <span>GPU</span>
          </div>
          <div className="vz-stream-log">
            {samples.length ? (
              samples.map((row, i) => (
                <div className="vz-stream-row" key={String(row.at) + '-' + i} style={{ opacity: Math.max(0.36, 1 - i * 0.055) }}>
                  <time>{new Date(row.at).toLocaleTimeString('zh-CN', { hour12: false })}</time>
                  {[row.cpu, row.memory, row.gpu].map((v, j) => (
                    <span key={j}>
                      {v != null ? Number(v).toFixed(1) : '—'}
                      <small>%</small>
                    </span>
                  ))}
                </div>
              ))
            ) : (
              <div className="vz-stream-wait">等待硬件采样接入…</div>
            )}
          </div>
          <div className="vz-stream-bottom">
            <span>本机遥测 / 2s 更新</span>
            <i />
            <i />
            <i />
            <span>DATA FLOW</span>
          </div>
        </div>
        <footer>{sys ? '● 实时采样 · CPU/内存 2s · GPU 5s' : '○ ' + error}</footer>
      </section>
    </>
  );
}
