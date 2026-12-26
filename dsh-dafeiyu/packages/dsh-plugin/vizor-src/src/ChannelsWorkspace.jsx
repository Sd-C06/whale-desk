import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { requestDafeiyu } from './config';
import { InlineAlert, useDevMode } from './devMode';
import {
  buildAccountLabelMap,
  cleanAccountLabel,
  cleanChatDisplayName,
  cleanPersonDisplayName,
  clockFmt,
  formatBj,
  isTechnicalId,
  safeClientError,
} from './agendaHelpers';

const TIER_OPTIONS = [
  ['5m', '5 分钟'],
  ['10m', '10 分钟'],
  ['30m', '30 分钟'],
  ['3h', '3 小时'],
  ['daily', '每日定时'],
  ['archive_only', '仅归档'],
  ['custom', '自定义间隔…'],
];
const TIER_LABELS = Object.fromEntries(TIER_OPTIONS);
const TIER_DELAYS = { '5m': 300, '10m': 600, '30m': 1800, '3h': 10800, archive_only: 0 };
// Persist client-aborted mutation reconciliation across temporary unmounts (e.g. module switch mid-save).
let pendingAbortedSync = null;

const GAP_REASONS = {
  onebot_6201_disconnected: 'QQ 主号连接中断',
  no_screen_overlap: '画面衔接断开',
  collector_pause: '采集暂停空窗',
  window_unavailable: '采集窗口不可用',
  sleep_gap: '设备休眠空窗',
  disconnect: '连接中断',
  connection_lost: '连接中断',
  collector_restart: '采集器重启',
  ocr_failed: '画面识别失败',
};

const WX_MODES = {
  primary: '主屏',
  offscreen: '虚拟离屏',
  minimized: '最小化',
  missing: '未找到窗口',
  unknown: '状态未知',
};

const WX_STATUS_LABELS = {
  watching: '观察中',
  switching: '切换会话中',
  waiting: '等待会话',
  different_chat: '其他会话',
  user_control: '用户接管',
  window_unavailable: '窗口不可读',
  receiver_unbound: '接收号未绑定',
  receiver_not_found: '未找到接收号',
  muted: '已静音',
  unverified: '待核实',
};

const WX_SCROLL_REASONS = {
  success: '成功',
  user_takeover: '用户接管中断',
  window_changed: '窗口变化',
  title_changed: '会话变化',
  receiver_changed: '接收号变化',
  bottom_changed: '底屏变化',
  timeout: '超时',
  no_motion: '页面未移动',
  page_ambiguous: '翻页重叠不明',
  anchor_ambiguous: '历史锚点不唯一',
  author_unknown: '作者未知',
  mute_conflict: '静音状态冲突',
  page_limit: '达到页数上限',
};

const monitored = p => Boolean(p?.allow_extract && p.tier !== 'archive_only');
const fmtInt = v => (Number.isFinite(Number(v)) ? Number(v).toLocaleString('zh-CN') : '—');
const platformName = p => (p === 'qq' ? 'QQ' : p === 'wechat' ? '微信' : 'ClawBot');

