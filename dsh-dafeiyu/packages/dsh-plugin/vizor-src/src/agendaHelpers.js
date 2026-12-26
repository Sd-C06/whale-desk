import { useState } from 'react';

export const FIELD_LABELS = {
  status: '状态',
  date: '日期',
  start_time: '开始时间',
  time: '时间',
  entry_time: '入场时间',
  location: '地点',
  deadline: '截止时间',
  original_schedule: '原安排',
  conclusion: '结论',
  description: '说明',
  content: '内容',
  task: '任务',
  title: '标题',
  assignee: '负责人',
};

export const MATTER_STATUSES = {
  active: '进行中',
  cancelled: '已取消',
  completed: '已完成',
};

export const INTENT_LABELS = {
  create: '首次记录',
  update: '信息补充',
  reschedule: '改期变更',
  cancel: '取消通知',
  owner_override: '主人确认',
  old_notice: '旧通知',
  objection: '异议记录',
  list: '清单项',
};

export const TIME_FIELDS = ['time', 'start_time', 'entry_time'];

export function safeClientError(message) {
  return Object.assign(new Error(message), { userSafe: true });
}

export function isTechnicalId(value) {
  const s = String(value ?? '').trim();
  if (!s) return false;
  if (/^(?:qq|wechat|clawbot)[|:][^|:\s]+[|:](?:group|private)[|:]/i.test(s)) return true;
  if (/[\u4e00-\u9fff]/.test(s)) return false;
  if (/^\d{5,}$/.test(s)) return true;
  if (/^(?:wechat|qq|clawbot)-(?:(?:group|member|private|chat|user|sender)-)?[0-9a-f]{8,}$/i.test(s)) return true;
  if (/@chatroom$/i.test(s)) return true;
  if (/^(?:wxid_|gh_|chatroom|group_|conv_|scope_|sender_|user_|person_|ps_|mt_|td_|cf_|ev_|gp_|ni_|g_|u_|p_)/i.test(s)) {
    return true;
  }
  if (/^(?:acc|wx|qq|bot|room|chat|dev|id)\d+$/i.test(s)) return true;
  return false;
}

export function cleanChatDisplayName(item, devMode) {
  if (!item) return '未命名会话';
  if (typeof item === 'string') {
    const raw = item.trim();
    if (!raw) return '未命名会话';
    if (devMode) return raw;
    return isTechnicalId(raw) ? '未命名会话' : raw;
  }
  const raw = String(item.display_name || item.conversation_title || '').trim();
  const plat = item.platform === 'qq' ? 'QQ ' : item.platform === 'wechat' ? '微信' : item.platform === 'clawbot' ? '绑定微信' : '';
  const kind = item.conversation_type === 'group' ? '群聊' : item.conversation_type === 'private' ? '私聊' : '会话';
  const generic = `未命名${plat}${kind}`;
  if (devMode) return raw || item.conversation_id || item.scope_key || generic;
  if (!raw || raw === item.scope_key) return generic;
  if (item.conversation_id && raw === item.conversation_id && !/[\u4e00-\u9fff]/.test(raw)) return generic;
  if (isTechnicalId(raw)) return generic;
  return raw;
}

export function cleanPersonDisplayName(person, devMode) {
  if (!person) return '未命名联系人';
  const raw = String(person.display_name || '').trim();
  if (devMode) return raw || person.person_id || '未命名联系人';
  if (!raw || raw === person.person_id) return '未命名联系人';
  if (person.identities?.some(i => i.external_sender_id && raw === i.external_sender_id)) return '未命名联系人';
  if (isTechnicalId(raw)) return '未命名联系人';
  return raw;
}

