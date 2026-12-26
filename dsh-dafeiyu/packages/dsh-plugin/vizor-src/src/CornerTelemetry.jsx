import { InlineAlert } from './devMode';
import React, { useState, useEffect } from 'react';
import { AgendaPanel } from './AgendaPanel';
import { apiUrl } from './config';

function formatUptime(seconds) {
  if (seconds == null || seconds < 0) return '待采样';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return `${h}h ${m}m`;
}

function diskLabel(drive, platform) {
  if (platform && platform !== 'win32') return drive;
  const key = String(drive || '').toUpperCase();
  if (key === 'C') return 'C: 系统盘';
  return `${key}: 本地盘`;
}

async function fetchBridge(endpoint, signal) {
  const response = await fetch(apiUrl('api/dsh-skin-vizor/system/' + endpoint), {
    cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(9000)]),
  });
  if (!response.ok) throw new Error('数据服务暂不可用 (' + response.status + ')');
  return response.json();
}

export function CornerTelemetry({ onSummary, spacePrefs, soulMeta, paused }) {
  return <>
    {spacePrefs.showRightRail && <AgendaPanel paused={paused} onSummary={onSummary} soulMeta={soulMeta}/>}
    {spacePrefs.showLeftRail && <LocalStatus paused={paused}/>}
  </>;
}

function LocalStatus({ paused }) {
  const [sys, setSys] = useState(null);
  const [history, setHistory] = useState([]);
  const [samples, setSamples] = useState([]);
  const [gpuHistory, setGpuHistory] = useState([]);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (paused) return;
    let alive = true;
    const abort = new AbortController();
    let busy = false;
    async function poll() {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const x = await fetchBridge('metrics', abort.signal);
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
          setError(null);
        }
      } catch (e) {
        if (alive) {
          setError(e);
        }
      } finally {
        busy = false;
      }
    }
    poll();
    const t = setInterval(poll, 2000);
    return () => {
      alive = false;
      abort.abort();
      clearInterval(t);
    };
  }, [paused]);

  return (
      <section
        className="vz-sys-panel"
        aria-label="系统硬件实时遥测"
      >
        <div className="vz-widget-caption">
          <i /> 本机状态
        </div>
        <div className="vz-clock">
          {sys?.cpu != null ? Math.round(sys.cpu) : '—'}
          <em>%</em>
        </div>
        <div className="vz-date">
          CPU 负载 · {sys?.hostname || '本机'} · 已运行 {formatUptime(sys?.uptime)}
        </div>

        <div className="vz-hardware vz-sys-chart">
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
          <div className="vz-hardware-name">
            <i />
            负载曲线
            <small>CPU 峰值 {history.length ? Math.round(Math.max(...history)) : '—'}% · GPU 金线</small>
          </div>
          <div className="vz-hardware-source">
            {sys?.gpu?.name || 'GPU 采样待检测'}
            {sys?.gpu?.temperature != null ? ` · ${sys.gpu.temperature}°C` : ''}
          </div>
        </div>

        <div className="vz-memory-now">
          <b>{sys?.memory != null ? Math.round(sys.memory) : '—'}%</b>
          <span>
            内存
            <small>
              {sys ? `已用 ${(sys.used / 1073741824).toFixed(1)} / ${(sys.total / 1073741824).toFixed(1)} GB` : '待采样'}
            </small>
          </span>
        </div>

        <div className="vz-utilization">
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

        <div className="vz-hardware-coords vz-sys-rows">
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
              <i /> 实时负载
            </span>
            <b>{sys ? '实时' : '等待'}</b>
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
            <span>采样记录</span>
          </div>
        </div>
        {error ? <InlineAlert source="本机状态" rawError={error} message="暂时读不到本机状态，稍后会自动重试。"/> :
          <footer>{sys ? '● 实时采样 · CPU/内存 2s · GPU 5s' : '正在读取本机状态…'}</footer>}
      </section>
  );
}