function CountdownLabel({ at, paused }) {
  const [left, setLeft] = useState(() => Math.max(0, Math.round((Date.parse(at) - Date.now()) / 1000)));
  useEffect(() => {
    if (paused) return;
    const update = () => setLeft(Math.max(0, Math.round((Date.parse(at) - Date.now()) / 1000)));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [at, paused]);
  if (!Number.isFinite(Date.parse(at))) return <small>无待处理窗口</small>;
  if (left <= 0) return <span className="vz-badge vz-badge-warn">即将触发</span>;
  const h = Math.floor(left / 3600);
  const m = Math.floor((left % 3600) / 60);
  const s = left % 60;
  return <small className="vz-ws-countdown">倒计时 {h ? `${h}h ${m}m` : `${m}m ${String(s).padStart(2, '0')}s`}</small>;
}

function captureSummary(wx, health) {
  const age = Date.now() - Date.parse(wx?.diagnostics?.scan_at ?? health?.heartbeat_at ?? '');
  const fresh = Boolean(wx?.available && Number.isFinite(age) && age >= 0 && age < 45_000);
  const label = !fresh
    ? '未检测到活跃采集心跳'
    : wx.collector_status === 'user_control'
      ? '用户接管中'
      : wx.mode === 'minimized' || wx.mode === 'missing'
        ? '微信窗口不可读'
        : WX_STATUS_LABELS[wx.collector_status ?? ''] ?? '采集运行中';
  return {
    fresh,
    label,
    watching: fresh && wx.collector_status === 'watching' && (wx.mode === 'offscreen' || wx.mode === 'primary'),
    engine: fresh ? (wx.diagnostics ? wx.diagnostics.engine : health?.engine) : null,
  };
}

function DomainPicker({ groups, selected, setSelected, creating, setCreating, newName, setNewName, newKind, setNewKind, disabled }) {
  return (
    <fieldset className="vz-ws-fieldset">
      <legend>关联主题域（可多选）</legend>
      <div className="vz-ws-pills">
        {groups.map(g => {
          const checked = selected.includes(g.group_id);
          return (
            <label key={g.group_id} className={`vz-ws-checkpill ${checked ? 'active' : ''}`}>
              <input
                type="checkbox"
                disabled={disabled}
                checked={checked}
                onChange={() => setSelected(checked ? selected.filter(id => id !== g.group_id) : [...selected, g.group_id])}
              />
              {g.name}
            </label>
          );
        })}
        <button type="button" disabled={disabled} aria-pressed={creating} onClick={() => setCreating(!creating)}>
          + 新建主题域
        </button>
      </div>
      {creating && (
        <div className="vz-ws-inline-form">
          <input
            aria-label="新主题域名称"
            placeholder="新主题域名称"
            disabled={disabled}
            value={newName}
            onChange={e => setNewName(e.target.value)}
            required
          />
          <input
            aria-label="新主题域类型"
            placeholder="类型（如 社团 / 课程 / 项目）"
            disabled={disabled}
            value={newKind}
            onChange={e => setNewKind(e.target.value)}
            required
          />
        </div>
      )}
    </fieldset>
  );
}

function PolicyDetailForm({ p, groups, peers, normalBudget, importantBudget, busy, devMode, onSavePolicy, onSaveAlias }) {
  const [tier, setTier] = useState(p.tier);
  const [minutes, setMinutes] = useState(() => String(Math.max(1, Math.round((p.delay_s || 900) / 60))));
  const [daily, setDaily] = useState(() => (p.tier === 'daily' ? (p.daily_run_hhmm ?? '') : '21:30'));
  const [hints, setHints] = useState(() => p.group_ids ?? (p.group_id ? [p.group_id] : []));
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newKind, setNewKind] = useState('general');
  const [budget, setBudget] = useState('');
  const [customBudget, setCustomBudget] = useState(() => String(Math.max(1000, p.daily_token_limit ?? normalBudget)));
  const policyDirty = useRef(false);
  const rawDisplayIsTech =
    !devMode &&
    Boolean(p.display_name) &&
    ((p.conversation_id && p.display_name === p.conversation_id && !/[\u4e00-\u9fff]/.test(p.display_name)) ||
      isTechnicalId(p.display_name));
  const [displayName, setDisplayName] = useState(rawDisplayIsTech ? '' : p.display_name || '');
  const nameDirty = useRef(false);
  const aliasDirty = useRef(false);
  const [aliasTarget, setAliasTarget] = useState(p.alias_of_scope_key || '');

  useEffect(() => {
    if (!policyDirty.current) {
      setTier(p.tier);
      setMinutes(String(Math.max(1, Math.round((p.delay_s || 900) / 60))));
      setDaily(p.tier === 'daily' ? (p.daily_run_hhmm ?? '') : '21:30');
      setHints(p.group_ids ?? (p.group_id ? [p.group_id] : []));
      setCreating(false);
      setNewName('');
      setNewKind('general');
      setBudget('');
      setCustomBudget(String(Math.max(1000, p.daily_token_limit ?? normalBudget)));
    }
  }, [p.policy_version, p.tier, p.delay_s, p.daily_run_hhmm, p.daily_token_limit, p.group_id, p.group_ids, normalBudget]);

  useEffect(() => {
    if (!aliasDirty.current) {
      setAliasTarget(p.alias_of_scope_key || '');
    }
  }, [p.policy_version, p.alias_of_scope_key]);

  useEffect(() => {
    if (!devMode) {
      setDisplayName(cur => {
        const trimmed = cur.trim();
        const matchesRaw =
          Boolean(trimmed) &&
          ((p.conversation_id && trimmed === p.conversation_id && !/[\u4e00-\u9fff]/.test(trimmed)) ||
            trimmed === p.scope_key ||
            isTechnicalId(trimmed));
        if (matchesRaw || (!nameDirty.current && rawDisplayIsTech)) {
          nameDirty.current = false;
          return '';
        }
        return cur;
      });
    } else if (!nameDirty.current) {
      setDisplayName(p.display_name || '');
    }
  }, [devMode, p.display_name, p.conversation_id, p.scope_key, rawDisplayIsTech]);

  async function applyPreset(preset) {
    const map = {
      important: { tier: '5m', delay_s: 300, daily_run_hhmm: null, daily_token_limit: importantBudget, allow_extract: true },
      normal: { tier: '30m', delay_s: 1800, daily_run_hhmm: null, daily_token_limit: normalBudget, allow_extract: true },
      daily: { tier: 'daily', delay_s: 0, daily_run_hhmm: '21:30', daily_token_limit: normalBudget, allow_extract: true },
      archive: { tier: 'archive_only', delay_s: 0, daily_run_hhmm: null, daily_token_limit: p.daily_token_limit, allow_extract: false },
    }[preset];
    const ok = await onSavePolicy({ ...p, ...map });
    if (ok) {
      policyDirty.current = false;
      setTier(map.tier);
      setDaily(map.tier === 'daily' ? (map.daily_run_hhmm ?? '') : '21:30');
      setBudget('');
    }
  }

  async function submitPolicy(e) {
    e.preventDefault();
    if (busy) return;
    const dailyRun = tier === 'daily' ? daily || null : null;
    const limit =
      budget === '__unlimited__'
        ? null
        : budget === '__custom__'
          ? Number(customBudget)
          : budget
            ? Number(budget)
            : p.daily_token_limit;
    const delay =
      tier === 'custom'
        ? Math.max(1, Number(minutes) || 15) * 60
        : TIER_DELAYS[tier] ?? (tier === 'daily' && !dailyRun ? (p.tier === 'daily' && p.delay_s > 0 ? p.delay_s : 86400) : 0);
    const nextAllowExtract =
      tier === 'archive_only' ? false : tier !== p.tier ? true : Boolean(p.allow_extract);
    const ok = await onSavePolicy({
      ...p,
      tier,
      delay_s: delay,
      daily_run_hhmm: dailyRun,
      group_id: hints[0] ?? null,
      group_ids: hints,
      ...(creating && newName.trim() ? { new_group: { name: newName.trim(), topic_kind: newKind.trim() || 'general' } } : {}),
      allow_extract: nextAllowExtract,
      daily_token_limit: limit,
    });
    if (ok) {
      policyDirty.current = false;
      setBudget('');
      setCreating(false);
      setNewName('');
    }
  }

  async function submitAlias(e) {
    e.preventDefault();
    if (busy || !displayName.trim()) return;
    const ok = await onSaveAlias({
      scope_key: p.scope_key,
      display_name: displayName.trim(),
      alias_of_scope_key: aliasTarget || null,
    });
    if (ok) {
      nameDirty.current = false;
      aliasDirty.current = false;
    }
  }

  const pausedWithSchedule = !monitored(p) && p.tier !== 'archive_only';
  const activePreset =
    !monitored(p) && p.tier === 'archive_only' && (p.delay_s ?? 0) === 0 && !p.daily_run_hhmm && !p.allow_extract
      ? 'archive'
      : monitored(p) && p.tier === '5m' && (p.delay_s ?? 300) === 300 && !p.daily_run_hhmm && p.daily_token_limit === importantBudget && Boolean(p.allow_extract)
        ? 'important'
        : monitored(p) && p.tier === '30m' && (p.delay_s ?? 1800) === 1800 && !p.daily_run_hhmm && p.daily_token_limit === normalBudget && Boolean(p.allow_extract)
          ? 'normal'
          : monitored(p) && p.tier === 'daily' && (p.delay_s ?? 0) === 0 && p.daily_run_hhmm === '21:30' && p.daily_token_limit === normalBudget && Boolean(p.allow_extract)
            ? 'daily'
            : '';

  return (
    <div className="vz-ch-sheet-sections">
      <section className="vz-ws-card vz-ch-section" aria-label="快捷监控档位">
        <div className="vz-ws-group-head">
          <h4>一键预设档位</h4>
          {pausedWithSchedule ? (
            <span className="vz-badge vz-badge-warn" data-paused-schedule="1">
              已暂停（保留原排期）
            </span>
          ) : (
            <small className="vz-ws-hint">点击立即生效</small>
          )}
        </div>
        <div className="vz-preset-grid">
          <button
            type="button"
            className={`vz-preset-tile ${activePreset === 'important' ? 'active' : ''}`}
            disabled={busy}
            onClick={() => void applyPreset('important')}
          >
            <strong>重要会话</strong>
            <small>5 分钟 · {fmtInt(importantBudget)}</small>
          </button>
          <button
            type="button"
            className={`vz-preset-tile ${activePreset === 'normal' ? 'active' : ''}`}
            disabled={busy}
            onClick={() => void applyPreset('normal')}
          >
            <strong>普通会话</strong>
            <small>30 分钟 · {fmtInt(normalBudget)}</small>
          </button>
          <button
            type="button"
            className={`vz-preset-tile ${activePreset === 'daily' ? 'active' : ''}`}
            disabled={busy}
            onClick={() => void applyPreset('daily')}
          >
            <strong>闲聊省钱</strong>
            <small>每日 21:30 · {fmtInt(normalBudget)}</small>
          </button>
          <button
            type="button"
            className={`vz-preset-tile ${activePreset === 'archive' ? 'active' : ''}`}
            disabled={busy}
            onClick={() => void applyPreset('archive')}
          >
            <strong>仅归档</strong>
            <small>{pausedWithSchedule ? '0 Token · 改为仅归档' : '0 Token · 不提取'}</small>
          </button>
        </div>
      </section>

      <form className="vz-ws-card vz-ws-form-grid vz-ch-section" onSubmit={e => void submitPolicy(e)}>
        <div className="vz-ws-group-head vz-ws-span-all">
          <h4>排期、预算与主题域</h4>
          <button type="submit" className="vz-btn-primary" disabled={busy}>
            保存策略
          </button>
        </div>
        <label>
          <span>触发档位</span>
          <select
            disabled={busy}
            value={tier}
            onChange={e => {
              const nextTier = e.target.value;
              policyDirty.current = true;
              setTier(nextTier);
              if (nextTier === 'daily' && p.tier !== 'daily' && !daily) setDaily('21:30');
            }}
          >
            {TIER_OPTIONS.map(([v, lbl]) => (
              <option key={v} value={v}>
                {lbl}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>每日 Token 预算</span>
          <select
            disabled={busy}
            value={budget}
            onChange={e => {
              policyDirty.current = true;
              setBudget(e.target.value);
            }}
          >
            <option value="">当前额度 · {p.daily_token_limit === null ? '无上限' : fmtInt(p.daily_token_limit)}</option>
            <option value={String(normalBudget)}>普通 · {fmtInt(normalBudget)}</option>
            <option value={String(importantBudget)}>重要 · {fmtInt(importantBudget)}</option>
            <option value="__unlimited__">无上限（不熔断）</option>
            <option value="__custom__">自定义数值…</option>
          </select>
        </label>
        {tier === 'custom' && (
          <label>
            <span>自定义间隔（分钟）</span>
            <input
              type="number"
              min={1}
              step={1}
              required
              disabled={busy}
              value={minutes}
              onChange={e => {
                policyDirty.current = true;
                setMinutes(e.target.value);
              }}
            />
          </label>
        )}
        {tier === 'daily' && (
          <label className="vz-ws-span-all">
            <span>每日执行时间（北京时间，留空按 24 小时滚动）</span>
            <input
              type="time"
              disabled={busy}
              value={daily}
              onChange={e => {
                policyDirty.current = true;
                setDaily(e.target.value);
              }}
            />
          </label>
        )}
        {budget === '__custom__' && (
          <label className="vz-ws-span-all">
            <span>自定义预算（Token）</span>
            <input
              type="number"
              min={1000}
              step={1}
              required
              disabled={busy}
              value={customBudget}
              onChange={e => {
                policyDirty.current = true;
                setCustomBudget(e.target.value);
              }}
            />
          </label>
        )}
        <div className="vz-ws-span-all">
          <DomainPicker
            groups={groups}
            selected={hints}
            setSelected={next => {
              policyDirty.current = true;
              setHints(next);
            }}
            creating={creating}
            setCreating={next => {
              policyDirty.current = true;
              setCreating(next);
            }}
            newName={newName}
            setNewName={next => {
              policyDirty.current = true;
              setNewName(next);
            }}
            newKind={newKind}
            setNewKind={next => {
              policyDirty.current = true;
              setNewKind(next);
            }}
            disabled={busy}
          />
        </div>
        {tier === p.tier && !p.allow_extract && p.tier !== 'archive_only' && (
          <p className="vz-ws-hint vz-ws-span-all">
            当前未开启监控（保留原排期档位），仅保存预算或主题域不会自动开启监控；如需启用请点顶部「开启监控」或切换档位。
          </p>
        )}
      </form>

      <form className="vz-ws-card vz-ws-form-grid vz-ch-section" onSubmit={e => void submitAlias(e)}>
        <div className="vz-ws-group-head vz-ws-span-all">
          <h4>名称备注与同平台合并</h4>
          <button type="submit" disabled={busy || !displayName.trim()}>
            保存备注 / 合并
          </button>
        </div>
        <label>
          <span>显示名称 / 备注</span>
          <input
            aria-label="显示名称或备注"
            placeholder={rawDisplayIsTech ? '为该会话起一个易记的名称' : '显示名称 / 备注'}
            disabled={busy}
            value={displayName}
            onChange={e => {
              nameDirty.current = true;
              setDisplayName(e.target.value);
            }}
          />
        </label>
        <label>
          <span>合并至同平台会话</span>
          <select
            aria-label="合并至同平台会话"
            disabled={busy}
            value={aliasTarget}
            onChange={e => {
              aliasDirty.current = true;
              setAliasTarget(e.target.value);
            }}
          >
            <option value="">独立会话视图</option>
            {peers.map(t => (
              <option key={t.scope_key} value={t.scope_key}>
                合并至：{cleanChatDisplayName(t, devMode)}
              </option>
            ))}
          </select>
        </label>
      </form>
    </div>
  );
}

function BatchEditor({ count, groups, normalBudget, importantBudget, busy, onApply }) {
  const [choices, setChoices] = useState({});
  const [daily, setDaily] = useState('21:30');
  const [minutes, setMinutes] = useState('15');
  const [customBudget, setCustomBudget] = useState(String(normalBudget));
  const [hints, setHints] = useState([]);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newKind, setNewKind] = useState('general');

  const setField = (k, v) => setChoices(old => ({ ...old, [k]: v }));
  const hasChange = Object.values(choices).some(Boolean);

  function submit(e) {
    e.preventDefault();
    if (busy || !hasChange) return;
    const patch = {};
    if (choices.monitoring) patch.monitoring = choices.monitoring;
    if (choices.tier) patch.tier = choices.tier;
    if (patch.tier === 'daily') patch.daily_run_hhmm = daily || null;
    if (patch.tier === 'custom') patch.delay_s = Math.max(1, Number(minutes) || 15) * 60;
    if (choices.group) {
      patch.group_hint_mode = choices.group;
      if (choices.group !== 'clear') {
        patch.group_ids = hints;
        if (creating && newName.trim()) patch.new_group = { name: newName.trim(), topic_kind: newKind.trim() || 'general' };
      }
    }
    if (choices.budget) {
      patch.daily_token_limit =
        choices.budget === '__unlimited__'
          ? null
          : Number(choices.budget === '__custom__' ? customBudget : choices.budget);
    }
    if (choices.allow_urgent_check) patch.allow_urgent_check = choices.allow_urgent_check === 'on';
    if (choices.allow_memory_write) patch.allow_memory_write = choices.allow_memory_write === 'on';
    if (choices.discovery_acknowledged) patch.discovery_acknowledged = true;
    if (!Object.keys(patch).length) return;
    void onApply(patch);
  }

  return (
    <form className="vz-ws-card vz-ws-form-grid" aria-label="批量编辑会话策略" onSubmit={submit}>
      <h4 className="vz-ws-span-all">批量精细修改已选 {count} 个会话</h4>
      <label>
        <span>监控状态</span>
        <select disabled={busy} value={choices.monitoring || ''} onChange={e => setField('monitoring', e.target.value)}>
          <option value="">不修改</option>
          <option value="enable">开启监控</option>
          <option value="blacklist">仅归档</option>
          <option value="trash">扔进垃圾桶</option>
        </select>
      </label>
      <label>
        <span>触发档位</span>
        <select disabled={busy} value={choices.tier || ''} onChange={e => setField('tier', e.target.value)}>
          <option value="">不修改</option>
          {TIER_OPTIONS.map(([v, lbl]) => (
            <option key={v} value={v}>
              {lbl}
            </option>
          ))}
        </select>
      </label>
      {choices.tier === 'daily' && (
        <label>
          <span>每日执行时间</span>
          <input type="time" disabled={busy} value={daily} onChange={e => setDaily(e.target.value)} />
        </label>
      )}
      {choices.tier === 'custom' && (
        <label>
          <span>自定义间隔（分钟）</span>
          <input type="number" min={1} step={1} disabled={busy} value={minutes} onChange={e => setMinutes(e.target.value)} />
        </label>
      )}
      <label>
        <span>关联主题域</span>
        <select disabled={busy} value={choices.group || ''} onChange={e => setField('group', e.target.value)}>
          <option value="">不修改</option>
          <option value="replace">设为所选主题域</option>
          <option value="add">追加所选主题域</option>
          <option value="clear">清空主题域</option>
        </select>
      </label>
      <label>
        <span>每日 Token 预算</span>
        <select disabled={busy} value={choices.budget || ''} onChange={e => setField('budget', e.target.value)}>
          <option value="">不修改</option>
          <option value={String(normalBudget)}>普通 · {fmtInt(normalBudget)}</option>
          <option value={String(importantBudget)}>重要 · {fmtInt(importantBudget)}</option>
          <option value="__unlimited__">无上限</option>
          <option value="__custom__">自定义数值…</option>
        </select>
      </label>
      {choices.budget === '__custom__' && (
        <label>
          <span>自定义预算（Token）</span>
          <input type="number" min={1} step={1} disabled={busy} value={customBudget} onChange={e => setCustomBudget(e.target.value)} />
        </label>
      )}
      <label>
        <span>紧急提醒</span>
        <select disabled={busy} value={choices.allow_urgent_check || ''} onChange={e => setField('allow_urgent_check', e.target.value)}>
          <option value="">不修改</option>
          <option value="on">开启</option>
          <option value="off">关闭</option>
        </select>
      </label>
      <label>
        <span>精选记忆写入</span>
        <select disabled={busy} value={choices.allow_memory_write || ''} onChange={e => setField('allow_memory_write', e.target.value)}>
          <option value="">不修改</option>
          <option value="on">开启</option>
          <option value="off">关闭</option>
        </select>
      </label>
      <label>
        <span>新发现提醒</span>
        <select disabled={busy} value={choices.discovery_acknowledged || ''} onChange={e => setField('discovery_acknowledged', e.target.value)}>
          <option value="">不修改</option>
          <option value="known">标记已知晓</option>
        </select>
      </label>
      {(choices.group === 'add' || choices.group === 'replace') && (
        <div className="vz-ws-span-all">
          <DomainPicker
            groups={groups}
            selected={hints}
            setSelected={setHints}
            creating={creating}
            setCreating={setCreating}
            newName={newName}
            setNewName={setNewName}
            newKind={newKind}
            setNewKind={setNewKind}
            disabled={busy}
          />
        </div>
      )}
      <div className="vz-actions vz-ws-span-all">
        <button type="submit" className="vz-btn-primary" disabled={busy || !hasChange}>
          应用到已选 {count} 个会话
        </button>
      </div>
    </form>
  );
}

function RosterPersonCard({ person, allPeople, busy, devMode, onConfirmIdentity, onToggleOwner, onMerge }) {
  const others = allPeople.filter(o => o.person_id !== person.person_id);
  const [mergeTarget, setMergeTarget] = useState(others[0]?.person_id || '');
  const [confirmMerge, setConfirmMerge] = useState(false);

  useEffect(() => {
    if (others.length && !others.some(o => o.person_id === mergeTarget)) {
      setMergeTarget(others[0].person_id);
      setConfirmMerge(false);
    }
  }, [others, mergeTarget]);

  const targetPerson = others.find(o => o.person_id === mergeTarget);
  const personLabel = cleanPersonDisplayName(person, devMode);
  const platCounts = {};
  for (const idRow of person.identities || []) {
    platCounts[idRow.platform] = (platCounts[idRow.platform] || 0) + 1;
  }
  const platSeen = {};

  return (
    <details className="vz-ws-card vz-ws-fold" data-roster-person={person.person_id}>
      <summary className="vz-ws-card-head">
        <div className="vz-ws-title-row">
          <strong className="vz-ws-title">{personLabel}</strong>
          {person.is_owner && <span className="vz-badge vz-badge-ok">本人</span>}
          {person.identities?.some(i => !i.confirmed) && <span className="vz-badge vz-badge-warn">来源未确认</span>}
          <span className="vz-badge vz-badge-brand">{person.org_name || '未分组'}</span>
        </div>
        <small>{person.identities?.length || 0} 个关联账号</small>
      </summary>
      <div className="vz-ws-fold-body">
        <div className="vz-ws-pills">
          {person.identities?.length ? (
            person.identities.map((idRow, idx) => {
              platSeen[idRow.platform] = (platSeen[idRow.platform] || 0) + 1;
              const identityText = devMode
                ? `${platformName(idRow.platform)} · ${idRow.external_sender_id || '未知'}`
                : `${platformName(idRow.platform)}账号${platCounts[idRow.platform] > 1 ? ' ' + platSeen[idRow.platform] : ''}`;
              return (
                <span
                  key={idx}
                  className={`vz-badge ${idRow.platform === 'qq' ? 'vz-badge-qq' : 'vz-badge-wx'}`}
                >
                  {identityText}
                  {idRow.confirmed ? ' · 已确认' : ' · 来源未确认'}
                  {!idRow.confirmed && (
                    <button
                      type="button"
                      className="vz-inline-chip-btn"
                      disabled={busy}
                      onClick={() =>
                        onConfirmIdentity({
                          platform: idRow.platform,
                          account_id: idRow.account_id,
                          external_sender_id: idRow.external_sender_id,
                        })
                      }
                    >
                      确认
                    </button>
                  )}
                </span>
              );
            })
          ) : (
            <small>暂无已绑定账号</small>
          )}
        </div>
        {person.roles?.length > 0 && (
          <div className="vz-ws-pills">
            {person.roles.map((r, idx) => (
              <span key={idx} className="vz-badge vz-badge-ok">
                {r.role_title}
              </span>
            ))}
          </div>
        )}
        <div className="vz-actions">
          <button type="button" disabled={busy} onClick={() => onToggleOwner(person.person_id, !person.is_owner)}>
            {person.is_owner ? '取消本人标记' : '设为本人'}
          </button>
          {others.length > 0 && !confirmMerge && (
            <>
              <select
                aria-label="选择要合并的目标人员"
                disabled={busy}
                value={mergeTarget}
                onChange={e => setMergeTarget(e.target.value)}
              >
                {others.map(o => (
                  <option key={o.person_id} value={o.person_id}>
                    合并至：{cleanPersonDisplayName(o, devMode)}
                    {o.is_owner ? '（本人）' : ''}
                  </option>
                ))}
              </select>
              <button type="button" disabled={busy || !mergeTarget} onClick={() => setConfirmMerge(true)}>
                合并人员…
              </button>
            </>
          )}
          {confirmMerge && targetPerson && (
            <div className="vz-actions" role="group" aria-label="确认合并人员">
              <small>
                确认将「{personLabel}」合并到「{cleanPersonDisplayName(targetPerson, devMode)}」？此操作不可撤销。
              </small>
              <button
                type="button"
                className="vz-btn-danger"
                disabled={busy}
                onClick={() => {
                  setConfirmMerge(false);
                  onMerge(person.person_id, targetPerson.person_id);
                }}
              >
                确认合并
              </button>
              <button type="button" disabled={busy} onClick={() => setConfirmMerge(false)}>
                取消
              </button>
            </div>
          )}
        </div>
      </div>
    </details>
  );
}

export function ChannelsWorkspace({ sub, onSubChange, paused, navSeq = 0, onInspectorChange, embedded = false, platformLock = null }) {
  const [devMode] = useDevMode();
  const resolveTab = value => {
    if (value === 'discoveries' || value === 'trash' || value === 'triage') return 'triage';
    if (value === 'gaps' || value === 'health') return 'health';
    if (value === 'roster') return 'roster';
    return 'policies';
  };
  const [tab, setTab] = useState(() => resolveTab(sub));
  const [triageView, setTriageView] = useState(() => (sub === 'trash' ? 'trash' : 'discoveries'));

  const [data, setData] = useState(null);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [errorState, setErrorState] = useState(null); // { err, scope }
  const [loadError, setLoadError] = useState(null);
  const [feedbackState, setFeedbackState] = useState(null); // { text, scope }
  const [reconcileState, setReconcileState] = useState(null); // { text, scope }

  // Policy filters & batch selection
  const [query, setQuery] = useState('');
  const [platformFilter, setPlatformFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [monitorFilter, setMonitorFilter] = useState('all');
  const [tierFilter, setTierFilter] = useState('all');
  const [selected, setSelected] = useState(() => new Set());
  const [showBatchForm, setShowBatchForm] = useState(false);
  const [showAllTargets, setShowAllTargets] = useState(false);
  const [visibleCount, setVisibleCount] = useState(40);
  const [editingScope, setEditingScope] = useState(null);

  // Health / topic creation
  const [groupName, setGroupName] = useState('');
  const [groupKind, setGroupKind] = useState('');
  const [backlogChoice, setBacklogChoice] = useState({});

  // Roster state
  const [rosterInput, setRosterInput] = useState('');
  const [rosterFilter, setRosterFilter] = useState('');
  const [rosterLoaded, setRosterLoaded] = useState(null);
  const [people, setPeople] = useState([]);
  const [rosterError, setRosterError] = useState(null);
  const [importFormat, setImportFormat] = useState('csv');
  const [importContent, setImportContent] = useState('');

  const mountedRef = useRef(true);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const editingScopeRef = useRef(editingScope);
  editingScopeRef.current = editingScope;
  const viewKey =
    tab === 'policies'
      ? platformLock
        ? 'policies:' + platformLock
        : 'policies:all'
      : tab === 'triage'
        ? 'triage:' + triageView
        : tab;
  const viewKeyRef = useRef(viewKey);
  viewKeyRef.current = viewKey;
  const rosterFilterRef = useRef(rosterFilter);
  rosterFilterRef.current = rosterFilter;
  const accountRegistryRef = useRef(new Map());
  const seq = useRef(0);
  const pending = useRef(null);
  const rosterSeq = useRef(0);
  const rosterPending = useRef(null);
  const actionRef = useRef(null);
  const actionScopeRef = useRef(null);
  const actionViewRef = useRef(null);
  const abortedActionRef = useRef(null);
  const submitting = useRef(false);
  const lastNavSeqRef = useRef(navSeq);

  const openInspector = useCallback(scope => {
    setEditingScope(scope);
    setFeedbackState(old => (old && old.scope && old.scope !== scope ? null : old));
    setErrorState(old => (old && old.scope && old.scope !== scope ? null : old));
  }, []);
  const closeInspector = useCallback(() => {
    const prev = editingScopeRef.current;
    setEditingScope(null);
    if (prev) {
      setFeedbackState(old => (old && old.scope === prev ? null : old));
      setErrorState(old => (old && old.scope === prev ? null : old));
      setReconcileState(old => (old && old.scope === prev ? null : old));
    }
  }, []);

  useEffect(
    () => () => {
      mountedRef.current = false;
      seq.current += 1;
      rosterSeq.current += 1;
      pending.current?.abort();
      rosterPending.current?.abort();
      if (actionRef.current) {
        pendingAbortedSync = { scope: actionScopeRef.current, view: actionViewRef.current };
        actionRef.current.abort();
      }
      actionRef.current = null;
      actionScopeRef.current = null;
      actionViewRef.current = null;
      submitting.current = false;
    },
    [],
  );

  useEffect(() => {
    const navChanged = navSeq !== lastNavSeqRef.current;
    lastNavSeqRef.current = navSeq;
    if (navChanged) closeInspector();
    if (!sub) return;
    const next = resolveTab(sub);
    setTab(next);
    if (sub === 'discoveries') setTriageView('discoveries');
    if (sub === 'trash') setTriageView('trash');
  }, [sub, navSeq, closeInspector]);

  useEffect(() => {
    setSelected(new Set());
    setShowBatchForm(false);
    setShowAllTargets(false);
    closeInspector();
    setQuery('');
    setPlatformFilter('all');
    setTypeFilter('all');
    setMonitorFilter('all');
    setTierFilter('all');
    setVisibleCount(40);
  }, [tab, triageView, platformLock, closeInspector]);

  function selectTab(next) {
    setTab(next);
    setSelected(new Set());
    setShowBatchForm(false);
    setShowAllTargets(false);
    closeInspector();
    onSubChange?.(next === 'triage' ? triageView : next);
  }

  function switchTriageView(next) {
    setTriageView(next);
    setSelected(new Set());
    setShowBatchForm(false);
    setShowAllTargets(false);
    closeInspector();
    onSubChange?.(next);
  }

  const refreshPolicies = useCallback(async (force = false) => {
    if (!mountedRef.current) return null;
    if (force !== true && (document.hidden || submitting.current || pausedRef.current)) return null;
    const id = ++seq.current;
    pending.current?.abort();
    const controller = (pending.current = new AbortController());
    try {
      const next = await requestDafeiyu(
        'overview?scope=policies',
        undefined,
        AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
      );
      if (!mountedRef.current || id !== seq.current || controller.signal.aborted) return null;
      setData(next);
      setLoadError(null);
      setUpdatedAt(Date.now());
      const existing = new Set((next.policies || []).map(p => p.scope_key));
      setSelected(old => {
        const kept = [...old].filter(k => existing.has(k));
        return kept.length === old.size ? old : new Set(kept);
      });
      const aborted = abortedActionRef.current || pendingAbortedSync;
      if (aborted && !pausedRef.current) {
        if (abortedActionRef.current === aborted) abortedActionRef.current = null;
        if (pendingAbortedSync === aborted) pendingAbortedSync = null;
        setReconcileState({
          text: '上次提交在切换面板时已中断等待，已重新同步服务器最新状态，请核对是否生效。',
          scope: aborted.scope,
          view: aborted.view || null,
        });
      }
      return next;
    } catch (err) {
      if (mountedRef.current && id === seq.current && !controller.signal.aborted) setLoadError(err);
      return null;
    }
  }, []);

  const refreshRoster = useCallback(async qStr => {
    if (!mountedRef.current) return;
    const id = ++rosterSeq.current;
    rosterPending.current?.abort();
    const controller = (rosterPending.current = new AbortController());
    try {
      const list = await requestDafeiyu(
        'roster?q=' + encodeURIComponent(qStr),
        undefined,
        AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
      );
      if (!mountedRef.current || id !== rosterSeq.current || controller.signal.aborted) return;
      setPeople(Array.isArray(list) ? list : []);
      setRosterLoaded(qStr);
      setRosterError(null);
    } catch (err) {
      if (mountedRef.current && id === rosterSeq.current && !controller.signal.aborted) setRosterError(err);
    }
  }, []);

  useEffect(() => {
    if (paused) {
      const prevAction = actionRef.current;
      if (prevAction) {
        pendingAbortedSync = { scope: actionScopeRef.current, view: actionViewRef.current };
        abortedActionRef.current = pendingAbortedSync;
        actionRef.current = null;
        actionScopeRef.current = null;
        actionViewRef.current = null;
        submitting.current = false;
        prevAction.abort();
        setBusy(false);
      }
      return;
    }
    void refreshPolicies(true);
    const timer = setInterval(() => void refreshPolicies(false), 25000);
    const onSync = () => void refreshPolicies(false);
    window.addEventListener('dafeiyu:soul-session-updated', onSync);
    document.addEventListener('visibilitychange', onSync);
    return () => {
      clearInterval(timer);
      window.removeEventListener('dafeiyu:soul-session-updated', onSync);
      document.removeEventListener('visibilitychange', onSync);
      seq.current++;
      pending.current?.abort();
    };
  }, [paused, refreshPolicies]);

  useEffect(() => {
    if (paused || tab !== 'roster') return;
    void refreshRoster(rosterFilter);
    return () => {
      rosterSeq.current++;
      rosterPending.current?.abort();
    };
  }, [paused, tab, rosterFilter, refreshRoster]);

  async function runAction(path, body, okMessage, alsoRoster = false, checkResult = null, targetScope = null) {
    if (submitting.current) return false;
    submitting.current = true;
    pending.current?.abort();
    const originView = viewKeyRef.current;
    const actionController = (actionRef.current = new AbortController());
    actionScopeRef.current = targetScope;
    actionViewRef.current = originView;
    setBusy(true);
    setErrorState(null);
    setFeedbackState(null);
    try {
      const result = await requestDafeiyu(
        path,
        body,
        AbortSignal.any([actionController.signal, AbortSignal.timeout(15000)]),
      );
      if (!mountedRef.current || actionController.signal.aborted) return false;
      if (checkResult) {
        const failErr = checkResult(result);
        if (failErr) {
          await refreshPolicies(true);
          throw failErr;
        }
      }
      setFeedbackState({
        text: typeof okMessage === 'function' ? okMessage(result) : okMessage,
        scope: targetScope,
        view: originView,
      });
      window.dispatchEvent(new Event('dafeiyu:soul-session-updated'));
      await refreshPolicies(true);
      if (alsoRoster && mountedRef.current && !actionController.signal.aborted) {
        await refreshRoster(rosterFilterRef.current);
      }
      return mountedRef.current && !actionController.signal.aborted;
    } catch (err) {
      if (mountedRef.current && !actionController.signal.aborted) {
        setErrorState({ err, scope: targetScope, view: originView });
      }
      return false;
    } finally {
      if (actionRef.current === actionController) {
        actionRef.current = null;
        actionScopeRef.current = null;
        actionViewRef.current = null;
        submitting.current = false;
        if (mountedRef.current) setBusy(false);
      }
    }
  }

  function toggleKeys(keys, invert = false) {
    setSelected(old => {
      const next = new Set(old);
      for (const k of keys) {
        if (invert) {
          if (next.has(k)) next.delete(k);
          else next.add(k);
        } else {
          next.add(k);
        }
      }
      return next;
    });
  }

  const policies = data?.policies || [];
  const groups = data?.groups || [];
  const gaps = data?.gaps || [];
  const backlog = data?.backlog || [];
  const wechat = data?.wechat_window;
  const health = data?.inbox_health;
  const normalBudget = data?.default_token_limits?.normal ?? 15000;
  const importantBudget = data?.default_token_limits?.important ?? 30000;

  const groupMap = useMemo(() => new Map(groups.map(g => [g.group_id, g.name])), [groups]);
  const policyMap = useMemo(() => new Map(policies.map(p => [p.scope_key, p])), [policies]);
  const accountLabels = useMemo(
    () => buildAccountLabelMap([...policies, ...gaps], devMode, accountRegistryRef.current),
    [policies, gaps, devMode],
  );
  const nameMap = useMemo(() => new Map(policies.map(p => [p.scope_key, cleanChatDisplayName(p, devMode)])), [policies, devMode]);

  const activePolicies = useMemo(() => policies.filter(p => !p.trashed), [policies]);
  const discoveries = useMemo(() => policies.filter(p => !p.trashed && p.discovery_acknowledged === 0), [policies]);
  const trashedPolicies = useMemo(() => policies.filter(p => p.trashed), [policies]);
  const currentViewPolicies = useMemo(
    () => (tab === 'triage' ? (triageView === 'trash' ? trashedPolicies : discoveries) : activePolicies),
    [tab, triageView, activePolicies, discoveries, trashedPolicies],
  );
  const editingPolicy = useMemo(
    () => (editingScope ? currentViewPolicies.find(p => p.scope_key === editingScope) || null : null),
    [editingScope, currentViewPolicies],
  );
  useEffect(() => {
    if (editingScope && data && !editingPolicy) closeInspector();
  }, [editingScope, data, editingPolicy, closeInspector]);
  useEffect(() => {
    onInspectorChange?.(Boolean(editingPolicy));
  }, [editingPolicy, onInspectorChange]);
  useEffect(() => () => onInspectorChange?.(false), [onInspectorChange]);
  const matchesBanner = st => {
    if (!st) return false;
    if (st.view && st.view !== viewKey) return false;
    if (editingScope) return Boolean(st.scope && st.scope === editingScope);
    return true;
  };
  const error = matchesBanner(errorState) ? errorState.err : null;
  const feedback = matchesBanner(feedbackState) ? feedbackState.text : '';
  const reconcile = matchesBanner(reconcileState) ? reconcileState.text : '';
  const monitoredCount = useMemo(() => activePolicies.filter(monitored).length, [activePolicies]);

  const q = query.trim().toLocaleLowerCase();
  const effectivePlatform = tab === 'policies' && platformLock ? platformLock : platformFilter;
  const filteredPolicies = useMemo(() => {
    return currentViewPolicies.filter(p => {
      if (effectivePlatform !== 'all' && p.platform !== effectivePlatform) return false;
      if (typeFilter !== 'all' && p.conversation_type !== typeFilter) return false;
      if (tab === 'policies' && monitorFilter !== 'all' && monitored(p) !== (monitorFilter === 'on')) return false;
      if (tab === 'policies' && tierFilter !== 'all') {
        if (tierFilter === 'fast' && p.tier !== '5m' && p.tier !== '10m') return false;
        if (tierFilter === 'slow' && p.tier !== '30m' && p.tier !== '3h') return false;
        if (tierFilter === 'daily' && p.tier !== 'daily') return false;
        if (tierFilter === 'archive_only' && p.tier !== 'archive_only') return false;
      }
      if (q) {
        const fields = [
          cleanChatDisplayName(p, devMode),
          ...(p.group_ids || []).map(id => groupMap.get(id) || ''),
          ...(devMode ? [p.display_name, p.scope_key, p.conversation_id, p.account_id] : []),
        ];
        if (!fields.join(' ').toLocaleLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [tab, currentViewPolicies, effectivePlatform, typeFilter, monitorFilter, tierFilter, q, groupMap, devMode]);

  const visibleKeys = useMemo(() => new Set(filteredPolicies.map(p => p.scope_key)), [filteredPolicies]);
  const selectedTargets = useMemo(
    () => currentViewPolicies.filter(p => selected.has(p.scope_key)),
    [currentViewPolicies, selected],
  );
  const outsideCount = selectedTargets.filter(p => !visibleKeys.has(p.scope_key)).length;

  const groupedGaps = useMemo(() => {
    const map = new Map();
    for (const g of gaps) {
      const k = JSON.stringify([g.platform, g.account_id, g.scope_key, g.reason]);
      const arr = map.get(k) || [];
      arr.push(g);
      map.set(k, arr);
    }
    return [...map.entries()].map(([key, rows]) => {
      const sorted = [...rows].sort((a, b) => String(b.gap_end_at).localeCompare(String(a.gap_end_at)));
      return { key, rows: sorted, latest: sorted[0] };
    });
  }, [gaps]);

  const wxStatus = captureSummary(wechat, health);
  const wxDiag = wechat?.diagnostics;

  const segments = [
    ['policies', '会话与策略', monitoredCount],
    ['triage', '新发现与垃圾桶', discoveries.length],
    ['health', '采集健康与主题域', gaps.length + backlog.length],
    ['roster', '人员名册', people.length],
  ];

  async function batchTrash(keys, trashed) {
    const allowed = new Set(currentViewPolicies.map(p => p.scope_key));
    const targetKeys = keys.filter(k => allowed.has(k));
    if (!targetKeys.length) return;
    const hasWechat = targetKeys.some(k => policyMap.get(k)?.platform === 'wechat');
    const ok = await runAction(
      'policy-trash',
      { scope_keys: targetKeys, trashed },
      r =>
        trashed
          ? `已将 ${r.updated_count} 个会话移入垃圾桶${hasWechat ? '（已触发微信黑名单同步）' : ''}`
          : `已将 ${r.updated_count} 个会话移出垃圾桶并保持仅归档${hasWechat ? '（已触发解除微信黑名单）' : ''}`,
      false,
      null,
      targetKeys.length === 1 ? targetKeys[0] : null,
    );
    if (ok) {
      setSelected(new Set());
      setShowAllTargets(false);
    }
  }

  async function batchPatch(patch) {
    const targetKeys = selectedTargets.map(p => p.scope_key);
    if (!targetKeys.length) return;
    const ok = await runAction(
      'policies-batch',
      { scope_keys: targetKeys, patch },
      r => `已批量更新 ${r.updated_count} 个会话策略`,
      false,
      null,
      targetKeys.length === 1 ? targetKeys[0] : null,
    );
    if (ok) {
      setSelected(new Set());
      setShowBatchForm(false);
      setShowAllTargets(false);
    }
  }

  const viewHeading =
    tab === 'roster'
      ? '人员名册'
      : tab === 'health'
        ? '采集健康与主题域'
        : tab === 'triage'
          ? triageView === 'trash'
            ? '会话垃圾桶'
            : '待处理新发现'
          : platformLock === 'qq'
            ? 'QQ 频道与策略'
            : platformLock === 'wechat'
              ? '微信频道与策略'
              : '全部会话与策略';

  return (
    <section
      className={embedded ? 'vz-glass vz-focused-pane' : 'vz-glass vz-module-stage'}
      data-vizor-workspace="channels"
      data-platform-lock={platformLock || undefined}
      data-health-count={gaps.length + backlog.length}
      aria-label="人脉与频道工作区"
    >
      <header className="vz-ws-head">
        <div>
          <span className="vz-ws-eyebrow">{embedded ? 'CHANNELS / 人脉与频道' : 'CHANNELS / DAFEIYU'}</span>
          <h2>{embedded ? viewHeading : '人脉与频道'}</h2>
        </div>
        <div className="vz-ws-head-tools">
          {tab !== 'roster' && tab !== 'health' && (
            <label className="vz-ws-search">
              <input
                type="search"
                value={query}
                onChange={e => {
                  setQuery(e.target.value);
                  if (editingScope) closeInspector();
                }}
                placeholder={devMode ? '搜索会话、主题或标识…' : '搜索会话名或主题域…'}
                aria-label="搜索会话"
              />
              {query && (
                <button type="button" aria-label="清空搜索" onClick={() => setQuery('')}>
                  ×
                </button>
              )}
            </label>
          )}
          {updatedAt && <small className="vz-ws-stamp">同步 {clockFmt.format(updatedAt)}</small>}
          <button
            type="button"
            disabled={busy}
            aria-label="刷新人脉与频道"
            onClick={() => {
              void refreshPolicies(true);
              if (tab === 'roster') void refreshRoster(rosterFilter);
            }}
          >
            ↻ 刷新
          </button>
        </div>
      </header>

      <nav className="vz-ws-tabs" role="tablist" aria-label="人脉与频道视图">
        {segments.map(([key, label, count]) => (
          <button
            key={key}
            type="button"
            role="tab"
            data-channels-tab={key}
            aria-selected={tab === key}
            className={tab === key ? 'active' : ''}
            onClick={() => selectTab(key)}
          >
            {label}
            {count > 0 && <span className="vz-tab-count">{count}</span>}
          </button>
        ))}
      </nav>

      {(error || loadError || rosterError) && (
        <InlineAlert
          source="人脉与频道"
          rawError={error || loadError || rosterError}
          message={
            error?.userSafe
              ? error.message
              : error
                ? error.status === 400
                  ? '提交的内容不符合要求或存在冲突，请核对后重试。'
                  : '操作没有完成，请核对后重试。'
                : rosterError
                  ? '暂时无法读取人员名册。'
                  : '暂时无法读取频道与采集数据。'
          }
          onRetry={() => {
            setErrorState(null);
            setLoadError(null);
            setRosterError(null);
            void refreshPolicies(true);
            if (tab === 'roster') void refreshRoster(rosterFilter);
          }}
          onDismiss={() => {
            setErrorState(null);
            setLoadError(null);
            setRosterError(null);
          }}
        />
      )}
      {feedback && (
        <div className="vz-ws-status" role="status" data-channels-feedback="1">
          <span>{feedback}</span>
          <button type="button" aria-label="关闭提示" onClick={() => setFeedbackState(null)}>
            ×
          </button>
        </div>
      )}
      {reconcile && (
        <div className="vz-ws-status" role="status" data-channels-reconcile="1">
          <span>{reconcile}</span>
          <button type="button" aria-label="关闭对账提示" onClick={() => setReconcileState(null)}>
            ×
          </button>
        </div>
      )}

      <div className="vz-ws-body">
        {tab === 'roster' ? (
          <div className="vz-ws-stack" data-channels-panel="roster">
            <form
              className="vz-ws-inline-form"
              onSubmit={e => {
                e.preventDefault();
                setRosterFilter(rosterInput.trim());
              }}
            >
              <input
                type="search"
                aria-label="查询人员姓名或昵称"
                placeholder="输入姓名或昵称查询名册…"
                value={rosterInput}
                onChange={e => setRosterInput(e.target.value)}
              />
              <button type="submit" disabled={busy}>
                查询名册
              </button>
              {rosterFilter && (
                <button
                  type="button"
                  onClick={() => {
                    setRosterInput('');
                    setRosterFilter('');
                  }}
                >
                  清空搜索
                </button>
              )}
            </form>

            {rosterLoaded !== rosterFilter ? (
              <p className="vz-ws-empty">正在查询人员名册…</p>
            ) : people.length ? (
              <div className="vz-ws-grid">
                {people.map(person => (
                  <RosterPersonCard
                    key={person.person_id}
                    person={person}
                    allPeople={people}
                    busy={busy}
                    devMode={devMode}
                    onConfirmIdentity={idInfo =>
                      void runAction('roster-action', { action: 'confirm_identity', ...idInfo }, '已确认渠道身份归属', true)
                    }
                    onToggleOwner={(person_id, is_owner) =>
                      void runAction(
                        'roster-action',
                        { action: 'set_owner', person_id, is_owner },
                        is_owner ? '已设为本人身份' : '已取消本人标记',
                        true,
                      )
                    }
                    onMerge={(source_person_id, target_person_id) =>
                      void runAction(
                        'roster-action',
                        { action: 'merge_person', source_person_id, target_person_id },
                        '已完成人员归并',
                        true,
                      )
                    }
                  />
                ))}
              </div>
            ) : (
              <p className="vz-ws-empty">
                {rosterFilter ? `未找到匹配「${rosterFilter}」的人员。` : '暂无人员记录，可在下方导入既有 CSV 或 JSON 通讯录。'}
              </p>
            )}

            <details className="vz-ws-card vz-ws-fold" data-roster-import="1">
              <summary className="vz-ws-card-head">
                <strong>导入通讯录名册（CSV / JSON）</strong>
                <small>沿用既有导入以绑定同名人员的 QQ / 微信身份</small>
              </summary>
              <form
                className="vz-ws-fold-body"
                onSubmit={async e => {
                  e.preventDefault();
                  if (!importContent.trim()) return;
                  const ok = await runAction(
                    'roster-import',
                    { format: importFormat, content: importContent },
                    '名册导入完成',
                    true,
                  );
                  if (ok) setImportContent('');
                }}
              >
                <div className="vz-ws-inline-form">
                  <select aria-label="导入格式" value={importFormat} onChange={e => setImportFormat(e.target.value)} disabled={busy}>
                    <option value="csv">CSV 格式</option>
                    <option value="json">JSON 格式</option>
                  </select>
                  <button type="submit" className="vz-btn-primary" disabled={busy || !importContent.trim()}>
                    开始导入
                  </button>
                </div>
                <textarea
                  rows={4}
                  aria-label="名册导入内容"
                  placeholder="粘贴 CSV（含 person_id,display_name,org_name 等列）或 JSON 通讯录内容…"
                  disabled={busy}
                  value={importContent}
                  onChange={e => setImportContent(e.target.value)}
                />
              </form>
            </details>
          </div>
        ) : !data && !loadError ? (
          <p className="vz-ws-empty">正在读取会话与采集策略…</p>
        ) : tab === 'health' ? (
          <div className="vz-ws-stack" data-channels-panel="health">
            <section className="vz-ws-group" data-channels-gaps="1">
              <div className="vz-ws-group-head">
                <h3>采集断档告警</h3>
                <div className="vz-actions">
                  <span className={`vz-badge ${gaps.length ? 'vz-badge-err' : 'vz-badge-ok'}`}>
                    {gaps.length ? `${groupedGaps.length} 组 · ${gaps.length} 条未读` : '无未读断档'}
                  </span>
                  {gaps.length > 0 && (
                    <button
                      type="button"
                      disabled={busy}
                      data-gaps-ack-all="1"
                      onClick={() => void runAction('gaps-ack', { all: true }, '已将全部断档告警标为已阅')}
                    >
                      全部已阅
                    </button>
                  )}
                </div>
              </div>
              <p className="vz-ws-hint">以下均为北京时间。已阅只收起告警，不能证明采集已恢复或消息已补齐。</p>
              {wechat?.pending_count == null ? (
                <span className="vz-badge vz-badge-warn">微信待传状态未知</span>
              ) : (
                wechat.pending_count > 0 && (
                  <p className="vz-ws-warn-note">
                    微信待传 {wechat.pending_count} 条消息尚未确认入库
                    {wechat.pending_unverified_count ? `（其中 ${wechat.pending_unverified_count} 条待核实免打扰状态）` : ''}。
                  </p>
                )
              )}
              {groupedGaps.map(({ key, rows, latest }) => {
                const name = latest.scope_key
                  ? nameMap.get(latest.scope_key) ?? (devMode ? latest.scope_key : '未命名会话')
                  : cleanAccountLabel(latest.account_id, latest.platform, devMode, accountLabels);
                return (
                  <details key={key} className="vz-ws-card vz-ws-fold" data-gap-group="1">
                    <summary className="vz-ws-card-head">
                      <div className="vz-ws-title-row">
                        <span className="vz-badge vz-badge-err">{rows.length} 次</span>
                        <strong>
                          {name} · {GAP_REASONS[latest.reason] ?? '采集中断，原因待核对'}
                        </strong>
                      </div>
                      <small>最近 {formatBj(latest.gap_end_at, true)}</small>
                    </summary>
                    <div className="vz-ws-fold-body">
                      <div className="vz-actions">
                        <small>
                          {platformName(latest.platform)} · 接收号 {cleanAccountLabel(latest.account_id, latest.platform, devMode, accountLabels)}
                        </small>
                        {rows.length > 1 && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void runAction('gaps-ack', { gap_ids: rows.map(r => r.gap_id) }, '本组断档已标为已阅', false, null, latest.scope_key || null)
                            }
                          >
                            本组已阅
                          </button>
                        )}
                      </div>
                      {rows.map(row => (
                        <div className="vz-ws-history-row" key={row.gap_id}>
                          <span>
                            {formatBj(row.gap_start_at, true)} 至 {formatBj(row.gap_end_at, true)}
                          </span>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void runAction('gaps-ack', { gap_id: row.gap_id }, '该条断档已标为已阅', false, null, row.scope_key || null)}
                          >
                            已阅
                          </button>
                        </div>
                      ))}
                    </div>
                  </details>
                );
              })}
            </section>

            {backlog.length > 0 && (
              <section className="vz-ws-group">
                <div className="vz-ws-group-head">
                  <h3>高积压治理</h3>
                  <span className="vz-badge vz-badge-warn">{backlog.length} 个会话待处理</span>
                </div>
                <p className="vz-ws-hint">高积压或预算耗尽暂停时，可提高每日预算上限（持久生效）、快进跳过积压或转为仅归档。</p>
                {backlog.map(item => {
                  const policy = policyMap.get(item.scope_key);
                  const isUnlimited = policy ? policy.daily_token_limit === null : false;
                  const savedCfg = backlogChoice[item.scope_key];
                  const defaultAction = isUnlimited ? 'fast_forward' : 'boost_budget';
                  const rawAction = savedCfg?.action || defaultAction;
                  const effectiveAction = isUnlimited && rawAction === 'boost_budget' ? 'fast_forward' : rawAction;
                  const extraStr = savedCfg?.extra ?? '1000';
                  const extraNum = Math.max(1, Number(extraStr) || 1000);
                  const nextLimit = policy && policy.daily_token_limit != null ? policy.daily_token_limit + extraNum : null;
                  return (
                    <article className="vz-ws-card" key={item.scope_key} data-backlog-scope={item.scope_key}>
                      <div className="vz-ws-card-head">
                        <strong>
                          <span className="vz-badge vz-badge-warn">{item.backlog_count} 条积压</span>
                          {nameMap.get(item.scope_key) || (devMode ? item.scope_key : '积压会话')}
                        </strong>
                        {policy && (
                          <small>
                            当前每日上限：{isUnlimited ? '无上限' : fmtInt(policy.daily_token_limit) + ' Token'}
                          </small>
                        )}
                      </div>
                      {isUnlimited ? (
                        <small className="vz-ws-hint">该会话当前已设为无上限，无需追加预算，可直接快进跳过或转为仅归档。</small>
                      ) : effectiveAction === 'boost_budget' && nextLimit != null ? (
                        <small className="vz-ws-hint">
                          提高后每日预算上限将持久调整为 {fmtInt(nextLimit)} Token（原 {fmtInt(policy.daily_token_limit)}）。
                        </small>
                      ) : null}
                      <form
                        className="vz-ws-inline-form"
                        onSubmit={e => {
                          e.preventDefault();
                          if (isUnlimited && effectiveAction === 'boost_budget') return;
                          const okMsg =
                            effectiveAction === 'boost_budget'
                              ? '已持久提高该会话的每日 Token 预算上限'
                              : effectiveAction === 'fast_forward'
                                ? '已快进跳过当前积压消息'
                                : '已将该会话转为仅归档模式';
                          void runAction(
                            'backlog-action',
                            {
                              scope_key: item.scope_key,
                              action: effectiveAction,
                              ...(effectiveAction === 'boost_budget' ? { extra_tokens: extraNum } : {}),
                            },
                            okMsg,
                            false,
                            null,
                            item.scope_key,
                          );
                        }}
                      >
                        <select
                          aria-label="积压处理动作"
                          disabled={busy}
                          value={effectiveAction}
                          onChange={e =>
                            setBacklogChoice(old => ({
                              ...old,
                              [item.scope_key]: { extra: extraStr, action: e.target.value },
                            }))
                          }
                        >
                          <option value="boost_budget" disabled={isUnlimited}>
                            提高每日预算上限（持久生效）
                          </option>
                          <option value="fast_forward">快进跳过</option>
                          <option value="archive_only">转为仅归档</option>
                        </select>
                        {effectiveAction === 'boost_budget' && !isUnlimited && (
                          <input
                            type="number"
                            min={1}
                            step={1}
                            aria-label="提高每日预算额度（Token）"
                            disabled={busy}
                            value={extraStr}
                            onChange={e =>
                              setBacklogChoice(old => ({
                                ...old,
                                [item.scope_key]: { action: effectiveAction, extra: e.target.value },
                              }))
                            }
                          />
                        )}
                        <button type="submit" disabled={busy}>
                          执行
                        </button>
                      </form>
                    </article>
                  );
                })}
              </section>
            )}

            <section className="vz-ws-group" data-channels-groups="1">
              <div className="vz-ws-group-head">
                <h3>主题域</h3>
                <span className="vz-badge">{groups.length} 个主题域</span>
              </div>
              <p className="vz-ws-hint">一个会话可关联多个主题域，统筹按每个事项的内容归类。</p>
              {groups.length ? (
                <div className="vz-ws-grid">
                  {groups.map(g => (
                    <article className="vz-ws-card" key={g.group_id} data-topic-group={g.group_id}>
                      <div className="vz-ws-card-head">
                        <strong>{g.name}</strong>
                        <span className="vz-badge vz-badge-brand">{g.topic_kind}</span>
                      </div>
                      <div className="vz-actions">
                        <span className={`vz-badge ${g.board_enabled ? 'vz-badge-ok' : ''}`}>
                          {g.board_enabled ? '日程看板已开启' : '日程看板已关闭'}
                        </span>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void runAction('group', { ...g, board_enabled: !g.board_enabled }, '主题域状态已更新')
                          }
                        >
                          {g.board_enabled ? '关闭看板' : '开启看板'}
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <p className="vz-ws-hint">暂未创建主题域（如社团、课程、科研或工作）。</p>
              )}
              <form
                className="vz-ws-inline-form"
                onSubmit={async e => {
                  e.preventDefault();
                  if (!groupName.trim() || !groupKind.trim()) return;
                  const ok = await runAction(
                    'group',
                    {
                      group_id: 'gp_' + crypto.randomUUID(),
                      name: groupName.trim(),
                      topic_kind: groupKind.trim(),
                      board_enabled: true,
                      description: null,
                    },
                    '已新增主题域',
                  );
                  if (ok) {
                    setGroupName('');
                    setGroupKind('');
                  }
                }}
              >
                <input
                  aria-label="新增主题域名称"
                  placeholder="新增主题域名称（如：三创茶艺协会）"
                  disabled={busy}
                  value={groupName}
                  onChange={e => setGroupName(e.target.value)}
                />
                <input
                  aria-label="新增主题域类型"
                  placeholder="类型（社团 / 课程 / 项目）"
                  disabled={busy}
                  value={groupKind}
                  onChange={e => setGroupKind(e.target.value)}
                />
                <button type="submit" disabled={busy || !groupName.trim() || !groupKind.trim()}>
                  新增主题域
                </button>
              </form>
            </section>

            <section className="vz-ws-group" data-channels-wechat="1">
              <div className="vz-ws-group-head">
                <h3>微信采集状态</h3>
                <span className={`vz-badge ${wxStatus.watching ? 'vz-badge-ok' : 'vz-badge-warn'}`}>
                  {wxStatus.label} · {WX_MODES[wechat?.mode ?? 'unknown']}
                </span>
              </div>
              {!devMode ? (
                <p className="vz-ws-hint">
                  {wxStatus.watching
                    ? '微信采集正在后台安静运行。若需手动移动窗口或查看详细帧率诊断，可在右上角切换开发者模式。'
                    : '微信窗口当前未处于自动采集态，不影响已归档内容查看。'}
                </p>
              ) : (
                <div className="vz-ws-stack" data-wechat-dev-diag="1">
                  <div className="vz-ws-diag-grid">
                    <div className="vz-ws-card">
                      <strong>采集心跳与引擎</strong>
                      <small>引擎：{wxStatus.engine || '未知'}</small>
                      <small>最近心跳：{formatBj(wxDiag?.scan_at ?? health?.heartbeat_at, true)}</small>
                      <small>最近 OCR 归档：{health?.last_wechat_observed_at ? formatBj(health.last_wechat_observed_at, true) : '暂无'}</small>
                    </div>
                    <div className="vz-ws-card">
                      <strong>置顶与扫描帧</strong>
                      <small>置顶态：{wxDiag?.pinned_state === 'expanded' ? '展开' : wxDiag?.pinned_state === 'collapsed' ? '折叠' : '未知'}</small>
                      <small>扫描 {fmtInt(wxDiag?.scans)} 帧 · 跳过 {fmtInt(wxDiag?.skipped)} 帧 · OCR 回退 {fmtInt(wxDiag?.fallbacks)} 次</small>
                    </div>
                    <div className="vz-ws-card">
                      <strong>自动上翻回查</strong>
                      <small>结果：{wxDiag?.scroll_pending ? '等待回底复核' : WX_SCROLL_REASONS[wxDiag?.last_reason] ?? '暂无记录'}</small>
                      <small>成功 {fmtInt(wxDiag?.successes)} / {fmtInt(wxDiag?.attempts)} 次 · 接管中断 {fmtInt(wxDiag?.takeovers)} 次</small>
                    </div>
                  </div>
                  <div className="vz-actions">
                    <button
                      type="button"
                      disabled={busy || !wechat?.available}
                      onClick={() =>
                        void runAction(
                          'wechat-window',
                          { action: 'to_primary' },
                          '已将微信窗口移至主屏',
                          false,
                          r =>
                            r?.last_result === 'ok'
                              ? null
                              : r?.last_result === 'window_missing'
                                ? safeClientError('未检测到接收号微信窗口，无法拉到主屏。')
                                : safeClientError('微信窗口未能移至主屏，请核对微信窗口状态后重试。'),
                        )
                      }
                    >
                      拉到主屏
                    </button>
                    <button
                      type="button"
                      disabled={busy || !wechat?.available}
                      onClick={() =>
                        void runAction(
                          'wechat-window',
                          { action: 'to_offscreen' },
                          '已将微信窗口移至虚拟离屏',
                          false,
                          r =>
                            r?.last_result === 'ok'
                              ? null
                              : r?.last_result === 'window_missing'
                                ? safeClientError('未检测到接收号微信窗口，无法移至虚拟离屏。')
                                : safeClientError('微信窗口未能移至虚拟离屏，请核对微信窗口状态后重试。'),
                        )
                      }
                    >
                      移到虚拟离屏
                    </button>
                    <label className="vz-ws-checkpill">
                      <input
                        type="checkbox"
                        checked={wechat?.taskbar_toggle_enabled ?? true}
                        disabled={busy || !wechat?.available}
                        onChange={e => {
                          const enabled = e.target.checked;
                          void runAction(
                            'wechat-window',
                            { action: 'set_taskbar_toggle', enabled },
                            '已更新任务栏切换设置',
                            false,
                            r =>
                              r?.last_result === 'ok' && r?.taskbar_toggle_enabled === enabled
                                ? null
                                : r?.last_result === 'window_missing'
                                  ? safeClientError('未检测到接收号微信窗口，任务栏切换设置未能生效。')
                                  : safeClientError('任务栏切换设置未能生效，请核对微信采集器状态后重试。'),
                          );
                        }}
                      />
                      点击任务栏自动切换主屏 / 离屏
                    </label>
                  </div>
                </div>
              )}
            </section>
          </div>
        ) : (
          <div className="vz-ws-stack" data-channels-panel={tab === 'triage' ? triageView : 'policies'}>
            {!editingPolicy && tab === 'policies' && (discoveries.length > 0 || backlog.length > 0) && (
              <div className="vz-ws-banner">
                <span>
                  {discoveries.length > 0 && `有 ${discoveries.length} 个新发现会话待确认（默认 0 Token 仅归档）`}
                  {discoveries.length > 0 && backlog.length > 0 && ' · '}
                  {backlog.length > 0 && `${backlog.length} 个会话存在高积压`}
                </span>
                <div className="vz-actions">
                  {discoveries.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setTriageView('discoveries');
                        setTab('triage');
                        setSelected(new Set());
                        setShowBatchForm(false);
                        setShowAllTargets(false);
                        onSubChange?.('discoveries');
                      }}
                    >
                      处理新发现
                    </button>
                  )}
                  {backlog.length > 0 && (
                    <button type="button" onClick={() => selectTab('health')}>
                      治理积压
                    </button>
                  )}
                </div>
              </div>
            )}

            {!editingPolicy && tab === 'triage' && (
              <>
                <div className="vz-ws-pills" role="group" aria-label="新发现与垃圾桶切换">
                  <button
                    type="button"
                    data-triage-sub="discoveries"
                    aria-pressed={triageView === 'discoveries'}
                    className={triageView === 'discoveries' ? 'active' : ''}
                    onClick={() => switchTriageView('discoveries')}
                  >
                    待处理新发现（{discoveries.length}）
                  </button>
                  <button
                    type="button"
                    data-triage-sub="trash"
                    aria-pressed={triageView === 'trash'}
                    className={triageView === 'trash' ? 'active' : ''}
                    onClick={() => switchTriageView('trash')}
                  >
                    垃圾桶（{trashedPolicies.length}）
                  </button>
                </div>
                <p className="vz-ws-hint">
                  {triageView === 'discoveries'
                    ? '实时收到首条消息的新群与私聊会出现在这里（区别于通讯录预登记），默认仅归档、0 Token；可标记已知晓、开启监控或扔进垃圾桶（微信会话自动加入采集黑名单）。'
                    : '垃圾桶内不监控、不提醒，微信会话自动加入采集黑名单不再点击扫描。移出后恢复为仅归档并解除黑名单，既有积压保留。'}
                </p>
              </>
            )}

            {!editingPolicy && <div className="vz-ws-toolbar">
              {!(tab === 'policies' && platformLock) && (
                <div className="vz-ws-pills" role="group" aria-label="平台筛选">
                  {[
                    ['all', '全平台'],
                    ['qq', 'QQ'],
                    ['wechat', '微信'],
                  ].map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={platformFilter === k}
                      className={platformFilter === k ? 'active' : ''}
                      onClick={() => setPlatformFilter(k)}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              )}
              <div className="vz-ws-pills" role="group" aria-label="会话类型筛选">
                {[
                  ['all', '全部'],
                  ['group', '群聊'],
                  ['private', '私聊'],
                ].map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={typeFilter === k}
                    className={typeFilter === k ? 'active' : ''}
                    onClick={() => setTypeFilter(k)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              {tab === 'policies' && (
                <>
                  <div className="vz-ws-pills" role="group" aria-label="监控状态筛选">
                    {[
                      ['all', '全部状态'],
                      ['on', '监控中'],
                      ['off', '未监控'],
                    ].map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        aria-pressed={monitorFilter === k}
                        className={monitorFilter === k ? 'active' : ''}
                        onClick={() => setMonitorFilter(k)}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                  <select aria-label="按档位筛选" value={tierFilter} onChange={e => setTierFilter(e.target.value)}>
                    <option value="all">全部档位</option>
                    <option value="fast">高频 5m / 10m</option>
                    <option value="slow">常规 30m / 3h</option>
                    <option value="daily">每日定时</option>
                    <option value="archive_only">仅归档</option>
                  </select>
                </>
              )}
            </div>}

            {!editingPolicy && <div className="vz-ws-batchbar" data-active={selectedTargets.length > 0 ? '1' : undefined}>
              <div className="vz-actions">
                <button
                  type="button"
                  disabled={!filteredPolicies.length}
                  onClick={() => toggleKeys(filteredPolicies.map(p => p.scope_key), false)}
                >
                  全选当前（{filteredPolicies.length}）
                </button>
                <button
                  type="button"
                  disabled={!filteredPolicies.length}
                  onClick={() => toggleKeys(filteredPolicies.map(p => p.scope_key), true)}
                >
                  反选
                </button>
                {selectedTargets.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelected(new Set());
                      setShowAllTargets(false);
                    }}
                  >
                    清空已选
                  </button>
                )}
                <span className="vz-badge vz-badge-brand">
                  已选 {selectedTargets.length} 项{outsideCount > 0 ? `（含筛选外 ${outsideCount} 项）` : ''}
                </span>
              </div>
              {selectedTargets.length > 0 && (
                <div className="vz-actions">
                  {tab === 'triage' && triageView === 'discoveries' && (
                    <>
                      <button
                        type="button"
                        className="vz-btn-primary"
                        disabled={busy}
                        onClick={() => void batchPatch({ monitoring: 'enable', discovery_acknowledged: true })}
                      >
                        批量开启监控
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void batchPatch({ discovery_acknowledged: true })}
                      >
                        批量标为已知晓
                      </button>
                    </>
                  )}
                  {!(tab === 'triage' && triageView === 'trash') && (
                    <button type="button" aria-expanded={showBatchForm} onClick={() => setShowBatchForm(v => !v)}>
                      {showBatchForm ? '收起批量表单' : '批量精细设置…'}
                    </button>
                  )}
                  <button
                    type="button"
                    className={tab === 'triage' && triageView === 'trash' ? 'vz-btn-primary' : ''}
                    disabled={busy}
                    onClick={() =>
                      void batchTrash(
                        selectedTargets.map(p => p.scope_key),
                        !(tab === 'triage' && triageView === 'trash'),
                      )
                    }
                  >
                    {tab === 'triage' && triageView === 'trash' ? '批量移出垃圾桶' : '批量扔进垃圾桶'}
                  </button>
                </div>
              )}
            </div>}

            {!editingPolicy && selectedTargets.length > 0 && (
              <div className="vz-ws-selected-list" data-batch-target-list="1" aria-label="批量操作目标清单">
                <div className="vz-ws-group-head">
                  <small>
                    即将操作 {selectedTargets.length} 个会话
                    {outsideCount > 0 ? `（其中 ${outsideCount} 个不在当前筛选结果中）` : ''}
                  </small>
                  {selectedTargets.length > 8 && (
                    <button type="button" onClick={() => setShowAllTargets(v => !v)}>
                      {showAllTargets ? '收起目标清单' : `展开全部 ${selectedTargets.length} 个`}
                    </button>
                  )}
                </div>
                <div className="vz-ws-selected-chips">
                  {(showAllTargets ? selectedTargets : selectedTargets.slice(0, 8)).map(t => {
                    const label = cleanChatDisplayName(t, devMode);
                    const outOfFilter = !visibleKeys.has(t.scope_key);
                    return (
                      <span className="vz-ws-target-chip" key={t.scope_key} data-batch-target={t.scope_key}>
                        <span className={`vz-badge ${t.platform === 'qq' ? 'vz-badge-qq' : 'vz-badge-wx'}`}>
                          {platformName(t.platform)} {t.conversation_type === 'group' ? '群' : '私聊'}
                        </span>
                        <b>{label}</b>
                        <small>{cleanAccountLabel(t.account_id, t.platform, devMode, accountLabels)}</small>
                        {t.backlog_count > 0 && <span className="vz-badge vz-badge-warn">积压 {t.backlog_count}</span>}
                        {outOfFilter && (
                          <span className="vz-badge vz-badge-warn" data-out-of-filter="1">
                            筛选外
                          </span>
                        )}
                        <button
                          type="button"
                          aria-label={'取消选择 ' + label}
                          onClick={() => toggleKeys([t.scope_key], true)}
                        >
                          ×
                        </button>
                      </span>
                    );
                  })}
                </div>
              </div>
            )}

            {!editingPolicy && showBatchForm && selectedTargets.length > 0 && !(tab === 'triage' && triageView === 'trash') && (
              <BatchEditor
                count={selectedTargets.length}
                groups={groups}
                normalBudget={normalBudget}
                importantBudget={importantBudget}
                busy={busy}
                onApply={batchPatch}
              />
            )}

            {editingPolicy ? (
              (() => {
                const p = editingPolicy;
                const isMonitored = monitored(p);
                const chatLabel = cleanChatDisplayName(p, devMode);
                const peers = activePolicies.filter(
                  t =>
                    t.scope_key !== p.scope_key &&
                    t.platform === p.platform &&
                    t.account_id === p.account_id &&
                    t.conversation_type === p.conversation_type,
                );
                return (
                  <div className="vz-ch-inspector" data-channel-inspector={p.scope_key} data-channel-scope={p.scope_key}>
                    <header className="vz-ch-inspector-head">
                      <button
                        type="button"
                        className="vz-ch-back-btn"
                        data-inspector-back="1"
                        onClick={closeInspector}
                      >
                        ← 返回列表
                      </button>
                      <div className="vz-ws-title-row">
                        <span className={`vz-badge ${p.platform === 'qq' ? 'vz-badge-qq' : 'vz-badge-wx'}`}>
                          {platformName(p.platform)} {p.conversation_type === 'group' ? '群' : '私聊'}
                        </span>
                        <strong className="vz-ws-title">{chatLabel}</strong>
                        <span className="vz-badge" data-channel-account="1">
                          {cleanAccountLabel(p.account_id, p.platform, devMode, accountLabels)}
                        </span>
                      </div>
                      <div className="vz-actions">
                        {!p.trashed && (
                          <button
                            type="button"
                            className={isMonitored ? '' : 'vz-btn-primary'}
                            disabled={busy}
                            data-policy-monitor={p.scope_key}
                            onClick={() =>
                              void runAction(
                                'policy-monitor',
                                { scope_key: p.scope_key, enabled: !isMonitored },
                                isMonitored ? '已关闭监控并转为仅归档' : '已开启该会话监控',
                                false,
                                null,
                                p.scope_key,
                              )
                            }
                          >
                            {isMonitored ? '关闭监控' : '开启监控'}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          data-policy-trash={p.scope_key}
                          onClick={() => void batchTrash([p.scope_key], !p.trashed)}
                        >
                          {p.trashed ? '移出垃圾桶' : '垃圾桶'}
                        </button>
                      </div>
                    </header>
                    {p.trashed ? (
                      <div className="vz-ws-card">
                        <small className="vz-ws-hint">
                          移入时间：{formatBj(p.trashed_at)} 北京时间 · 接收账号 {cleanAccountLabel(p.account_id, p.platform, devMode, accountLabels)}
                        </small>
                      </div>
                    ) : (
                      <PolicyDetailForm
                        key={p.scope_key}
                        p={p}
                        groups={groups}
                        peers={peers}
                        normalBudget={normalBudget}
                        importantBudget={importantBudget}
                        busy={busy}
                        devMode={devMode}
                        onSavePolicy={payload => runAction('policy', payload, '会话策略已保存', false, null, p.scope_key)}
                        onSaveAlias={payload => runAction('alias', payload, '备注或合并设置已保存', false, null, p.scope_key)}
                      />
                    )}
                  </div>
                );
              })()
            ) : filteredPolicies.length ? (
              <div className="vz-ws-stack">
                {filteredPolicies.slice(0, visibleCount).map(p => {
                  const isMonitored = monitored(p);
                  const chatLabel = cleanChatDisplayName(p, devMode);
                  return (
                    <article key={p.scope_key} className="vz-ws-card vz-ch-card" data-channel-scope={p.scope_key}>
                      <div className="vz-ch-top">
                        <div className="vz-ch-id">
                          <input
                            type="checkbox"
                            aria-label={'选择 ' + chatLabel}
                            checked={selected.has(p.scope_key)}
                            onChange={() => toggleKeys([p.scope_key], true)}
                          />
                          <span className={`vz-badge ${p.platform === 'qq' ? 'vz-badge-qq' : 'vz-badge-wx'}`}>
                            {platformName(p.platform)} {p.conversation_type === 'group' ? '群' : '私聊'}
                          </span>
                          <button
                            type="button"
                            className="vz-ch-title-btn"
                            onClick={() => openInspector(p.scope_key)}
                          >
                            {chatLabel}
                          </button>
                        </div>
                        <div className="vz-ch-state">
                          <span
                            className={`vz-badge ${isMonitored ? 'vz-badge-ok' : !p.trashed && p.tier !== 'archive_only' ? 'vz-badge-warn' : ''}`}
                            title={!p.trashed && !isMonitored && p.tier !== 'archive_only' ? '已暂停监控，保留原排期档位' : undefined}
                          >
                            {p.trashed
                              ? '垃圾桶'
                              : isMonitored
                                ? TIER_LABELS[p.tier] ?? (devMode ? p.tier : '自定义档位')
                                : p.tier !== 'archive_only'
                                  ? '已暂停'
                                  : '仅归档'}
                          </span>
                          {p.backlog_count > 0 && <span className="vz-badge vz-badge-warn">积压 {p.backlog_count}</span>}
                          {!p.trashed && p.scheduled_fire_at && <CountdownLabel at={p.scheduled_fire_at} paused={paused} />}
                        </div>
                      </div>
                      <div className="vz-ch-foot">
                        <div className="vz-ch-tags">
                          <span className="vz-badge" data-channel-account="1">
                            {cleanAccountLabel(p.account_id, p.platform, devMode, accountLabels)}
                          </span>
                          {(p.group_ids || []).map(id => (
                            <span key={id} className="vz-badge vz-badge-brand">
                              {groupMap.get(id) ?? (devMode ? id : '未命名主题域')}
                            </span>
                          ))}
                          {p.alias_of_scope_key && <span className="vz-badge vz-badge-warn">已合并别名</span>}
                          {devMode && p.display_name !== p.conversation_id && (
                            <small className="vz-ws-mono">{p.conversation_id}</small>
                          )}
                        </div>
                        <div className="vz-actions vz-ch-acts">
                          {!p.trashed && p.discovery_acknowledged === 0 && (
                            <button
                              type="button"
                              disabled={busy}
                              data-policy-ack={p.scope_key}
                              onClick={() =>
                                void runAction('policy-ack', { scope_key: p.scope_key }, '已标记该会话为已知晓', false, null, p.scope_key)
                              }
                            >
                              已知晓
                            </button>
                          )}
                          {!p.trashed && (
                            <button
                              type="button"
                              className={isMonitored ? '' : 'vz-btn-primary'}
                              disabled={busy}
                              data-policy-monitor={p.scope_key}
                              onClick={() =>
                                void runAction(
                                  'policy-monitor',
                                  { scope_key: p.scope_key, enabled: !isMonitored },
                                  isMonitored ? '已关闭监控并转为仅归档' : '已开启该会话监控',
                                  false,
                                  null,
                                  p.scope_key,
                                )
                              }
                            >
                              {isMonitored ? '关闭监控' : '开启监控'}
                            </button>
                          )}
                          <button
                            type="button"
                            data-channel-configure={p.scope_key}
                            onClick={() => openInspector(p.scope_key)}
                          >
                            配置
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            data-policy-trash={p.scope_key}
                            onClick={() => void batchTrash([p.scope_key], !p.trashed)}
                          >
                            {p.trashed ? '移出垃圾桶' : '垃圾桶'}
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
                {visibleCount < filteredPolicies.length && (
                  <button type="button" onClick={() => setVisibleCount(n => n + 40)}>
                    加载更多（剩余 {filteredPolicies.length - visibleCount} 项）
                  </button>
                )}
              </div>
            ) : (
              <p className="vz-ws-empty">
                {tab === 'triage' && triageView === 'discoveries' && !q
                  ? '当前没有待处理的新发现会话。后续新群或新私聊收到首条消息时会自动出现在这里。'
                  : tab === 'triage' && triageView === 'trash' && !q
                    ? '垃圾桶里还没有会话。'
                    : '没有匹配当前筛选条件的会话。'}
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