export function buildAccountLabelMap(items, devMode, registry = null) {
  const byPlatform = new Map();
  for (const item of items || []) {
    const plat = item?.platform || '';
    const acct = String(item?.account_id || '').trim();
    if (!acct) continue;
    if (!byPlatform.has(plat)) byPlatform.set(plat, new Set());
    byPlatform.get(plat).add(acct);
  }
  const result = new Map();
  for (const [plat, set] of byPlatform.entries()) {
    const sorted = [...set].sort((a, b) => a.localeCompare(b));
    const prefix = plat === 'qq' ? 'QQ 账号' : plat === 'wechat' ? '微信账号' : '接收账号';
    let platRegistry = registry ? registry.get(plat) : null;
    if (registry && !platRegistry) {
      platRegistry = new Map();
      registry.set(plat, platRegistry);
    }
    for (const acct of sorted) {
      let num;
      if (platRegistry) {
        if (!platRegistry.has(acct)) {
          platRegistry.set(acct, platRegistry.size + 1);
        }
        num = platRegistry.get(acct);
      } else {
        num = sorted.indexOf(acct) + 1;
      }
      result.set(`${plat}|${acct}`, devMode ? acct : `${prefix} #${num}`);
    }
  }
  return result;
}

export function cleanAccountLabel(accountId, platform, devMode, accountLabels = null) {
  const s = String(accountId || '').trim();
  if (devMode) return s || '未知';
  if (!s) return '未知接收号';
  const mapped = accountLabels?.get(`${platform || ''}|${s}`);
  if (mapped) return mapped;
  if (platform === 'qq') return 'QQ 接收号';
  if (platform === 'wechat') return '微信接收号';
  return '已绑定接收号';
}

export const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' });
export const dueDateFmt = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
export const bjDateTimeFmt = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
export const clockFmt = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export const displayFieldValue = value =>
  typeof value === 'string'
    ? (Object.hasOwn(MATTER_STATUSES, value) ? MATTER_STATUSES[value] : value)
    : JSON.stringify(value);

export const sameSource = (a, b) =>
  a?.namespace === b?.namespace && a?.record_id === b?.record_id && a?.revision === b?.revision;

export function formatBj(iso, compact = false) {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return String(iso);
  return (compact ? dueDateFmt : bjDateTimeFmt).format(ms);
}

export function normalizeFieldValue(field, raw) {
  const value = typeof raw === 'string' ? raw.trim() : raw;
  if (field === 'status') {
    const match = Object.entries(MATTER_STATUSES).find(([key, label]) => value === key || value === label);
    if (!match) return { error: '状态仅限进行中、已取消或已完成' };
    return { value: match[0] };
  }
  if (field === 'date') {
    const date = new Date(value + 'T00:00:00Z');
    if (
      typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      value.startsWith('0000') ||
      !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 10) !== value
    ) {
      return { error: '请输入真实日期，格式为 YYYY-MM-DD' };
    }
  }
  if (TIME_FIELDS.includes(field) && (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value))) {
    return { error: '请输入有效时间，格式为 HH:mm（00:00–23:59）' };
  }
  return value == null || value === '' ? { error: '请填写' + (FIELD_LABELS[field] || field) } : { value };
}

export function cleanSourceName(label, id, scopeKey, devMode) {
  if (!label) return null;
  if (devMode) return label;
  if (label === id || label === scopeKey) return null;
  if (isTechnicalId(label)) return null;
  if (/^(?:\d{5,}|wxid_|(?:qq|wechat|user|sender|group)[:_-])/i.test(label)) return null;
  return label;
}

export function formatCleanSummary(summary) {
  if (!summary) return '';
  return String(summary).replace(
    /\b([a-z_]+)\b/g,
    word => FIELD_LABELS[word] || MATTER_STATUSES[word] || word,
  );
}

export function dueFlag(dueIso, now = Date.now()) {
  const due = Date.parse(dueIso);
  if (!Number.isFinite(due)) return '';
  if (due < now) return '逾期';
  if (dayFmt.format(due) === dayFmt.format(now)) return '今日截止';
  return '';
}

export function useDecision(matter_id, save) {
  const [error, setError] = useState('');
  async function submit(field_name, raw) {
    const next = normalizeFieldValue(field_name, raw);
    setError(next.error || '');
    if (next.error) return false;
    return save('decisions', {
      matter_id,
      field_name,
      value: next.value,
      source_ref: { namespace: 'owner.panel', record_id: crypto.randomUUID(), revision: 1 },
    });
  }
  return { submit, error, clear: () => setError('') };
}
