import React, { useCallback, useEffect, useRef, useState } from 'react';
import { requestDafeiyu } from './config';
import { ALLOW_DEV_MODE, InlineAlert, humanizeError, useDevMode } from './devMode';
import { clockFmt, safeClientError } from './agendaHelpers';

const PROVIDER_PRESETS = [
  { label: 'DeepSeek 官方', id: 'custom-deepseek', display_name: 'DeepSeek 自定义', base_url: 'https://api.deepseek.com/v1', thinking_mode: 'default', models: 'deepseek-chat, deepseek-reasoner' },
  { label: '智谱 BigModel', id: 'custom-zhipu', display_name: '智谱 BigModel', base_url: 'https://open.bigmodel.cn/api/paas/v4', thinking_mode: 'off', models: 'glm-4.5-flash, glm-4.5-air, glm-4-flash' },
  { label: 'OpenAI / Codex', id: 'custom-openai', display_name: 'OpenAI', base_url: 'https://api.openai.com/v1', thinking_mode: 'default', models: 'gpt-5-mini, gpt-4.1-mini, o4-mini' },
  { label: 'OpenRouter', id: 'custom-openrouter', display_name: 'OpenRouter', base_url: 'https://openrouter.ai/api/v1', thinking_mode: 'default', models: '' },
  { label: '阿里云百炼', id: 'custom-dashscope', display_name: '阿里云百炼', base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', thinking_mode: 'off', models: 'qwen-plus, qwen-turbo, qwen3-32b' },
  { label: '硅基流动', id: 'custom-siliconflow', display_name: '硅基流动', base_url: 'https://api.siliconflow.cn/v1', thinking_mode: 'off', models: '' },
  { label: '本地 Ollama', id: 'custom-ollama', display_name: '本地 Ollama', base_url: 'http://127.0.0.1:11434/v1', thinking_mode: 'default', models: '' },
];

const PERMISSION_ROWS = [
  ['manage_todos', '允许修改与自建待办', '新建、认领、完成、忽略或重开待办。'],
  ['manage_conversations', '允许调整群聊监控、垃圾桶与立刻整理', '还可确认新会话、处理积压。'],
  ['ack_gaps', '允许将采集断档标为已阅', '已阅后保留断档记录。'],
  ['confirm_decisions', '允许登记主人确认的决定', '登记你确认的结论，也允许主会话按你的要求管理活体记忆、写手账。'],
  ['dispatch_activities', '允许派发手机活动任务', '允许 Soul 把任务交给手机活动会话。'],
];

const EXPERIENCE_ROWS = [
  ['fast_reply_enabled', '0 费用固定问题秒回', '从本地台账和最近一次体检结果直接回答常见问题。'],
  ['show_tool_traces', '显示工具调用过程', '显示正在执行的操作与答复上方的操作记录。'],
  ['auto_inject_ledger_on_renew', '新建对话时自动载入今日台账', '开启后，新对话会带上今日活动、待办和冲突。'],
  ['wallpaper_bridge_enabled', 'Wallpaper Engine 壁纸联动', '允许本机网页读取卧室画面、统计数量、聚合手账和主题素材；关闭后桌面改用离线模式。'],
  ['tts_auto_read', '新回复自动语音朗读（默认静音）', '使用浏览器原生中文语音朗读大肥鱼的新回复；随时可在单条消息点朗读/停止。'],
];

const DEFAULT_PROACTIVE = {
  enabled: false,
  morning_enabled: true,
  morning_time: '08:30',
  evening_enabled: true,
  evening_time: '21:30',
  followup_enabled: true,
  backlog_enabled: true,
  polish_enabled: true,
  clawbot_enabled: false,
};

const DEFAULT_SOUL_PROMPTS = ['今天的安排', '我的待办', '查近期群聊重点', '系统健康体检', '有哪些未决冲突？', '待审批复盘记忆'];
const DEFAULT_KEYWORDS = '紧急，马上，立刻，十分钟，今天截止，抓紧，务必，速回，临时取消，临时改';
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const SECTION_META = {
  models: { eyebrow: 'MODELS / 偏好与系统', title: '模型与路由' },
  owner: { eyebrow: 'IDENTITY / 偏好与系统', title: '主人身份（我是谁）' },
  urgent: { eyebrow: 'URGENT / 偏好与系统', title: '要紧信息提醒' },
  capture: { eyebrow: 'CAPTURE / 偏好与系统', title: '采集与预算' },
  soul: { eyebrow: 'SOUL / 偏好与系统', title: 'Soul 对话与工具' },
  space: { eyebrow: 'APPEARANCE / 偏好与系统', title: '空间与外观偏好' },
};

function parseListText(text) {
  const out = [];
  const seen = new Set();
  for (const part of String(text || '').split(/[,，、\r\n]+/)) {
    const t = part.trim();
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

function modelMatches(current, requested) {
  return current?.provider === requested?.provider && current?.model === String(requested?.model || '').trim();
}

function sameOriginUrl(a, b) {
  try {
    return new URL(String(a || '').trim()).origin === new URL(String(b || '').trim()).origin;
  } catch {
    return false;
  }
}

function isUncertainWriteError(err) {
  if (!err) return true;
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true;
  if (typeof err.status === 'number' && err.status >= 400 && err.status < 500) return false;
  return true;
}

function toSlotParamsDraft(p) {
  return {
    temperature: p?.temperature != null ? String(p.temperature) : '',
    max_tokens: p?.max_tokens != null ? String(p.max_tokens) : '',
    timeout_s: p?.timeout_s != null ? String(p.timeout_s) : '',
    thinking_mode: p?.thinking_mode === 'off' || p?.thinking_mode === 'on' ? p.thinking_mode : 'default',
  };
}

function fromSlotParamsDraft(d) {
  return {
    temperature: d.temperature.trim() === '' ? null : Number(d.temperature),
    max_tokens: d.max_tokens.trim() === '' ? null : Math.floor(Number(d.max_tokens)),
    timeout_s: d.timeout_s.trim() === '' ? null : Math.floor(Number(d.timeout_s)),
    thinking_mode: d.thinking_mode,
  };
}

function validateSlotParams(d, label) {
  if (d.temperature.trim() !== '') {
    const t = Number(d.temperature);
    if (!Number.isFinite(t) || t < 0 || t > 2) return `${label}的温度需在 0 至 2 之间。`;
  }
  if (d.max_tokens.trim() !== '') {
    const m = Number(d.max_tokens);
    if (!Number.isInteger(m) || m < 64 || m > 131072) return `${label}的最大输出 Token 需为 64 至 131072 的整数。`;
  }
  if (d.timeout_s.trim() !== '') {
    const s = Number(d.timeout_s);
    if (!Number.isInteger(s) || s < 5 || s > 600) return `${label}的超时秒数需为 5 至 600 的整数。`;
  }
  return '';
}

function slotSig(route, params) {
  return JSON.stringify([
    route?.provider || '',
    String(route?.model || '').trim(),
    params ? [params.temperature || '', params.max_tokens || '', params.timeout_s || '', params.thinking_mode || 'default'] : null,
  ]);
}

function fmtInt(n) {
  return n == null ? '—' : Number(n).toLocaleString('zh-CN');
}

function ToggleRow({ label, hint, checked, disabled, onChange, name }) {
  return (
    <label className="vz-ws-toggle-row">
      <div className="vz-ws-toggle-copy">
        <strong>{label}</strong>
        {hint && <small className="vz-ws-hint">{hint}</small>}
      </div>
      <input
        type="checkbox"
        role="switch"
        className="vz-switch"
        name={name}
        checked={Boolean(checked)}
        disabled={disabled}
        onChange={e => onChange(e.target.checked)}
      />
    </label>
  );
}

function RouteFields({ pool, value, onChange, allowEmpty, hostOnly, disabled }) {
  const providers = pool.map(c => ({
    id: c.provider,
    label:
      (c.display_name === c.provider ? c.provider : `${c.display_name} (${c.provider})`) +
      (c.source === 'custom' ? ' · 自定义' : ' · DSH 宿主'),
    missing: false,
  }));
  const isMissingProvider = Boolean(value.provider && !providers.some(p => p.id === value.provider));
  if (isMissingProvider) {
    providers.push({ id: value.provider, label: `${value.provider}（已删除或已停用，请改选）`, missing: true });
  }
  const selectedCat = pool.find(c => c.provider === value.provider);
  const knownModels = selectedCat?.models || [];
  const modelInList = knownModels.some(m => m.id === value.model);

  return (
    <div className="vz-ws-form-grid">
      <label>
        <span>供应商</span>
        <select
          disabled={disabled}
          aria-invalid={isMissingProvider || undefined}
          value={value.provider}
          onChange={e => {
            const nextProv = e.target.value;
            if (!nextProv) {
              onChange({ provider: '', model: '' });
              return;
            }
            const firstModel = pool.find(c => c.provider === nextProv)?.models?.[0]?.id || '';
            onChange({ provider: nextProv, model: firstModel });
          }}
        >
          {allowEmpty && <option value="">{hostOnly ? '保持当前宿主默认模型（不改动）' : '不启用'}</option>}
          {!allowEmpty && !value.provider && <option value="">请选择供应商</option>}
          {providers.map(p => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      {value.provider && (
        <label>
          <span>模型</span>
          {knownModels.length > 0 ? (
            <select
              disabled={disabled}
              value={modelInList ? value.model : '__custom__'}
              onChange={e => {
                const v = e.target.value;
                onChange({ provider: value.provider, model: v === '__custom__' ? '' : v });
              }}
            >
              {knownModels.map(m => (
                <option key={m.id} value={m.id}>
                  {m.name === m.id ? m.id : `${m.name} (${m.id})`}
                </option>
              ))}
              <option value="__custom__">手动输入模型名…</option>
            </select>
          ) : (
            <input
              disabled={disabled}
              value={value.model}
              placeholder="输入模型 ID"
              onChange={e => onChange({ provider: value.provider, model: e.target.value })}
            />
          )}
        </label>
      )}
      {value.provider && knownModels.length > 0 && !modelInList && (
        <label className="vz-ws-span-all">
          <span>手动模型 ID</span>
          <input
            disabled={disabled}
            value={value.model}
            placeholder="例如：deepseek-chat / glm-4.5-flash"
            onChange={e => onChange({ provider: value.provider, model: e.target.value })}
          />
        </label>
      )}
      {isMissingProvider && (
        <div className="vz-ws-warn-note vz-ws-span-all" role="alert" data-invalid-provider={value.provider}>
          当前槽位指向的供应商「{value.provider}」已删除或停用，保存前请先改选有效供应商{allowEmpty && !hostOnly ? '或选择「不启用」' : ''}。
        </div>
      )}
    </div>
  );
}

// Track interrupted / uncertain writes across section switches:
// - pendingUncertainBySection: section -> Map<kind, { submittedVer?: number }>
// - pendingSoulModelUncertain: shared across `models` and `soul` ({ submittedVer: number } | null)
// - pendingUrgentTestUncertain: explicit delivery-check lock NOT cleared by ordinary GET /settings
const pendingUncertainBySection = new Map();
let pendingSoulModelUncertain = null;
let pendingUrgentTestUncertain = false;

function addPendingUncertain(section, kind, meta = {}) {
  let map = pendingUncertainBySection.get(section);
  if (!map) {
    map = new Map();
    pendingUncertainBySection.set(section, map);
  }
  map.set(kind, meta);
}

function getPendingEntries(section) {
  const map = pendingUncertainBySection.get(section);
  return map ? [...map.entries()] : [];
}

function clearPendingUncertain(section) {
  pendingUncertainBySection.delete(section);
}

export function SettingsWorkspace({
  section,
  hidden = false,
  paused,
  spacePrefs,
  updateSpacePrefs,
  boot,
  muted,
  onOpenPersona,
  onOpenDevDrawer,
}) {
  const [devMode, setDevMode] = useDevMode();
  const [data, setData] = useState(null);
  const [settingsStale, setSettingsStale] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [uncertainTick, setUncertainTick] = useState(0);

  // Section-scoped banners (prevent cross-section leakage on fast switches)
  const [loadErrorState, setLoadErrorState] = useState(null);
  const [actionErrorState, setActionErrorState] = useState(null);
  const [feedbackState, setFeedbackState] = useState(null);
  const [reconcileState, setReconcileState] = useState(null);

  // Independent dirty flags (soulModelDirty is derived from actual diff against soulModelBase!)
  const [modelsDirty, setModelsDirty] = useState(false);
  const [ownerDirty, setOwnerDirty] = useState(false);
  const [urgentDirty, setUrgentDirty] = useState(false);
  const [captureDirty, setCaptureDirty] = useState(false);
  const [soulDirty, setSoulDirty] = useState(false);

  // Models drafts
  const [groupNotes, setGroupNotes] = useState({ provider: '', model: '' });
  const [coordination, setCoordination] = useState({ provider: '', model: '' });
  const [soulModel, setSoulModel] = useState({ provider: '', model: '' });
  const [soulModelBase, setSoulModelBase] = useState(null);
  const soulModelTrimmed = soulModel.provider ? { provider: soulModel.provider, model: soulModel.model.trim() } : null;
  const soulModelDirty = Boolean(data?.settings && soulModelTrimmed && !modelMatches(soulModelBase, soulModelTrimmed));

  const dirtyRef = useRef({ models: false, soulModel: false, owner: false, urgent: false, capture: false, soul: false });
  dirtyRef.current = { models: modelsDirty, soulModel: soulModelDirty, owner: ownerDirty, urgent: urgentDirty, capture: captureDirty, soul: soulDirty };
  const draftVerRef = useRef({ models: 0, soulModel: 0, owner: 0, urgent: 0, capture: 0, soul: 0 });
  const hasDataRef = useRef(false);
  hasDataRef.current = Boolean(data?.settings);

  const markDirty = useCallback(sec => {
    draftVerRef.current[sec] = (draftVerRef.current[sec] || 0) + 1;
    dirtyRef.current[sec] = true;
    if (sec === 'models') setModelsDirty(true);
    else if (sec === 'owner') setOwnerDirty(true);
    else if (sec === 'urgent') setUrgentDirty(true);
    else if (sec === 'capture') setCaptureDirty(true);
    else if (sec === 'soul') setSoulDirty(true);
  }, []);
  const [fbGroupNotes, setFbGroupNotes] = useState({ provider: '', model: '' });
  const [fbCoordination, setFbCoordination] = useState({ provider: '', model: '' });
  const [groupParams, setGroupParams] = useState({ temperature: '', max_tokens: '', timeout_s: '', thinking_mode: 'default' });
  const [coordParams, setCoordParams] = useState({ temperature: '', max_tokens: '', timeout_s: '', thinking_mode: 'default' });
  const [testingSlots, setTestingSlots] = useState(() => new Set());
  const [testResults, setTestResults] = useState({});
  const slotSigsRef = useRef({});
  const slotRoutesRef = useRef({ soul: soulModel, fb_group_notes: fbGroupNotes, fb_coordination: fbCoordination });
  slotRoutesRef.current = { soul: soulModel, fb_group_notes: fbGroupNotes, fb_coordination: fbCoordination };
  const serverGroupParamsDraft = toSlotParamsDraft(data?.settings?.models?.slot_params?.group_notes);
  const serverCoordParamsDraft = toSlotParamsDraft(data?.settings?.models?.slot_params?.coordination);
  slotSigsRef.current = {
    group_notes: slotSig(groupNotes, groupParams),
    coordination: slotSig(coordination, coordParams),
    fb_group_notes: slotSig(fbGroupNotes, serverGroupParamsDraft),
    fb_coordination: slotSig(fbCoordination, serverCoordParamsDraft),
    soul: slotSig(soulModel, serverGroupParamsDraft),
    soul_section: slotSig(soulModel, serverGroupParamsDraft),
  };

  // Custom provider editor (never persist plaintext API key across sections)
  const [providerFormOpen, setProviderFormOpen] = useState(false);
  const [editingProviderId, setEditingProviderId] = useState(null);
  const [editingProviderOrigUrl, setEditingProviderOrigUrl] = useState('');
  const [provId, setProvId] = useState('');
  const [provName, setProvName] = useState('');
  const [provUrl, setProvUrl] = useState('');
  const [provKey, setProvKey] = useState('');
  const [provKeyMasked, setProvKeyMasked] = useState('');
  const [provClearKey, setProvClearKey] = useState(false);
  const [provThinking, setProvThinking] = useState('default');
  const [provModelsText, setProvModelsText] = useState('');
  const [provEnabled, setProvEnabled] = useState(true);
  const [fetchingModels, setFetchingModels] = useState(false);

  // Owner identity drafts
  const [ownerName, setOwnerName] = useState('');
  const [ownerAliasesText, setOwnerAliasesText] = useState('');
  const [ownerRoleNote, setOwnerRoleNote] = useState('');
  const [ownerQqSet, setOwnerQqSet] = useState([]);
  const [ownerQqExtra, setOwnerQqExtra] = useState('');
  const [ownerWxSet, setOwnerWxSet] = useState([]);
  const [ownerWxExtra, setOwnerWxExtra] = useState('');

  // Urgent rules drafts
  const [urgentEnabled, setUrgentEnabled] = useState(true);
  const [notifyModelUrgent, setNotifyModelUrgent] = useState(true);
  const [modelPromptHint, setModelPromptHint] = useState('');
  const [notifyAtMe, setNotifyAtMe] = useState(true);
  const [notifyOwnerName, setNotifyOwnerName] = useState(true);
  const [notifyHighTodo, setNotifyHighTodo] = useState(true);
  const [notifySchedule, setNotifySchedule] = useState(true);
  const [notifyKeywords, setNotifyKeywords] = useState(false);
  const [keywordsText, setKeywordsText] = useState('');
  const [quietStart, setQuietStart] = useState('');
  const [quietEnd, setQuietEnd] = useState('');
  const [chDesktop, setChDesktop] = useState(true);
  const [chSoul, setChSoul] = useState(true);
  const [chClawbot, setChClawbot] = useState(true);
  const [includeClawbotTest, setIncludeClawbotTest] = useState(false);
  const [urgentTesting, setUrgentTesting] = useState(false);
  const [urgentReport, setUrgentReport] = useState(null);

  // Capture & budget drafts
  const [ocrEngine, setOcrEngine] = useState('auto');
  const [idleSeconds, setIdleSeconds] = useState('15');
  const [captureMode, setCaptureMode] = useState('blacklist');
  const [taskbarToggle, setTaskbarToggle] = useState(true);
  const [phoneNotifEnabled, setPhoneNotifEnabled] = useState(false);
  const [phonePollMs, setPhonePollMs] = useState('250');
  const [phoneBurstMs, setPhoneBurstMs] = useState('65');
  const [phoneBurstDurMs, setPhoneBurstDurMs] = useState('4000');
  const [normalLimit, setNormalLimit] = useState('60000');
  const [importantLimit, setImportantLimit] = useState('150000');
  const [coordTurns, setCoordTurns] = useState('24');
  const [coordPromptTokens, setCoordPromptTokens] = useState('28000');
  const [recentContextCount, setRecentContextCount] = useState('6');
  const [dailyHhmm, setDailyHhmm] = useState('21:30');

  // Soul differential save baseline + proactive preview (store raw error object for live clean-mode rendering)
  const [soul, setSoul] = useState(null);
  const [soulBase, setSoulBase] = useState(null);
  const [seconds, setSeconds] = useState('5');
  const [promptText, setPromptText] = useState('');
  const [proactivePreview, setProactivePreview] = useState(null);
  const [previewLoading, setPreviewLoading] = useState('');
  const [previewErr, setPreviewErr] = useState(null);

  // Space local preferences drafts
  const [bootMode, setBootMode] = useState(() => boot?.mode?.() || 'always');
  const [spacePrompts, setSpacePrompts] = useState(() => spacePrefs?.quickPrompts || []);
  const [spacePromptsDirty, setSpacePromptsDirty] = useState(false);
  useEffect(() => {
    const syncBoot = () => setBootMode(boot?.mode?.() || 'always');
    window.addEventListener('dafeiyu:boot-volume', syncBoot);
    return () => window.removeEventListener('dafeiyu:boot-volume', syncBoot);
  }, [boot]);
  useEffect(() => {
    if (!spacePromptsDirty) setSpacePrompts(spacePrefs?.quickPrompts || []);
  }, [spacePrefs?.quickPrompts, spacePromptsDirty]);

  const mountedRef = useRef(true);
  const sectionRef = useRef(section);
  sectionRef.current = section;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;
  const seqRef = useRef(0);
  const pendingRef = useRef(null);
  const actionRef = useRef(null);
  const actionMetaRef = useRef(null);
  const actionGenRef = useRef(0);
  const submittingRef = useRef(false);

  // Separate controllers for preview, fetch-models, per-slot model tests, and urgent self-test
  const previewCtrlRef = useRef(null);
  const fetchModelsCtrlRef = useRef(null);
  const providerFormGenRef = useRef(0);
  const slotTestCtrlsRef = useRef(new Map());
  const urgentTestCtrlRef = useRef(null);
  const urgentTestingRef = useRef(false);

  const cancelFetchModels = useCallback(() => {
    providerFormGenRef.current += 1;
    fetchModelsCtrlRef.current?.abort();
    fetchModelsCtrlRef.current = null;
    if (mountedRef.current) setFetchingModels(false);
  }, []);

  const cancelSlotTests = useCallback(() => {
    for (const c of slotTestCtrlsRef.current.values()) c.abort();
    slotTestCtrlsRef.current.clear();
    if (mountedRef.current) setTestingSlots(new Set());
  }, []);

  const cancelUrgentTest = useCallback((markUncertain = false) => {
    const prev = urgentTestCtrlRef.current;
    if (!prev) return;
    urgentTestCtrlRef.current = null;
    urgentTestingRef.current = false;
    if (markUncertain) pendingUrgentTestUncertain = true;
    prev.abort();
    if (mountedRef.current) {
      setUrgentTesting(false);
      if (markUncertain) setUncertainTick(n => n + 1);
    }
  }, []);

  const abortInFlight = useCallback(() => {
    previewCtrlRef.current?.abort();
    previewCtrlRef.current = null;
    cancelFetchModels();
    cancelSlotTests();
    cancelUrgentTest(true);
    if (mountedRef.current) setPreviewLoading('');
    const prev = actionRef.current;
    const meta = actionMetaRef.current;
    if (!prev) return;
    actionRef.current = null;
    actionMetaRef.current = null;
    submittingRef.current = false;
    if (meta) {
      if (meta.includesSectionBody !== false) {
        addPendingUncertain(meta.section, meta.kind, { submittedVer: meta.submittedVer });
      }
      if (meta.includesSoulModel) {
        pendingSoulModelUncertain = { submittedVer: meta.submittedSoulModelVer };
      }
    }
    prev.abort();
    if (mountedRef.current) {
      setBusy(false);
      if (meta) setUncertainTick(n => n + 1);
    }
  }, [cancelFetchModels, cancelSlotTests, cancelUrgentTest]);

  useEffect(
    () => () => {
      mountedRef.current = false;
      seqRef.current += 1;
      pendingRef.current?.abort();
      abortInFlight();
    },
    [abortInFlight],
  );

  // Clear plaintext API key whenever leaving models or hiding the settings pane (P2-6)
  useEffect(() => {
    if (hidden || section !== 'models') {
      setProvKey('');
      cancelFetchModels();
    }
  }, [hidden, section, cancelFetchModels]);

  const prevSectionRef = useRef(section);
  useEffect(() => {
    if (prevSectionRef.current !== section) {
      const prevSec = prevSectionRef.current;
      prevSectionRef.current = section;
      if (section === 'system') return; // Hidden keep-alive while viewing SystemWorkspace
      if (actionMetaRef.current && actionMetaRef.current.section !== section) {
        abortInFlight();
      } else {
        if (prevSec === 'soul') {
          previewCtrlRef.current?.abort();
          previewCtrlRef.current = null;
          setPreviewLoading('');
        }
        if (prevSec === 'urgent') cancelUrgentTest(true);
        if (prevSec === 'models') {
          cancelFetchModels();
          cancelSlotTests();
        }
      }
      setActionErrorState(old => (old?.section === section ? old : null));
      setFeedbackState(old => (old?.section === section ? old : null));
    }
  }, [section, abortInFlight, cancelFetchModels, cancelSlotTests, cancelUrgentTest]);

  const invalidateSlotTest = useCallback(slotKey => {
    const keys = slotKey === 'soul' || slotKey === 'soul_section' ? ['soul', 'soul_section'] : [slotKey];
    let removedCtrl = false;
    for (const k of keys) {
      const ctrl = slotTestCtrlsRef.current.get(k);
      if (ctrl) {
        slotTestCtrlsRef.current.delete(k);
        ctrl.abort();
        removedCtrl = true;
      }
    }
    if (removedCtrl && mountedRef.current) {
      setTestingSlots(new Set(slotTestCtrlsRef.current.keys()));
    }
    setTestResults(old => {
      let changed = false;
      const next = { ...old };
      for (const k of keys) {
        if (Object.hasOwn(next, k)) {
          delete next[k];
          changed = true;
        }
      }
      return changed ? next : old;
    });
  }, []);

  const applySnapshot = useCallback((s, scope = 'all', forceClean = false, opts = {}) => {
    setData(s);
    setSettingsStale(false);
    if (!s?.settings) return;

    const nextServerGroupParams = toSlotParamsDraft(s.settings.models.slot_params?.group_notes);
    const nextServerCoordParams = toSlotParamsDraft(s.settings.models.slot_params?.coordination);

    // Independent shared soul_default_model sync across ALL snapshot paths:
    // Priority 1: if user edited Soul model AFTER an uncertain submit (even reverting to old baseline),
    // unconditionally preserve user's draft across ALL sections and refresh server baseline only!
    const hasSoulModelPostSubmitEdit = Boolean(
      pendingSoulModelUncertain &&
      typeof pendingSoulModelUncertain.submittedVer === 'number' &&
      draftVerRef.current.soulModel !== pendingSoulModelUncertain.submittedVer,
    );
    let nextSoulRoute = slotRoutesRef.current.soul;
    if (opts.syncSoulModelBase || hasSoulModelPostSubmitEdit) {
      if (s.soul_default_model !== undefined) setSoulModelBase(s.soul_default_model ?? null);
    } else if (opts.syncSoulModel || scope === 'soul_model' || !dirtyRef.current.soulModel) {
      nextSoulRoute = s.soul_default_model ?? { provider: '', model: '' };
      setSoulModel(nextSoulRoute);
      setSoulModelBase(s.soul_default_model ?? null);
    } else if (s.soul_default_model !== undefined) {
      // Preserve unsaved Soul model draft while keeping authoritative server baseline fresh.
      setSoulModelBase(s.soul_default_model ?? null);
    }
    if (slotSig(nextSoulRoute, nextServerGroupParams) !== slotSigsRef.current.soul) {
      invalidateSlotTest('soul');
    }
    if (scope === 'soul_model' || scope === 'catalog_only') {
      if (slotSig(slotRoutesRef.current.fb_group_notes, nextServerGroupParams) !== slotSigsRef.current.fb_group_notes) {
        invalidateSlotTest('fb_group_notes');
      }
      if (slotSig(slotRoutesRef.current.fb_coordination, nextServerCoordParams) !== slotSigsRef.current.fb_coordination) {
        invalidateSlotTest('fb_coordination');
      }
      return;
    }

    const syncModels = (scope === 'all' && !dirtyRef.current.models) || scope === 'models';
    if (syncModels) {
      const nextGroup = s.settings.models.group_notes ?? { provider: '', model: '' };
      const nextCoord = s.settings.models.coordination ?? { provider: '', model: '' };
      const nextFbGroup = s.settings.models.fallback_group_notes ?? { provider: '', model: '' };
      const nextFbCoord = s.settings.models.fallback_coordination ?? { provider: '', model: '' };
      if (slotSig(nextGroup, nextServerGroupParams) !== slotSigsRef.current.group_notes) invalidateSlotTest('group_notes');
      if (slotSig(nextCoord, nextServerCoordParams) !== slotSigsRef.current.coordination) invalidateSlotTest('coordination');
      if (slotSig(nextFbGroup, nextServerGroupParams) !== slotSigsRef.current.fb_group_notes) invalidateSlotTest('fb_group_notes');
      if (slotSig(nextFbCoord, nextServerCoordParams) !== slotSigsRef.current.fb_coordination) invalidateSlotTest('fb_coordination');
      setGroupNotes(nextGroup);
      setCoordination(nextCoord);
      setFbGroupNotes(nextFbGroup);
      setFbCoordination(nextFbCoord);
      setGroupParams(nextServerGroupParams);
      setCoordParams(nextServerCoordParams);
      if (scope === 'models' || forceClean) setModelsDirty(false);
    } else {
      // Fallback slots inherit live server slot_params even when models form is dirty.
      if (slotSig(slotRoutesRef.current.fb_group_notes, nextServerGroupParams) !== slotSigsRef.current.fb_group_notes) {
        invalidateSlotTest('fb_group_notes');
      }
      if (slotSig(slotRoutesRef.current.fb_coordination, nextServerCoordParams) !== slotSigsRef.current.fb_coordination) {
        invalidateSlotTest('fb_coordination');
      }
    }
    if ((scope === 'all' && !dirtyRef.current.soul) || scope === 'soul') {
      setSoul(s.settings.soul);
      setSoulBase(s.settings.soul);
      setSeconds(String(s.settings.soul?.busy_ack_seconds ?? 5));
      setPromptText((s.settings.soul?.quick_prompts ?? DEFAULT_SOUL_PROMPTS).join('\n'));
      if (scope === 'soul' || forceClean) setSoulDirty(false);
    } else if (opts.syncSoulBase) {
      setSoulBase(s.settings.soul);
    }
    if ((scope === 'all' && !dirtyRef.current.owner) || scope === 'owner') {
      setOwnerName(s.settings.owner_profile.display_name || '');
      setOwnerAliasesText((s.settings.owner_profile.aliases || []).join('，'));
      setOwnerRoleNote(s.settings.owner_profile.role_note || '');
      const discQq = new Set(s.discovered_accounts?.qq || []);
      setOwnerQqSet((s.settings.owner_profile.qq_accounts || []).filter(id => discQq.has(id)));
      setOwnerQqExtra((s.settings.owner_profile.qq_accounts || []).filter(id => !discQq.has(id)).join(', '));
      const discWx = new Set(s.discovered_accounts?.wechat || []);
      setOwnerWxSet((s.settings.owner_profile.wechat_accounts || []).filter(id => discWx.has(id)));
      setOwnerWxExtra((s.settings.owner_profile.wechat_accounts || []).filter(id => !discWx.has(id)).join(', '));
      if (scope === 'owner' || forceClean) setOwnerDirty(false);
    }
    if ((scope === 'all' && !dirtyRef.current.urgent) || scope === 'urgent') {
      const u = s.settings.urgent_rules;
      setUrgentEnabled(Boolean(u.enabled));
      setNotifyModelUrgent(u.notify_model_urgent !== false);
      setModelPromptHint(u.model_prompt_hint ?? '');
      setNotifyAtMe(Boolean(u.notify_at_me));
      setNotifyOwnerName(Boolean(u.notify_owner_name));
      setNotifyHighTodo(Boolean(u.notify_high_priority_todo));
      setNotifySchedule(Boolean(u.notify_schedule_change));
      setNotifyKeywords(Boolean(u.notify_keywords));
      setKeywordsText((u.keywords || []).join('，'));
      setQuietStart(u.quiet_hours_start ?? '');
      setQuietEnd(u.quiet_hours_end ?? '');
      setChDesktop(Boolean(u.channels?.desktop));
      setChSoul(Boolean(u.channels?.soul));
      setChClawbot(Boolean(u.channels?.clawbot));
      if (scope === 'urgent' || forceClean) setUrgentDirty(false);
    }
    if ((scope === 'all' && !dirtyRef.current.capture) || scope === 'capture') {
      setOcrEngine(s.wechat_adapter?.ocr_engine || 'auto');
      setIdleSeconds(String(s.wechat_adapter?.foreground_idle_seconds ?? 15));
      setCaptureMode(s.wechat_adapter?.capture_mode === 'selected' ? 'selected' : 'blacklist');
      setTaskbarToggle(s.wechat_adapter?.taskbar_toggle_enabled !== false);
      if (s.phone_adapter) {
        setPhoneNotifEnabled(Boolean(s.phone_adapter.notification_enabled));
        setPhonePollMs(String(s.phone_adapter.poll_ms ?? 250));
        setPhoneBurstMs(String(s.phone_adapter.burst_poll_ms ?? 65));
        setPhoneBurstDurMs(String(s.phone_adapter.burst_duration_ms ?? 4000));
      }
      setNormalLimit(String(s.settings.defaults.normal_token_limit));
      setImportantLimit(String(s.settings.defaults.important_token_limit));
      setCoordTurns(String(s.settings.defaults.coord_max_turns));
      setCoordPromptTokens(String(s.settings.defaults.coord_max_prompt_tokens));
      setRecentContextCount(String(s.settings.defaults.recent_context_count ?? 6));
      setDailyHhmm(s.settings.defaults.default_group_daily_hhmm ?? '21:30');
      if (scope === 'capture' || forceClean) setCaptureDirty(false);
    }
  }, [invalidateSlotTest]);

  const refresh = useCallback(
    async (force = false, targetSection = sectionRef.current) => {
      if (!mountedRef.current || hiddenRef.current || targetSection === 'space' || targetSection === 'system') return null;
      if (submittingRef.current || urgentTestingRef.current) return null;
      if (force !== true && (document.hidden || pausedRef.current)) return null;
      if (targetSection !== sectionRef.current) return null;
      const id = ++seqRef.current;
      pendingRef.current?.abort();
      const ctrl = (pendingRef.current = new AbortController());
      const sig = AbortSignal.any([ctrl.signal, AbortSignal.timeout(12000)]);
      try {
        const res = await requestDafeiyu('settings', undefined, sig);
        if (!mountedRef.current || id !== seqRef.current || ctrl.signal.aborted || sectionRef.current !== targetSection) {
          return null;
        }
        const pendingEntries = !pausedRef.current ? getPendingEntries(targetSection) : [];
        const isSharedSoulSection = targetSection === 'models' || targetSection === 'soul';
        const sharedSoulRec = !pausedRef.current && isSharedSoulSection ? pendingSoulModelUncertain : null;
        if (pendingEntries.length > 0 || sharedSoulRec) {
          // Operation-scoped & version-checked reconciliation:
          // - Never clobber unrelated unsaved drafts.
          // - Never overwrite newer edits made AFTER an uncertain write failure (draftVer > submittedVer)!
          const persistEntry = pendingEntries.find(
            ([k]) => k === 'persist:' + targetSection || k === 'persist:' + targetSection + '+soulModel',
          );
          const hadPersist = Boolean(persistEntry);
          const persistMeta = persistEntry?.[1] || {};
          const sectionEditedAfter =
            hadPersist &&
            typeof persistMeta.submittedVer === 'number' &&
            draftVerRef.current[targetSection] !== persistMeta.submittedVer;
          const soulModelEditedAfter =
            Boolean(sharedSoulRec) &&
            typeof sharedSoulRec.submittedVer === 'number' &&
            draftVerRef.current.soulModel !== sharedSoulRec.submittedVer;
          const hadProvider = pendingEntries.some(([k]) => k === 'provider_save' || k === 'provider_delete');
          const hadBudget = pendingEntries.some(([k]) => k === 'apply_budget');

          const syncOpts = {
            syncSoulModel: Boolean(sharedSoulRec && !soulModelEditedAfter),
            syncSoulModelBase: Boolean(sharedSoulRec && soulModelEditedAfter),
            syncSoulBase: Boolean(hadPersist && targetSection === 'soul' && sectionEditedAfter),
          };
          if (hadPersist && !sectionEditedAfter) {
            applySnapshot(res, targetSection, true, syncOpts);
            applySnapshot(res, 'all', false, syncOpts);
          } else {
            applySnapshot(res, 'all', false, syncOpts);
          }
          clearPendingUncertain(targetSection);
          if (sharedSoulRec) pendingSoulModelUncertain = null;
          setUncertainTick(n => n + 1);
          const hints = [];
          if (hadPersist) {
            hints.push(
              sectionEditedAfter
                ? '已核对服务器最新配置，并保留你失败后继续修改的新草稿，核对无误后可重新保存'
                : '已重新同步服务器最新配置，请先核对后再决定是否保存',
            );
          } else if (sharedSoulRec) {
            hints.push(
              soulModelEditedAfter
                ? '已核对服务器最新 Soul 默认模型，并保留你继续修改的新模型草稿'
                : '已重新同步服务器最新 Soul 默认模型，请先核对后再决定是否保存',
            );
          }
          if (hadProvider) hints.push('已刷新自定义供应商目录，请核对刚才的供应商增删是否生效（未保存路由草稿已保留）');
          if (hadBudget) hints.push('上次一键同步会话预算中断，请前往「人脉与频道」核对各会话当前预算（表单草稿已保留）');
          if (hints.length > 0) setReconcileState({ section: targetSection, text: hints.join('；') + '。' });
        } else {
          applySnapshot(res, 'all', false);
        }
        setLoadErrorState(old => (old?.section === targetSection ? null : old));
        setUpdatedAt(Date.now());
        return res;
      } catch (err) {
        if (mountedRef.current && id === seqRef.current && !ctrl.signal.aborted && sectionRef.current === targetSection) {
          // Only mark stale on explicit refresh or when no baseline is loaded; silent background poll glitches don't lock dirty forms.
          if (force || !hasDataRef.current) setSettingsStale(true);
          setLoadErrorState({ section: targetSection, err });
        }
        return null;
      }
    },
    [applySnapshot],
  );

  useEffect(() => {
    if (paused || hidden) {
      abortInFlight();
      return;
    }
    if (section === 'space' || section === 'system') return;
    void refresh(true, section);
    const onSync = () => void refresh(false, sectionRef.current);
    window.addEventListener('dafeiyu:soul-session-updated', onSync);
    return () => {
      window.removeEventListener('dafeiyu:soul-session-updated', onSync);
      seqRef.current += 1;
      pendingRef.current?.abort();
    };
  }, [paused, hidden, section, refresh, abortInFlight]);

  async function runAction(kind, fn, defaultOk, actionMeta = {}) {
    if (submittingRef.current) return false;
    const origin = sectionRef.current;
    const gen = ++actionGenRef.current;
    submittingRef.current = true;
    seqRef.current += 1;
    pendingRef.current?.abort();
    const ctrl = (actionRef.current = new AbortController());
    actionMetaRef.current = {
      section: origin,
      kind,
      submittedVer: actionMeta.submittedVer,
      submittedSoulModelVer: actionMeta.submittedSoulModelVer,
      includesSoulModel: Boolean(actionMeta.includesSoulModel),
      includesSectionBody: actionMeta.includesSectionBody !== false,
    };
    const cancelSig = ctrl.signal;
    setBusy(true);
    setActionErrorState(old => (old?.section === origin ? null : old));
    setFeedbackState(old => (old?.section === origin ? null : old));
    setReconcileState(old => (old?.section === origin ? null : old));
    try {
      const outcome = await fn(cancelSig, origin);
      if (!mountedRef.current || cancelSig.aborted || gen !== actionGenRef.current || sectionRef.current !== origin) {
        return false;
      }
      if (outcome && typeof outcome === 'object' && outcome.warnErr) {
        setActionErrorState({ section: origin, err: outcome.warnErr });
      } else {
        const msg = typeof outcome === 'string' ? outcome : outcome?.msg;
        setFeedbackState({ section: origin, text: msg || defaultOk });
      }
      window.dispatchEvent(new Event('dafeiyu:soul-session-updated'));
      return true;
    } catch (err) {
      if (mountedRef.current && !cancelSig.aborted && gen === actionGenRef.current && sectionRef.current === origin) {
        if (isUncertainWriteError(err)) {
          if (actionMeta.includesSectionBody !== false) {
            addPendingUncertain(origin, kind, { submittedVer: actionMeta.submittedVer });
          }
          if (actionMeta.includesSoulModel) {
            pendingSoulModelUncertain = { submittedVer: actionMeta.submittedSoulModelVer };
          }
          setUncertainTick(n => n + 1);
        }
        setActionErrorState({ section: origin, err });
      }
      return false;
    } finally {
      if (actionRef.current === ctrl) {
        actionRef.current = null;
        actionMetaRef.current = null;
        submittingRef.current = false;
        if (mountedRef.current) setBusy(false);
      }
    }
  }

  async function persistSettings(payload, scope, okText) {
    const includesSoulModel = Boolean(payload.soul_default_model);
    const includesSectionBody = scope === 'soul' ? Boolean(payload.soul) : true;
    const kind = 'persist:' + scope + (includesSoulModel ? '+soulModel' : '');
    const submittedVer = draftVerRef.current[scope] || 0;
    const submittedSoulModelVer = includesSoulModel ? draftVerRef.current.soulModel || 0 : undefined;
    return await runAction(
      kind,
      async (cancelSig, origin) => {
        const updated = await requestDafeiyu(
          'settings',
          payload,
          AbortSignal.any([cancelSig, AbortSignal.timeout(15000)]),
        );
        if (mountedRef.current && !cancelSig.aborted && sectionRef.current === origin) {
          seqRef.current += 1;
          pendingRef.current?.abort();
          applySnapshot(updated, includesSectionBody ? scope : 'soul_model', true, { syncSoulModel: includesSoulModel });
          setLoadErrorState(old => (old?.section === origin ? null : old));
          setUpdatedAt(Date.now());
          if (payload.soul_default_model && !modelMatches(updated.soul_default_model, payload.soul_default_model)) {
            return {
              warnErr: safeClientError('其他设置已保存，但 DSH 宿主未确认所选模型，已恢复显示当前模型。'),
            };
          }
        }
        return okText;
      },
      okText,
      { submittedVer, submittedSoulModelVer, includesSoulModel, includesSectionBody },
    );
  }

  function openNewProvider(preset) {
    cancelFetchModels();
    setActionErrorState(old => (old?.section === 'models' ? null : old));
    setEditingProviderId(null);
    setEditingProviderOrigUrl('');
    setProvId(preset?.id ?? '');
    setProvName(preset?.display_name ?? '');
    setProvUrl(preset?.base_url ?? '');
    setProvKey('');
    setProvKeyMasked('');
    setProvClearKey(false);
    setProvThinking(preset?.thinking_mode ?? 'default');
    setProvModelsText(preset?.models ?? '');
    setProvEnabled(true);
    setProviderFormOpen(true);
  }

  function openEditProvider(p) {
    cancelFetchModels();
    setActionErrorState(old => (old?.section === 'models' ? null : old));
    setEditingProviderId(p.id);
    setEditingProviderOrigUrl(p.base_url || '');
    setProvId(p.id);
    setProvName(p.display_name);
    setProvUrl(p.base_url);
    setProvKey('');
    setProvKeyMasked(p.api_key_masked || '');
    setProvClearKey(false);
    setProvThinking(p.thinking_mode || 'default');
    setProvModelsText((p.models || []).map(m => m.id).join(', '));
    setProvEnabled(p.enabled !== false);
    setProviderFormOpen(true);
  }

  function closeProviderForm() {
    cancelFetchModels();
    setProvKey('');
    setProvClearKey(false);
    setProviderFormOpen(false);
  }

  const editingOriginChanged = Boolean(
    editingProviderId && editingProviderOrigUrl && provUrl.trim() && !sameOriginUrl(editingProviderOrigUrl, provUrl.trim()),
  );
  const needsKeyDecisionOnUrlChange = Boolean(
    editingOriginChanged && provKeyMasked && !provKey.trim() && !provClearKey,
  );

  async function saveCustomProviderForm(e) {
    e.preventDefault();
    const idClean = provId.trim();
    const urlClean = provUrl.trim();
    if (!idClean || !urlClean) {
      setActionErrorState({ section: 'models', err: safeClientError('请填写供应商 ID 与接口地址 Base URL。') });
      return;
    }
    if (!editingProviderId && (data?.custom_providers || []).some(p => p.id.toLowerCase() === idClean.toLowerCase())) {
      setActionErrorState({ section: 'models', err: safeClientError(`供应商 ID「${idClean}」已存在，请更换新标识或在上方列表点击「编辑」。`) });
      return;
    }
    if ((data?.catalog || []).some(c => c.source === 'host' && c.provider.toLowerCase() === idClean.toLowerCase())) {
      setActionErrorState({
        section: 'models',
        err: safeClientError(`供应商 ID「${idClean}」与 DSH 宿主内置供应商重名，请更换其他标识（例如加 custom- 前缀）。`),
      });
      return;
    }
    if (needsKeyDecisionOnUrlChange) {
      setActionErrorState({
        section: 'models',
        err: safeClientError('接口地址来源已变更，为防止旧密钥发往新地址，请重新填写新 API Key 或勾选「清除已存密钥」。'),
      });
      return;
    }
    await runAction(
      'provider_save',
      async (cancelSig, origin) => {
        const updated = await requestDafeiyu(
          'settings/provider',
          {
            id: idClean,
            display_name: provName.trim() || idClean,
            base_url: urlClean,
            ...(provKey.trim() ? { api_key: provKey.trim() } : {}),
            ...(provClearKey ? { clear_api_key: true } : {}),
            ...(!editingProviderId ? { create_only: true } : {}),
            thinking_mode: provThinking,
            models: parseListText(provModelsText),
            enabled: provEnabled,
          },
          AbortSignal.any([cancelSig, AbortSignal.timeout(15000)]),
        );
        if (mountedRef.current && !cancelSig.aborted && sectionRef.current === origin) {
          seqRef.current += 1;
          pendingRef.current?.abort();
          applySnapshot(updated, 'all', false);
          setLoadErrorState(old => (old?.section === origin ? null : old));
          setProviderFormOpen(false);
          setProvKey('');
          setProvClearKey(false);
          setUpdatedAt(Date.now());
        }
        return '自定义供应商已保存（密钥已独立存入本机凭据文件）';
      },
      '自定义供应商已保存',
    );
  }

  async function removeCustomProvider(id) {
    await runAction(
      'provider_delete',
      async (cancelSig, origin) => {
        const updated = await requestDafeiyu(
          'settings/provider-delete',
          { id },
          AbortSignal.any([cancelSig, AbortSignal.timeout(15000)]),
        );
        if (mountedRef.current && !cancelSig.aborted && sectionRef.current === origin) {
          seqRef.current += 1;
          pendingRef.current?.abort();
          applySnapshot(updated, 'all', false);
          setLoadErrorState(old => (old?.section === origin ? null : old));
          if (editingProviderId === id) closeProviderForm();
          setUpdatedAt(Date.now());
        }
        return '已删除自定义供应商';
      },
      '已删除自定义供应商',
    );
  }

  async function fetchModelsForForm(existingId) {
    if (!provUrl.trim() || fetchingModels) return;
    if (needsKeyDecisionOnUrlChange) {
      setActionErrorState({
        section: 'models',
        err: safeClientError('接口地址来源已变更，请先填写新 API Key 或勾选「清除已存密钥」后再拉取模型。'),
      });
      return;
    }
    fetchModelsCtrlRef.current?.abort();
    const ctrl = (fetchModelsCtrlRef.current = new AbortController());
    const formGen = providerFormGenRef.current;
    setFetchingModels(true);
    setActionErrorState(old => (old?.section === 'models' ? null : old));
    setFeedbackState(old => (old?.section === 'models' ? null : old));
    try {
      const canReuseStoredKey = Boolean(existingId && !editingOriginChanged && !provClearKey);
      const res = await requestDafeiyu(
        'settings/fetch-models',
        {
          ...(canReuseStoredKey ? { provider_id: existingId } : {}),
          ...(provUrl.trim() ? { base_url: provUrl.trim() } : {}),
          ...(provKey.trim() ? { api_key: provKey.trim() } : {}),
          ...(provClearKey ? { clear_api_key: true } : {}),
        },
        AbortSignal.any([ctrl.signal, AbortSignal.timeout(15000)]),
      );
      if (
        !mountedRef.current ||
        ctrl.signal.aborted ||
        formGen !== providerFormGenRef.current ||
        sectionRef.current !== 'models'
      ) {
        return;
      }
      const ids = (res?.models || []).map(m => m.id);
      if (ids.length) {
        setProvModelsText(ids.join(', '));
        setFeedbackState({ section: 'models', text: `成功拉取到 ${ids.length} 个可用模型，保存供应商后即可选用` });
      } else {
        setFeedbackState({ section: 'models', text: '接口已连通，但未返回模型列表，可手动填写模型 ID' });
      }
    } catch (err) {
      if (
        mountedRef.current &&
        !ctrl.signal.aborted &&
        formGen === providerFormGenRef.current &&
        sectionRef.current === 'models'
      ) {
        setActionErrorState({ section: 'models', err });
      }
    } finally {
      if (fetchModelsCtrlRef.current === ctrl) {
        fetchModelsCtrlRef.current = null;
        if (mountedRef.current) setFetchingModels(false);
      }
    }
  }

  async function testSlot(key, route, slot, params, boundSig) {
    if (!route.provider.trim() || !route.model.trim()) {
      setActionErrorState({ section: sectionRef.current, err: safeClientError('请先选择或填写供应商与模型名称后再测试。') });
      return;
    }
    const sig = boundSig ?? slotSig(route, params);
    const prevCtrl = slotTestCtrlsRef.current.get(key);
    prevCtrl?.abort();
    const ctrl = new AbortController();
    slotTestCtrlsRef.current.set(key, ctrl);
    setTestingSlots(new Set(slotTestCtrlsRef.current.keys()));
    const origin = sectionRef.current;
    setActionErrorState(old => (old?.section === origin ? null : old));
    try {
      // Backend testModelRoute allows up to 60s; use 65s client timeout so slow valid probes aren't truncated early.
      const res = await requestDafeiyu(
        'settings/test-model',
        {
          provider: route.provider.trim(),
          model: route.model.trim(),
          slot,
          ...(params ? { params: fromSlotParamsDraft(params) } : {}),
        },
        AbortSignal.any([ctrl.signal, AbortSignal.timeout(65000)]),
      );
      if (!mountedRef.current || ctrl.signal.aborted || slotTestCtrlsRef.current.get(key) !== ctrl) return;
      setTestResults(old => ({ ...old, [key]: { ...res, rawError: res?.error ?? null, sig } }));
    } catch (err) {
      if (!mountedRef.current || ctrl.signal.aborted || slotTestCtrlsRef.current.get(key) !== ctrl) return;
      setTestResults(old => ({
        ...old,
        [key]: {
          ok: false,
          elapsed_ms: 0,
          model_id: `${route.provider}/${route.model}`,
          finish_reason: null,
          json_ok: false,
          usage: null,
          rawError: err,
          sig,
        },
      }));
    } finally {
      if (slotTestCtrlsRef.current.get(key) === ctrl) {
        slotTestCtrlsRef.current.delete(key);
        if (mountedRef.current) setTestingSlots(new Set(slotTestCtrlsRef.current.keys()));
      }
    }
  }

  async function applyBudgetToPolicies(scope, limit, label) {
    await runAction(
      'apply_budget',
      async cancelSig => {
        const res = await requestDafeiyu(
          'settings/apply-budget',
          { scope, daily_token_limit: limit },
          AbortSignal.any([cancelSig, AbortSignal.timeout(15000)]),
        );
        return `${label}：已更新 ${res?.updated_count ?? 0} 个监控会话`;
      },
      label,
    );
  }

  async function runUrgentSelfTest() {
    if (urgentTestingRef.current || pendingUrgentTestUncertain) return;
    // Invalidate any in-flight settings GET so stale polls cannot race with self-test.
    seqRef.current += 1;
    pendingRef.current?.abort();
    urgentTestCtrlRef.current?.abort();
    const ctrl = (urgentTestCtrlRef.current = new AbortController());
    urgentTestingRef.current = true;
    setUrgentTesting(true);
    setUrgentReport(null);
    setActionErrorState(old => (old?.section === 'urgent' ? null : old));
    setFeedbackState(old => (old?.section === 'urgent' ? null : old));
    try {
      const res = await requestDafeiyu(
        'settings/test-urgent',
        { include_clawbot: includeClawbotTest, force: true },
        AbortSignal.any([ctrl.signal, AbortSignal.timeout(15000)]),
      );
      if (!mountedRef.current || ctrl.signal.aborted || sectionRef.current !== 'urgent') return;
      setUrgentReport(res);
      setFeedbackState({ section: 'urgent', text: '要紧提醒联调测试已执行，下方为各通道实测结果' });
      window.dispatchEvent(new Event('dafeiyu:soul-session-updated'));
    } catch (err) {
      if (mountedRef.current && !ctrl.signal.aborted && sectionRef.current === 'urgent') {
        if (isUncertainWriteError(err)) {
          pendingUrgentTestUncertain = true;
          setUncertainTick(n => n + 1);
        }
        setActionErrorState({ section: 'urgent', err });
      }
    } finally {
      if (urgentTestCtrlRef.current === ctrl) {
        urgentTestCtrlRef.current = null;
        urgentTestingRef.current = false;
        if (mountedRef.current) setUrgentTesting(false);
      }
    }
  }

  async function runProactivePreview(kind, backlogEnabled) {
    previewCtrlRef.current?.abort();
    const ctrl = (previewCtrlRef.current = new AbortController());
    setPreviewLoading(kind);
    setProactivePreview(null);
    setPreviewErr(null);
    try {
      const res = await requestDafeiyu(
        `proactive/preview?kind=${kind}&backlog=${backlogEnabled ? '1' : '0'}`,
        undefined,
        AbortSignal.any([ctrl.signal, AbortSignal.timeout(12000)]),
      );
      if (!mountedRef.current || ctrl.signal.aborted || sectionRef.current !== 'soul') return;
      setProactivePreview(res);
    } catch (err) {
      if (mountedRef.current && !ctrl.signal.aborted && sectionRef.current === 'soul') {
        setPreviewErr(err);
      }
    } finally {
      if (previewCtrlRef.current === ctrl) {
        previewCtrlRef.current = null;
        if (mountedRef.current) setPreviewLoading('');
      }
    }
  }

  function toggleItem(list, id, setList) {
    setList(list.includes(id) ? list.filter(x => x !== id) : [...list, id]);
    markDirty('owner');
  }

  if (hidden || section === 'system') return null;

  const meta = SECTION_META[section] || SECTION_META.models;
  const loadError = loadErrorState?.section === section ? loadErrorState.err : null;
  const actionError = actionErrorState?.section === section ? actionErrorState.err : null;
  const feedback = feedbackState?.section === section ? feedbackState.text : '';
  const reconcile = reconcileState?.section === section ? reconcileState.text : '';
  void uncertainTick;
  const sectionUncertainKinds = getPendingEntries(section).map(([k]) => k);
  const hasUncertainSoulModel = (section === 'models' || section === 'soul') && Boolean(pendingSoulModelUncertain);
  const hasUncertainConfigWrite = sectionUncertainKinds.length > 0 || hasUncertainSoulModel;
  const hasUncertainPersist = sectionUncertainKinds.some(k => k.startsWith('persist:')) || hasUncertainSoulModel;
  const hasUncertainProvider = sectionUncertainKinds.some(k => k === 'provider_save' || k === 'provider_delete');
  const hasUncertainBudget = sectionUncertainKinds.includes('apply_budget');
  const hasUncertainUrgentTest = section === 'urgent' && pendingUrgentTestUncertain;

  const settingsReady = Boolean(data?.settings);
  const canSave = settingsReady && !settingsStale;
  const catalog = data?.catalog || [];
  const customProviders = data?.custom_providers || [];
  const activeCustomIds = new Set(customProviders.filter(p => p.enabled !== false).map(p => p.id));
  const hostProviders = catalog.filter(c => c.source === 'host');
  const selectablePool = catalog.filter(c => c.source === 'host' || (c.source === 'custom' && activeCustomIds.has(c.provider)));

  function renderSlotParams(slotKey, params, setParams) {
    const hasCustom = Boolean(params.temperature || params.max_tokens || params.timeout_s || params.thinking_mode !== 'default');
    return (
      <details className="vz-ws-subtle-fold">
        <summary>
          高级推理参数（温度 / 最大输出 / 超时 / 思考模式） · {hasCustom ? '已自定义' : '默认'}
        </summary>
        <div className="vz-ws-fold-body vz-ws-form-grid">
          <label>
            <span>温度（0–2，留空默认）</span>
            <input
              type="number"
              min={0}
              max={2}
              step={0.1}
              placeholder="默认"
              disabled={busy || !settingsReady}
              value={params.temperature}
              onChange={e => {
                setParams({ ...params, temperature: e.target.value });
                markDirty('models');
                invalidateSlotTest(slotKey);
              }}
            />
          </label>
          <label>
            <span>最大输出 Token（64–131072）</span>
            <input
              type="number"
              min={64}
              max={131072}
              step={1}
              placeholder="默认"
              disabled={busy || !settingsReady}
              value={params.max_tokens}
              onChange={e => {
                setParams({ ...params, max_tokens: e.target.value });
                markDirty('models');
                invalidateSlotTest(slotKey);
              }}
            />
          </label>
          <label>
            <span>超时秒数（5–600）</span>
            <input
              type="number"
              min={5}
              max={600}
              step={1}
              placeholder="120"
              disabled={busy || !settingsReady}
              value={params.timeout_s}
              onChange={e => {
                setParams({ ...params, timeout_s: e.target.value });
                markDirty('models');
                invalidateSlotTest(slotKey);
              }}
            />
          </label>
          <label>
            <span>思考 / 推理模式</span>
            <select
              disabled={busy || !settingsReady}
              value={params.thinking_mode}
              onChange={e => {
                setParams({ ...params, thinking_mode: e.target.value });
                markDirty('models');
                invalidateSlotTest(slotKey);
              }}
            >
              <option value="default">跟随供应商默认</option>
              <option value="off">关闭思考（更快更省 Token）</option>
              <option value="on">开启深度思考</option>
            </select>
          </label>
        </div>
      </details>
    );
  }

  function renderRoutePicker(slotKey, title, desc, value, onChange, testRole, allowEmpty = false, opts = {}) {
    const pool = opts.hostOnly ? hostProviders : selectablePool;
    const effectiveParams = opts.params ?? (testRole === 'coordination' ? serverCoordParamsDraft : serverGroupParamsDraft);
    const currentSig = slotSig(value, effectiveParams);
    const rawTestRes = testResults[slotKey];
    const testRes = rawTestRes && rawTestRes.sig === currentSig ? rawTestRes : null;
    const providerValid = Boolean(value.provider && pool.some(p => p.provider === value.provider));
    const isTesting = testingSlots.has(slotKey);
    return (
      <article key={slotKey} className="vz-ws-card" data-setting-slot={slotKey}>
        <div className="vz-ws-card-head">
          <div>
            <strong>{title}</strong>
            <small className="vz-ws-hint">{desc}</small>
          </div>
          <button
            type="button"
            disabled={busy || isTesting || !providerValid || !value.model.trim() || !settingsReady}
            onClick={() => void testSlot(slotKey, value, testRole, opts.params, currentSig)}
          >
            {isTesting ? '测速中…' : '测试连通性'}
          </button>
        </div>
        <RouteFields
          pool={pool}
          value={value}
          onChange={next => {
            onChange(next);
            invalidateSlotTest(slotKey);
            if (opts.onDirty) opts.onDirty();
          }}
          allowEmpty={allowEmpty}
          hostOnly={Boolean(opts.hostOnly)}
          disabled={busy || !settingsReady}
        />
        {opts.params && opts.setParams && renderSlotParams(slotKey, opts.params, opts.setParams)}
        {testRes && (
          <div className="vz-actions" role="status" data-slot-test-result={slotKey}>
            <span className={`vz-badge ${testRes.ok ? (testRes.json_ok ? 'vz-badge-ok' : 'vz-badge-warn') : 'vz-badge-err'}`}>
              {testRes.ok ? (testRes.json_ok ? '连通正常 · JSON 校验通过' : '已连通 · 返回非标准 JSON') : '连通失败'}
            </span>
            <span className="vz-badge">{testRes.elapsed_ms} ms</span>
            {testRes.usage?.total_tokens != null && <span className="vz-badge">{testRes.usage.total_tokens} tokens</span>}
            {testRes.rawError && (
              <small className="vz-ws-hint">
                {devMode ? String(testRes.rawError?.message || testRes.rawError) : humanizeError(testRes.rawError)}
              </small>
            )}
          </div>
        )}
      </article>
    );
  }

  // Compute Soul differential patch against soulBase & soulModelBase
  const soulCfg = soul;
  const soulPro = { ...DEFAULT_PROACTIVE, ...(soulCfg?.proactive || {}) };
  const soulPromptsList = promptText.trim() ? promptText.trim().split(/\r?\n/).map(line => line.trim()) : [];
  const invalidPromptIdx = soulPromptsList.findIndex(line => !line || [...line].length > 80);
  const promptError =
    soulPromptsList.length > 12
      ? '快捷提示最多 12 条'
      : invalidPromptIdx >= 0
        ? `第 ${invalidPromptIdx + 1} 条应为 1–80 字`
        : '';
  const invalidSeconds = seconds.trim() === '' || !Number.isInteger(Number(seconds)) || Number(seconds) < 2 || Number(seconds) > 30;
  const invalidSoulModel =
    Boolean(soulModel.provider) && (!soulModel.model.trim() || !hostProviders.some(p => p.provider === soulModel.provider));
  const invalidProTime = !HHMM_RE.test(soulPro.morning_time) || !HHMM_RE.test(soulPro.evening_time);

  const computeSoulDiff = () => {
    if (!soulCfg) return { payload: {}, count: 0 };
    const base = soulBase;
    const basePro = { ...DEFAULT_PROACTIVE, ...(base?.proactive || {}) };
    const soulPatch = {};
    let count = 0;
    const permDiff = {};
    for (const [k] of PERMISSION_ROWS) {
      if (!base || Boolean(soulCfg.tool_permissions?.[k]) !== Boolean(base.tool_permissions?.[k])) {
        permDiff[k] = Boolean(soulCfg.tool_permissions?.[k]);
      }
    }
    count += Object.keys(permDiff).length;
    if (Object.keys(permDiff).length) soulPatch.tool_permissions = permDiff;
    for (const [k] of EXPERIENCE_ROWS) {
      if (!base || Boolean(soulCfg[k]) !== Boolean(base[k])) {
        soulPatch[k] = Boolean(soulCfg[k]);
        count += 1;
      }
    }
    const nextSec = Number(seconds);
    if (!base || nextSec !== base.busy_ack_seconds) {
      soulPatch.busy_ack_seconds = nextSec;
      count += 1;
    }
    const nextRate = Number(soulCfg.tts_rate ?? 1.0);
    if (!base || nextRate !== Number(base.tts_rate ?? 1.0)) {
      soulPatch.tts_rate = nextRate;
      count += 1;
    }
    if (!base || JSON.stringify(soulPromptsList) !== JSON.stringify(base.quick_prompts || [])) {
      soulPatch.quick_prompts = soulPromptsList;
      count += 1;
    }
    const proDiff = {};
    for (const k of [
      'enabled',
      'morning_enabled',
      'morning_time',
      'evening_enabled',
      'evening_time',
      'followup_enabled',
      'backlog_enabled',
      'polish_enabled',
      'clawbot_enabled',
    ]) {
      if (!base || soulPro[k] !== basePro[k]) proDiff[k] = soulPro[k];
    }
    count += Object.keys(proDiff).length;
    if (Object.keys(proDiff).length) soulPatch.proactive = proDiff;
    const trimmedModel = soulModel.provider ? { provider: soulModel.provider, model: soulModel.model.trim() } : null;
    const modelChanged = Boolean(trimmedModel && !modelMatches(soulModelBase, trimmedModel));
    const payload = {};
    if (Object.keys(soulPatch).length) payload.soul = soulPatch;
    if (modelChanged && trimmedModel) {
      payload.soul_default_model = trimmedModel;
      count += 1;
    }
    return { payload, count };
  };
  const soulPending = section === 'soul' ? computeSoulDiff() : { payload: {}, count: 0 };

  return (
    <section
      className="vz-glass vz-focused-pane"
      data-vizor-workspace="settings"
      data-settings-panel={section}
      aria-label={meta.title}
    >
      <header className="vz-ws-head">
        <div>
          <span className="vz-ws-eyebrow">{meta.eyebrow}</span>
          <h2>{meta.title}</h2>
        </div>
        <div className="vz-ws-head-tools">
          {section !== 'space' && settingsStale && <span className="vz-badge vz-badge-warn">配置待刷新</span>}
          {section !== 'space' && updatedAt && <small className="vz-ws-stamp">同步 {clockFmt.format(updatedAt)}</small>}
          {section !== 'space' && (
            <button
              type="button"
              disabled={busy || urgentTesting}
              aria-label={'刷新' + meta.title}
              onClick={() => void refresh(true, section)}
            >
              ↻ 刷新
            </button>
          )}
        </div>
      </header>

      {(actionError || loadError) && (
        <InlineAlert
          source={meta.title}
          rawError={actionError || loadError}
          message={
            actionError?.userSafe
              ? actionError.message
              : actionError
                ? actionError.status === 400
                  ? '提交的配置项校验未通过，请核对后重试。'
                  : '保存未能确认完成，请先刷新核对服务器最新状态。'
                : '暂时无法读取系统设置，请点重试加载。'
          }
          onRetry={
            busy || urgentTesting
              ? undefined
              : () => {
                  if (submittingRef.current || urgentTestingRef.current) return;
                  setActionErrorState(old => (old?.section === section ? null : old));
                  setLoadErrorState(old => (old?.section === section ? null : old));
                  void refresh(true, section);
                }
          }
          onDismiss={() => {
            setActionErrorState(old => (old?.section === section ? null : old));
            setLoadErrorState(old => (old?.section === section ? null : old));
          }}
        />
      )}

      {section !== 'space' && hasUncertainConfigWrite && (
        <div className="vz-ws-banner" role="status" data-settings-uncertain="1">
          <span>上次保存或操作在等待中中断或超时，结果尚未确认；为防重复或覆盖，请先刷新核对服务器最新状态。</span>
          <button type="button" disabled={busy || urgentTesting} onClick={() => void refresh(true, section)}>
            立即核对
          </button>
        </div>
      )}

      {section === 'urgent' && hasUncertainUrgentTest && (
        <div className="vz-ws-banner" role="status" data-urgent-test-uncertain="1">
          <span>上次要紧提醒测试结果未确认（桌面通知或外发可能已送达）；为防重复打扰，请先到「桌面通知」核对实际送达情况，确认后再解锁重测。</span>
          <button
            type="button"
            data-unlock-urgent-test="1"
            disabled={busy || urgentTesting}
            onClick={() => {
              pendingUrgentTestUncertain = false;
              setUncertainTick(n => n + 1);
              setFeedbackState({ section: 'urgent', text: '已确认送达核对，要紧提醒自检已解锁，可按需重新测试。' });
            }}
          >
            我已核对送达，解锁重测
          </button>
        </div>
      )}

      {section !== 'space' && settingsStale && data?.settings && (
        <div className="vz-ws-banner" role="status" data-settings-stale="1">
          <span>当前显示的配置可能已过期，为防覆盖服务器新值已暂停保存，请先点右上角「刷新」核对。</span>
          <button type="button" disabled={busy || urgentTesting} onClick={() => void refresh(true, section)}>
            立即刷新
          </button>
        </div>
      )}

      {feedback && (
        <div className="vz-ws-status" role="status" data-settings-feedback="1">
          <span>{feedback}</span>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => setFeedbackState(old => (old?.section === section ? null : old))}
          >
            ×
          </button>
        </div>
      )}

      {reconcile && (
        <div className="vz-ws-status" role="status" data-settings-reconcile="1">
          <span>{reconcile}</span>
          <button
            type="button"
            aria-label="关闭核对提示"
            onClick={() => setReconcileState(old => (old?.section === section ? null : old))}
          >
            ×
          </button>
        </div>
      )}

      <div className="vz-ws-body">
        {section !== 'space' && !data?.settings ? (
          <p className="vz-ws-empty">
            {loadError || settingsStale ? '暂时无法读取设置，请点击上方「刷新」重试。' : '正在读取系统设置…'}
          </p>
        ) : (
          <>
            {section === 'models' && (
              <div className="vz-ws-stack">
                <article className="vz-ws-card" data-provider-manager="1">
                  <div className="vz-ws-card-head">
                    <div>
                      <strong>已接入模型供应商</strong>
                      <small className="vz-ws-hint">
                        DSH 宿主内置 {hostProviders.length} 个 · 自定义供应商 {customProviders.length} 个（API Key 独立保存在本机凭据文件，不入台账库与代码仓）
                      </small>
                    </div>
                    <button
                      type="button"
                      className="vz-btn-primary"
                      disabled={busy || !canSave || hasUncertainProvider}
                      onClick={() => openNewProvider()}
                    >
                      + 添加自定义供应商
                    </button>
                  </div>
                  {hostProviders.length > 0 && (
                    <div className="vz-ws-pills">
                      {hostProviders.map(hp => (
                        <span key={hp.provider} className="vz-badge vz-badge-brand">
                          {hp.display_name}（宿主 · {hp.models?.length ?? 0} 模型）
                        </span>
                      ))}
                    </div>
                  )}
                  {customProviders.length > 0 && (
                    <div className="vz-ws-stack">
                      {customProviders.map(cp => (
                        <div key={cp.id} className="vz-ws-toggle-row" data-custom-provider={cp.id}>
                          <div className="vz-ws-toggle-copy">
                            <div className="vz-ws-title-row">
                              <strong>{cp.display_name}</strong>
                              <span className="vz-badge">{cp.id}</span>
                              <span className={`vz-badge ${cp.enabled ? 'vz-badge-ok' : 'vz-badge-warn'}`}>
                                {cp.enabled ? '已启用' : '已停用'}
                              </span>
                              {cp.host_conflict && (
                                <span className="vz-badge vz-badge-err" data-host-conflict={cp.id}>
                                  与宿主重名（已忽略，请删除）
                                </span>
                              )}
                              <span className="vz-badge">
                                {cp.has_api_key ? `Key ${cp.api_key_masked}` : '无 Key（本地/免密）'}
                              </span>
                            </div>
                            <small className="vz-ws-hint">
                              {cp.base_url} · {cp.models?.length ?? 0} 个模型
                            </small>
                          </div>
                          <div className="vz-actions">
                            <button type="button" disabled={busy || !canSave || hasUncertainProvider} onClick={() => openEditProvider(cp)}>
                              编辑
                            </button>
                            <button type="button" disabled={busy || !canSave || hasUncertainProvider} onClick={() => void removeCustomProvider(cp.id)}>
                              删除
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {providerFormOpen && (
                    <form className="vz-ws-edit-box vz-ws-form-grid" onSubmit={saveCustomProviderForm} data-provider-editor="1">
                      <div className="vz-ws-card-head vz-ws-span-all">
                        <strong>{editingProviderId ? `编辑自定义供应商：${editingProviderId}` : '新增自定义 OpenAI 兼容供应商'}</strong>
                        <button type="button" onClick={closeProviderForm}>
                          收起
                        </button>
                      </div>
                      {!editingProviderId && (
                        <div className="vz-ws-pills vz-ws-span-all">
                          <span className="vz-ws-hint">一键模板：</span>
                          {PROVIDER_PRESETS.map(pr => (
                            <button key={pr.id} type="button" onClick={() => openNewProvider(pr)}>
                              {pr.label}
                            </button>
                          ))}
                        </div>
                      )}
                      <label>
                        <span>供应商 ID（英文标识）</span>
                        <input
                          name="provider_id"
                          aria-label="供应商 ID"
                          disabled={busy || Boolean(editingProviderId)}
                          placeholder="例如 custom-deepseek"
                          value={provId}
                          onChange={e => setProvId(e.target.value)}
                        />
                      </label>
                      <label>
                        <span>显示名称</span>
                        <input
                          name="provider_name"
                          aria-label="供应商显示名称"
                          disabled={busy}
                          placeholder="例如 DeepSeek 自建 Key"
                          value={provName}
                          onChange={e => setProvName(e.target.value)}
                        />
                      </label>
                      <label className="vz-ws-span-all">
                        <span>接口地址 Base URL（OpenAI 兼容）</span>
                        <input
                          name="provider_url"
                          aria-label="接口地址 Base URL"
                          disabled={busy}
                          placeholder="https://api.deepseek.com/v1"
                          value={provUrl}
                          onChange={e => {
                            cancelFetchModels();
                            setProvUrl(e.target.value);
                          }}
                        />
                      </label>
                      <label>
                        <span>API Key{provKeyMasked && !provClearKey ? `（当前 ${provKeyMasked}，留空保留）` : '（本地 Ollama 可留空）'}</span>
                        <input
                          name="provider_key"
                          aria-label="API Key"
                          type="password"
                          autoComplete="off"
                          disabled={busy || provClearKey}
                          placeholder={provClearKey ? '保存时将清除已存密钥' : provKeyMasked ? '留空保留现有密钥' : 'sk-...'}
                          value={provKey}
                          onChange={e => {
                            cancelFetchModels();
                            setProvKey(e.target.value);
                          }}
                        />
                      </label>
                      <label>
                        <span>默认思考模式</span>
                        <select disabled={busy} value={provThinking} onChange={e => setProvThinking(e.target.value)}>
                          <option value="default">跟随模型默认</option>
                          <option value="off">关闭思考（推荐速记）</option>
                          <option value="on">开启深度思考</option>
                        </select>
                      </label>
                      {editingProviderId && provKeyMasked && (
                        <div className="vz-actions vz-ws-span-all">
                          <label className="vz-ws-checkpill">
                            <input
                              type="checkbox"
                              name="clear_api_key"
                              checked={provClearKey}
                              disabled={busy}
                              onChange={e => {
                                cancelFetchModels();
                                setProvClearKey(e.target.checked);
                                if (e.target.checked) setProvKey('');
                              }}
                            />
                            清除已存密钥
                          </label>
                        </div>
                      )}
                      {needsKeyDecisionOnUrlChange && (
                        <div className="vz-ws-warn-note vz-ws-span-all" role="alert" data-origin-change-warn="1">
                          接口地址来源已变更，为防止旧密钥发往新地址，请重新填写新 API Key 或勾选「清除已存密钥」。
                        </div>
                      )}
                      <div className="vz-ws-span-all vz-ws-stack">
                        <div className="vz-ws-card-head">
                          <span className="vz-ws-hint">可用模型 ID 列表（逗号或换行分隔）</span>
                          <button
                            type="button"
                            disabled={fetchingModels || !provUrl.trim() || busy || needsKeyDecisionOnUrlChange}
                            onClick={() => void fetchModelsForForm(editingProviderId || undefined)}
                          >
                            {fetchingModels ? '正在拉取 /models…' : '从接口拉取可用模型'}
                          </button>
                        </div>
                        <textarea
                          rows={2}
                          aria-label="可用模型 ID 列表"
                          disabled={busy}
                          placeholder="例如：deepseek-chat, deepseek-reasoner"
                          value={provModelsText}
                          onChange={e => {
                            cancelFetchModels();
                            setProvModelsText(e.target.value);
                          }}
                        />
                      </div>
                      <div className="vz-actions vz-ws-span-all">
                        <label className="vz-ws-checkpill">
                          <input
                            type="checkbox"
                            checked={provEnabled}
                            disabled={busy}
                            onChange={e => setProvEnabled(e.target.checked)}
                          />
                          启用此供应商
                        </label>
                        <button
                          type="submit"
                          className="vz-btn-primary"
                          disabled={busy || !canSave || hasUncertainProvider || !provId.trim() || !provUrl.trim() || needsKeyDecisionOnUrlChange}
                        >
                          保存供应商
                        </button>
                      </div>
                    </form>
                  )}
                </article>

                {renderRoutePicker(
                  'group_notes',
                  '会话速记与分类模型',
                  '将每批群聊/私聊消息提炼为事项、待办、身份与要紧提醒（支持宿主与自定义供应商）',
                  groupNotes,
                  setGroupNotes,
                  'group_notes',
                  false,
                  { params: groupParams, setParams: setGroupParams, onDirty: () => markDirty('models') },
                )}
                {renderRoutePicker(
                  'coordination',
                  '统一统筹与跨群合并模型',
                  '跨群归并同一活动、识别改期冲突与分配主题域（支持宿主与自定义供应商）',
                  coordination,
                  setCoordination,
                  'coordination',
                  false,
                  { params: coordParams, setParams: setCoordParams, onDirty: () => markDirty('models') },
                )}
                {renderRoutePicker(
                  'soul',
                  '大肥鱼对话（Soul）默认模型',
                  '负责日常问答、查原话与主动汇报（由 DSH 主程序运行，选用宿主模型）',
                  soulModel,
                  setSoulModel,
                  'group_notes',
                  true,
                  { hostOnly: true, onDirty: () => { draftVerRef.current.soulModel += 1; } },
                )}

                <details className="vz-ws-subtle-fold">
                  <summary>
                    高级：失败自动回退备选模型（可选） · {fbGroupNotes.model || fbCoordination.model ? '已配置' : '未启用'}
                  </summary>
                  <div className="vz-ws-fold-body">
                    {renderRoutePicker(
                      'fb_group_notes',
                      '速记备选模型',
                      '主速记模型报错或超时时自动切换',
                      fbGroupNotes,
                      setFbGroupNotes,
                      'group_notes',
                      true,
                      { onDirty: () => markDirty('models') },
                    )}
                    {renderRoutePicker(
                      'fb_coordination',
                      '统筹备选模型',
                      '主统筹模型报错或超时时自动切换',
                      fbCoordination,
                      setFbCoordination,
                      'coordination',
                      true,
                      { onDirty: () => markDirty('models') },
                    )}
                  </div>
                </details>

                <div className="vz-actions">
                  <button
                    type="button"
                    className="vz-btn-primary"
                    disabled={busy || !canSave || hasUncertainPersist}
                    onClick={() => {
                      const err1 = validateSlotParams(groupParams, '速记模型');
                      const err2 = validateSlotParams(coordParams, '统筹模型');
                      if (err1 || err2) {
                        setActionErrorState({ section: 'models', err: safeClientError(err1 || err2) });
                        return;
                      }
                      const inPool = p => selectablePool.some(c => c.provider === p);
                      if (!groupNotes.provider || !inPool(groupNotes.provider) || !groupNotes.model.trim()) {
                        setActionErrorState({ section: 'models', err: safeClientError('请为会话速记模型选择有效供应商并填写模型 ID。') });
                        return;
                      }
                      if (!coordination.provider || !inPool(coordination.provider) || !coordination.model.trim()) {
                        setActionErrorState({ section: 'models', err: safeClientError('请为统一统筹模型选择有效供应商并填写模型 ID。') });
                        return;
                      }
                      if (fbGroupNotes.provider && (!inPool(fbGroupNotes.provider) || !fbGroupNotes.model.trim())) {
                        setActionErrorState({ section: 'models', err: safeClientError('请为速记备选模型选择有效供应商并填写模型 ID，或选择「不启用」。') });
                        return;
                      }
                      if (fbCoordination.provider && (!inPool(fbCoordination.provider) || !fbCoordination.model.trim())) {
                        setActionErrorState({ section: 'models', err: safeClientError('请为统筹备选模型选择有效供应商并填写模型 ID，或选择「不启用」。') });
                        return;
                      }
                      if (soulModel.provider && (!soulModel.model.trim() || !hostProviders.some(p => p.provider === soulModel.provider))) {
                        setActionErrorState({ section: 'models', err: safeClientError('请为大肥鱼对话（Soul）选用宿主供应商并填写模型 ID。') });
                        return;
                      }
                      const trimmedGroup = { provider: groupNotes.provider, model: groupNotes.model.trim() };
                      const trimmedCoord = { provider: coordination.provider, model: coordination.model.trim() };
                      const trimmedFbGroup = fbGroupNotes.provider ? { provider: fbGroupNotes.provider, model: fbGroupNotes.model.trim() } : null;
                      const trimmedFbCoord = fbCoordination.provider ? { provider: fbCoordination.provider, model: fbCoordination.model.trim() } : null;
                      const trimmedSoul = soulModel.provider ? { provider: soulModel.provider, model: soulModel.model.trim() } : null;
                      const soulModelChanged = Boolean(trimmedSoul && !modelMatches(soulModelBase, trimmedSoul));
                      void persistSettings(
                        {
                          models: {
                            group_notes: trimmedGroup,
                            coordination: trimmedCoord,
                            fallback_group_notes: trimmedFbGroup,
                            fallback_coordination: trimmedFbCoord,
                            slot_params: {
                              group_notes: fromSlotParamsDraft(groupParams),
                              coordination: fromSlotParamsDraft(coordParams),
                            },
                          },
                          ...(soulModelChanged && trimmedSoul ? { soul_default_model: trimmedSoul } : {}),
                        },
                        'models',
                        '模型路由与推理参数已保存并立即生效',
                      );
                    }}
                  >
                    保存模型设置（立即热生效）
                  </button>
                  {(modelsDirty || soulModelDirty) && <span className="vz-badge vz-badge-warn">未保存改动</span>}
                </div>
              </div>
            )}

            {section === 'owner' && (
              <form
                className="vz-ws-stack"
                data-settings-owner-form="1"
                onSubmit={e => {
                  e.preventDefault();
                  if (!canSave || hasUncertainPersist) return;
                  const cleanName = ownerName.trim();
                  void persistSettings(
                    {
                      owner_profile: {
                        display_name: cleanName,
                        aliases: parseListText(ownerAliasesText),
                        role_note: ownerRoleNote.trim(),
                        qq_accounts: [...new Set([...ownerQqSet, ...parseListText(ownerQqExtra)])],
                        wechat_accounts: [...new Set([...ownerWxSet, ...parseListText(ownerWxExtra)])],
                      },
                    },
                    'owner',
                    cleanName
                      ? '主人身份已保存，并已同步到人员名册（标记为本人与已确认）'
                      : '主人账号配置已保存（未填写姓名，暂未同步人员名册）',
                  );
                }}
              >
                <article className="vz-ws-card vz-ws-form-grid">
                  <div className="vz-ws-card-head vz-ws-span-all">
                    <div>
                      <strong>基本身份信息</strong>
                      <small className="vz-ws-hint">
                        告诉大肥鱼你的常用名字、别称和账号，准确区分「你发的」与「别人 @ 你 / 指派你的」。
                      </small>
                    </div>
                    {ownerDirty && <span className="vz-badge vz-badge-warn">未保存</span>}
                  </div>
                  <label>
                    <span>常用称呼 / 姓名</span>
                    <input
                      name="owner_display_name"
                      aria-label="常用称呼"
                      disabled={busy || !settingsReady}
                      placeholder="例如：张三"
                      value={ownerName}
                      onChange={e => {
                        setOwnerName(e.target.value);
                        markDirty('owner');
                      }}
                    />
                  </label>
                  <label>
                    <span>身份备注（可选）</span>
                    <input
                      name="owner_role_note"
                      aria-label="身份备注"
                      disabled={busy || !settingsReady}
                      placeholder="例如：研究生 / 项目负责人"
                      value={ownerRoleNote}
                      onChange={e => {
                        setOwnerRoleNote(e.target.value);
                        markDirty('owner');
                      }}
                    />
                  </label>
                  <label className="vz-ws-span-all">
                    <span>群里常用别名 / 昵称（逗号分隔）</span>
                    <input
                      name="owner_aliases"
                      aria-label="常用别名"
                      disabled={busy || !settingsReady}
                      placeholder="例如：小张，老张，张同学"
                      value={ownerAliasesText}
                      onChange={e => {
                        setOwnerAliasesText(e.target.value);
                        markDirty('owner');
                      }}
                    />
                  </label>
                </article>

                <article className="vz-ws-card">
                  <strong>我的 QQ 号</strong>
                  <small className="vz-ws-hint">勾选已自动发现的本机 QQ 号，或在下方手动补充（逗号分隔）</small>
                  {(data?.discovered_accounts?.qq || []).length > 0 && (
                    <div className="vz-ws-pills">
                      {data.discovered_accounts.qq.map(acc => (
                        <label key={acc} className={`vz-ws-checkpill ${ownerQqSet.includes(acc) ? 'active' : ''}`}>
                          <input
                            type="checkbox"
                            disabled={busy || !settingsReady}
                            checked={ownerQqSet.includes(acc)}
                            onChange={() => toggleItem(ownerQqSet, acc, setOwnerQqSet)}
                          />
                          QQ · {acc}
                        </label>
                      ))}
                    </div>
                  )}
                  <input
                    name="owner_qq_extra"
                    aria-label="手动补充 QQ 号"
                    disabled={busy || !settingsReady}
                    placeholder="手动补充 QQ 号（多个用逗号隔开）"
                    value={ownerQqExtra}
                    onChange={e => {
                      setOwnerQqExtra(e.target.value);
                      markDirty('owner');
                    }}
                  />
                </article>

                <article className="vz-ws-card">
                  <strong>我的微信账号标识</strong>
                  <small className="vz-ws-hint">用于区分你自己发出的微信消息与别人发给你的消息</small>
                  {(data?.discovered_accounts?.wechat || []).length > 0 && (
                    <div className="vz-ws-pills">
                      {data.discovered_accounts.wechat.map(acc => (
                        <label key={acc} className={`vz-ws-checkpill ${ownerWxSet.includes(acc) ? 'active' : ''}`}>
                          <input
                            type="checkbox"
                            disabled={busy || !settingsReady}
                            checked={ownerWxSet.includes(acc)}
                            onChange={() => toggleItem(ownerWxSet, acc, setOwnerWxSet)}
                          />
                          微信 · {acc}
                        </label>
                      ))}
                    </div>
                  )}
                  <input
                    name="owner_wx_extra"
                    aria-label="手动补充微信账号"
                    disabled={busy || !settingsReady}
                    placeholder="手动补充微信账号标识（多个用逗号隔开）"
                    value={ownerWxExtra}
                    onChange={e => {
                      setOwnerWxExtra(e.target.value);
                      markDirty('owner');
                    }}
                  />
                </article>

                <div className="vz-actions">
                  <button type="submit" className="vz-btn-primary" disabled={busy || !canSave || hasUncertainPersist}>
                    保存主人身份并同步名册
                  </button>
                </div>
              </form>
            )}

            {section === 'urgent' && (
              <div className="vz-ws-stack">
                <article className="vz-ws-card">
                  <ToggleRow
                    label="开启要紧信息提醒总开关"
                    hint="关闭后将停止所有主动要紧提醒推送。"
                    checked={urgentEnabled}
                    disabled={busy || !settingsReady}
                    name="urgent_enabled"
                    onChange={v => {
                      setUrgentEnabled(v);
                      markDirty('urgent');
                    }}
                  />
                </article>

                <article className="vz-ws-card">
                  <div className="vz-ws-card-head">
                    <strong>第一层（主力）：模型语义判定</strong>
                    <span className="vz-badge vz-badge-ok">推荐 · 零额外调用</span>
                  </div>
                  <ToggleRow
                    label="由速记模型直接语义判断要紧消息并提醒"
                    hint="在速记时一并甄别真正紧急的事项，过滤闲聊、玩笑与转发新闻。"
                    checked={notifyModelUrgent}
                    disabled={busy || !settingsReady}
                    onChange={v => {
                      setNotifyModelUrgent(v);
                      markDirty('urgent');
                    }}
                  />
                  <ToggleRow
                    label="识别出高优先级待办或当天截止任务时提醒"
                    checked={notifyHighTodo}
                    disabled={busy || !settingsReady}
                    onChange={v => {
                      setNotifyHighTodo(v);
                      markDirty('urgent');
                    }}
                  />
                  <ToggleRow
                    label="已有活动临时改期、改地点、取消或跨群冲突时提醒"
                    checked={notifySchedule}
                    disabled={busy || !settingsReady}
                    onChange={v => {
                      setNotifySchedule(v);
                      markDirty('urgent');
                    }}
                  />
                  <div className="vz-ws-stack">
                    <div className="vz-ws-card-head">
                      <span className="vz-ws-hint">
                        给模型的要紧判定标准（自然语言规则，最多 800 字 · {modelPromptHint.trim().length} / 800）
                      </span>
                      <div className="vz-actions">
                        {data?.default_urgent_prompt_hint && (
                          <button
                            type="button"
                            disabled={busy || !settingsReady}
                            onClick={() => {
                              setModelPromptHint(data.default_urgent_prompt_hint);
                              markDirty('urgent');
                            }}
                          >
                            填入内置模板
                          </button>
                        )}
                        {modelPromptHint && (
                          <button
                            type="button"
                            disabled={busy || !settingsReady}
                            onClick={() => {
                              setModelPromptHint('');
                              markDirty('urgent');
                            }}
                          >
                            恢复留空
                          </button>
                        )}
                      </div>
                    </div>
                    <textarea
                      name="urgent_model_prompt_hint"
                      aria-label="模型要紧判定标准"
                      rows={3}
                      maxLength={800}
                      disabled={busy || !settingsReady}
                      placeholder={data?.default_urgent_prompt_hint || '例如：导师找我、实验课改期、当天截止作业必须提醒…'}
                      value={modelPromptHint}
                      onChange={e => {
                        setModelPromptHint(e.target.value);
                        markDirty('urgent');
                      }}
                    />
                  </div>
                </article>

                <article className="vz-ws-card">
                  <div className="vz-ws-card-head">
                    <strong>第二层（瞬时兜底）：0-Token 本地快通道</strong>
                    <span className="vz-badge">5 秒级响应</span>
                  </div>
                  <ToggleRow
                    label="群里 @我 / @全体成员（带行动要求）立即提醒"
                    checked={notifyAtMe}
                    disabled={busy || !settingsReady}
                    onChange={v => {
                      setNotifyAtMe(v);
                      markDirty('urgent');
                    }}
                  />
                  <ToggleRow
                    label="点名提到我的名字或别名并交代事项时提醒"
                    checked={notifyOwnerName}
                    disabled={busy || !settingsReady}
                    onChange={v => {
                      setNotifyOwnerName(v);
                      markDirty('urgent');
                    }}
                  />
                  <ToggleRow
                    label="附加启用本地关键词匹配（默认关闭）"
                    checked={notifyKeywords}
                    disabled={busy || !settingsReady}
                    onChange={v => {
                      setNotifyKeywords(v);
                      markDirty('urgent');
                    }}
                  />
                  {notifyKeywords && (
                    <div className="vz-ws-stack">
                      <div className="vz-ws-card-head">
                        <span className="vz-ws-hint">附加要紧关键词（逗号或换行分隔）</span>
                        <button
                          type="button"
                          disabled={busy || !settingsReady}
                          onClick={() => {
                            setKeywordsText(DEFAULT_KEYWORDS);
                            markDirty('urgent');
                          }}
                        >
                          恢复默认词表
                        </button>
                      </div>
                      <textarea
                        rows={2}
                        aria-label="附加要紧关键词"
                        disabled={busy || !settingsReady}
                        value={keywordsText}
                        onChange={e => {
                          setKeywordsText(e.target.value);
                          markDirty('urgent');
                        }}
                      />
                    </div>
                  )}
                </article>

                <article className="vz-ws-card vz-ws-form-grid">
                  <div className="vz-ws-card-head vz-ws-span-all">
                    <strong>免打扰时段（北京时间）</strong>
                    {(quietStart || quietEnd) && (
                      <button
                        type="button"
                        disabled={busy || !settingsReady}
                        onClick={() => {
                          setQuietStart('');
                          setQuietEnd('');
                          markDirty('urgent');
                        }}
                      >
                        清空免打扰
                      </button>
                    )}
                  </div>
                  <label>
                    <span>开始时间</span>
                    <input
                      type="time"
                      aria-label="免打扰开始时间"
                      disabled={busy || !settingsReady}
                      value={quietStart}
                      onChange={e => {
                        setQuietStart(e.target.value);
                        markDirty('urgent');
                      }}
                    />
                  </label>
                  <label>
                    <span>结束时间</span>
                    <input
                      type="time"
                      aria-label="免打扰结束时间"
                      disabled={busy || !settingsReady}
                      value={quietEnd}
                      onChange={e => {
                        setQuietEnd(e.target.value);
                        markDirty('urgent');
                      }}
                    />
                  </label>
                </article>

                <article className="vz-ws-card">
                  <strong>提醒投递通道</strong>
                  <ToggleRow
                    label="Windows 桌面弹窗通知"
                    checked={chDesktop}
                    disabled={busy || !settingsReady}
                    onChange={v => {
                      setChDesktop(v);
                      markDirty('urgent');
                    }}
                  />
                  <ToggleRow
                    label="写入大肥鱼主会话"
                    checked={chSoul}
                    disabled={busy || !settingsReady}
                    onChange={v => {
                      setChSoul(v);
                      markDirty('urgent');
                    }}
                  />
                  <ToggleRow
                    label="推送到已绑定的微信 ClawBot"
                    checked={chClawbot}
                    disabled={busy || !settingsReady}
                    onChange={v => {
                      setChClawbot(v);
                      markDirty('urgent');
                    }}
                  />
                </article>

                <div className="vz-actions">
                  <button
                    type="button"
                    className="vz-btn-primary"
                    disabled={busy || !canSave || hasUncertainPersist}
                    onClick={() => {
                      if (modelPromptHint.trim().length > 800) {
                        setActionErrorState({ section: 'urgent', err: safeClientError('要紧判定标准最多 800 字，请精简后再保存。') });
                        return;
                      }
                      if (Boolean(quietStart) !== Boolean(quietEnd)) {
                        setActionErrorState({ section: 'urgent', err: safeClientError('免打扰开始与结束时间请成对填写，或同时留空。') });
                        return;
                      }
                      if ((quietStart && !HHMM_RE.test(quietStart)) || (quietEnd && !HHMM_RE.test(quietEnd))) {
                        setActionErrorState({ section: 'urgent', err: safeClientError('请填写有效的 HH:mm 免打扰时间。') });
                        return;
                      }
                      void persistSettings(
                        {
                          urgent_rules: {
                            enabled: urgentEnabled,
                            notify_model_urgent: notifyModelUrgent,
                            model_prompt_hint: modelPromptHint.trim(),
                            notify_at_me: notifyAtMe,
                            notify_owner_name: notifyOwnerName,
                            notify_high_priority_todo: notifyHighTodo,
                            notify_schedule_change: notifySchedule,
                            notify_keywords: notifyKeywords,
                            keywords: parseListText(keywordsText),
                            quiet_hours_start: quietStart || null,
                            quiet_hours_end: quietEnd || null,
                            channels: { desktop: chDesktop, soul: chSoul, clawbot: chClawbot },
                          },
                        },
                        'urgent',
                        '要紧提醒规则已保存并立即生效',
                      );
                    }}
                  >
                    保存提醒规则
                  </button>
                  {urgentDirty && <span className="vz-badge vz-badge-warn">未保存改动</span>}
                </div>

                <article className="vz-ws-card" data-urgent-selftest-card="1">
                  <div className="vz-ws-card-head">
                    <div>
                      <strong>要紧提醒通道自检</strong>
                      <small className="vz-ws-hint">点击后立即发送测试提醒，实测大黑板、桌面弹窗与主会话是否畅通。</small>
                    </div>
                    <button
                      type="button"
                      className="vz-btn-primary"
                      disabled={urgentTesting || busy || !canSave || hasUncertainUrgentTest}
                      onClick={() => void runUrgentSelfTest()}
                    >
                      {urgentTesting ? '正在测试…' : hasUncertainUrgentTest ? '待核对送达' : '发送测试要紧提醒'}
                    </button>
                  </div>
                  <label className="vz-ws-checkpill">
                    <input
                      type="checkbox"
                      checked={includeClawbotTest}
                      disabled={urgentTesting || busy}
                      onChange={e => setIncludeClawbotTest(e.target.checked)}
                    />
                    测试时同步向已绑定微信 ClawBot 外发测试提醒（默认不外发微信）
                  </label>
                  {urgentReport && (
                    <div className="vz-ws-kv-grid" data-urgent-test-result="1">
                      {[
                        ['活动大黑板', urgentReport.board],
                        ['Windows 桌面弹窗', urgentReport.desktop],
                        ['大肥鱼主会话', urgentReport.soul],
                        ['微信 ClawBot', urgentReport.clawbot],
                      ]
                        .filter(([, r]) => r)
                        .map(([lbl, r]) => {
                          const cls = r.error
                            ? 'vz-badge-err'
                            : r.skipped
                              ? 'vz-badge-warn'
                              : r.ok
                                ? 'vz-badge-ok'
                                : 'vz-badge-err';
                          const detail = r.error
                            ? devMode
                              ? String(r.error)
                              : humanizeError(r.error)
                            : r.reason || r.note || (r.elapsed_ms != null ? `已送达 · ${r.elapsed_ms} ms` : r.ok ? '正常' : '失败');
                          return (
                            <div key={lbl} className="vz-ws-kv">
                              <span>{lbl}</span>
                              <span className={`vz-badge ${cls}`}>{detail}</span>
                            </div>
                          );
                        })}
                    </div>
                  )}
                </article>
              </div>
            )}

            {section === 'capture' && (
              <div className="vz-ws-stack">
                <article className="vz-ws-card">
                  <div className="vz-ws-card-head">
                    <div>
                      <strong>默认 Token 预算与上下文上限</strong>
                      <small className="vz-ws-hint">推荐普通 60,000 / 重要 150,000，开启前缀缓存后开销极低。</small>
                    </div>
                    {captureDirty && <span className="vz-badge vz-badge-warn">未保存</span>}
                  </div>
                  <div className="vz-ws-pills">
                    <span className="vz-ws-hint">快速档位：</span>
                    <button
                      type="button"
                      disabled={busy || !settingsReady}
                      onClick={() => {
                        setNormalLimit('30000');
                        setImportantLimit('80000');
                        markDirty('capture');
                      }}
                    >
                      经济（3万 / 8万）
                    </button>
                    <button
                      type="button"
                      disabled={busy || !settingsReady}
                      onClick={() => {
                        setNormalLimit('60000');
                        setImportantLimit('150000');
                        markDirty('capture');
                      }}
                    >
                      推荐宽松（6万 / 15万）
                    </button>
                    <button
                      type="button"
                      disabled={busy || !settingsReady}
                      onClick={() => {
                        setNormalLimit('150000');
                        setImportantLimit('300000');
                        markDirty('capture');
                      }}
                    >
                      重度活跃（15万 / 30万）
                    </button>
                  </div>
                  <div className="vz-ws-form-grid">
                    <label>
                      <span>普通监控默认日预算（Token）</span>
                      <input
                        name="normal_token_limit"
                        type="number"
                        min={1000}
                        step={1}
                        disabled={busy || !settingsReady}
                        value={normalLimit}
                        onChange={e => {
                          setNormalLimit(e.target.value);
                          markDirty('capture');
                        }}
                      />
                    </label>
                    <label>
                      <span>重要会话默认日预算（Token）</span>
                      <input
                        name="important_token_limit"
                        type="number"
                        min={1000}
                        step={1}
                        disabled={busy || !settingsReady}
                        value={importantLimit}
                        onChange={e => {
                          setImportantLimit(e.target.value);
                          markDirty('capture');
                        }}
                      />
                    </label>
                    <label>
                      <span>跨批次上下文条数（0–12）</span>
                      <input
                        name="recent_context_count"
                        type="number"
                        min={0}
                        max={12}
                        step={1}
                        disabled={busy || !settingsReady}
                        value={recentContextCount}
                        onChange={e => {
                          setRecentContextCount(e.target.value);
                          markDirty('capture');
                        }}
                      />
                    </label>
                    <label>
                      <span>每日定时默认汇总时间</span>
                      <input
                        name="default_group_daily_hhmm"
                        type="time"
                        disabled={busy || !settingsReady}
                        value={dailyHhmm}
                        onChange={e => {
                          setDailyHhmm(e.target.value);
                          markDirty('capture');
                        }}
                      />
                    </label>
                    <label>
                      <span>统筹线程最大延续轮数（1–200）</span>
                      <input
                        name="coord_max_turns"
                        type="number"
                        min={1}
                        max={200}
                        step={1}
                        disabled={busy || !settingsReady}
                        value={coordTurns}
                        onChange={e => {
                          setCoordTurns(e.target.value);
                          markDirty('capture');
                        }}
                      />
                    </label>
                    <label>
                      <span>统筹线程最大前缀 Token</span>
                      <input
                        name="coord_max_prompt_tokens"
                        type="number"
                        min={2000}
                        step={1}
                        disabled={busy || !settingsReady}
                        value={coordPromptTokens}
                        onChange={e => {
                          setCoordPromptTokens(e.target.value);
                          markDirty('capture');
                        }}
                      />
                    </label>
                  </div>
                  <div className="vz-actions">
                    <span className="vz-ws-hint">一键同步到已有监控会话：</span>
                    <button
                      type="button"
                      disabled={busy || !canSave || hasUncertainBudget}
                      onClick={() => {
                        const nLim = Number(normalLimit);
                        if (normalLimit.trim() === '' || !Number.isInteger(nLim) || nLim < 1000) {
                          setActionErrorState({ section: 'capture', err: safeClientError('请先填写不少于 1000 的普通默认日预算整数。') });
                          return;
                        }
                        void applyBudgetToPolicies('monitored_limited', nLim, '已提升有限额监控会话预算');
                      }}
                    >
                      普通预算（{fmtInt(normalLimit.trim() !== '' && Number.isInteger(Number(normalLimit)) && Number(normalLimit) >= 1000 ? Number(normalLimit) : 60000)}）→ 有限额会话
                    </button>
                    <button
                      type="button"
                      disabled={busy || !canSave || hasUncertainBudget}
                      onClick={() => {
                        const iLim = Number(importantLimit);
                        if (importantLimit.trim() === '' || !Number.isInteger(iLim) || iLim < 1000) {
                          setActionErrorState({ section: 'capture', err: safeClientError('请先填写不少于 1000 的重要默认日预算整数。') });
                          return;
                        }
                        void applyBudgetToPolicies('monitored_all', iLim, '已统一全部监控会话预算');
                      }}
                    >
                      重要预算 → 全部监控会话
                    </button>
                    <button
                      type="button"
                      disabled={busy || !canSave || hasUncertainBudget}
                      onClick={() => void applyBudgetToPolicies('monitored_all', null, '已解除全部监控会话每日上限')}
                    >
                      全部不设日上限
                    </button>
                  </div>
                </article>

                <article className="vz-ws-card">
                  <strong>微信采集器设置</strong>
                  {data?.wechat_adapter?.available ? (
                    <div className="vz-ws-stack">
                      <div className="vz-ws-form-grid">
                        <label>
                          <span>OCR 识别引擎</span>
                          <select
                            disabled={busy || !settingsReady}
                            value={ocrEngine}
                            onChange={e => {
                              setOcrEngine(e.target.value);
                              markDirty('capture');
                            }}
                          >
                            <option value="auto">自动（优先 wxocr，异常回退 RapidOCR）</option>
                            <option value="wxocr">仅使用微信内置 wxocr</option>
                            <option value="rapidocr">仅使用 RapidOCR</option>
                          </select>
                        </label>
                        <label>
                          <span>会话发现模式</span>
                          <select
                            disabled={busy || !settingsReady}
                            value={captureMode}
                            onChange={e => {
                              setCaptureMode(e.target.value);
                              markDirty('capture');
                            }}
                          >
                            <option value="blacklist">黑名单模式（自动发现，跳过垃圾桶）</option>
                            <option value="selected">精选模式（仅采集指定会话）</option>
                          </select>
                        </label>
                        <label>
                          <span>主屏空闲自动归回离屏（秒，0–3600）</span>
                          <input
                            type="number"
                            min={0}
                            max={3600}
                            step={1}
                            disabled={busy || !settingsReady}
                            value={idleSeconds}
                            onChange={e => {
                              setIdleSeconds(e.target.value);
                              markDirty('capture');
                            }}
                          />
                        </label>
                      </div>
                      <ToggleRow
                        label="点击任务栏微信图标时自动切换主屏 / 离屏"
                        checked={taskbarToggle}
                        disabled={busy || !settingsReady}
                        onChange={v => {
                          setTaskbarToggle(v);
                          markDirty('capture');
                        }}
                      />
                    </div>
                  ) : (
                    <small className="vz-ws-hint">未检测到本机微信采集器配置文件</small>
                  )}
                </article>

                <article className="vz-ws-card">
                  <strong>备用机通知监听设置</strong>
                  {data?.phone_adapter?.available ? (
                    <div className="vz-ws-stack">
                      <ToggleRow
                        label="开启备用机微信通知监听"
                        hint="通过 ADB 读取备用机微信系统通知作为第二路观察（保存后重启手机适配器生效）。"
                        checked={phoneNotifEnabled}
                        disabled={busy || !settingsReady}
                        onChange={v => {
                          setPhoneNotifEnabled(v);
                          markDirty('capture');
                        }}
                      />
                      <div className="vz-ws-form-grid">
                        <label>
                          <span>常态轮询间隔（ms，50–5000）</span>
                          <input
                            name="phone_poll_ms"
                            type="number"
                            min={50}
                            max={5000}
                            step={1}
                            disabled={busy || !settingsReady}
                            value={phonePollMs}
                            onChange={e => {
                              setPhonePollMs(e.target.value);
                              markDirty('capture');
                            }}
                          />
                        </label>
                        <label>
                          <span>新消息提频间隔（ms，50 ≤ 提频 ≤ 常态）</span>
                          <input
                            name="phone_burst_ms"
                            type="number"
                            min={50}
                            max={5000}
                            step={1}
                            disabled={busy || !settingsReady}
                            value={phoneBurstMs}
                            onChange={e => {
                              setPhoneBurstMs(e.target.value);
                              markDirty('capture');
                            }}
                          />
                        </label>
                        <label>
                          <span>提频持续时长（ms，1000–30000）</span>
                          <input
                            name="phone_burst_dur_ms"
                            type="number"
                            min={1000}
                            max={30000}
                            step={1}
                            disabled={busy || !settingsReady}
                            value={phoneBurstDurMs}
                            onChange={e => {
                              setPhoneBurstDurMs(e.target.value);
                              markDirty('capture');
                            }}
                          />
                        </label>
                      </div>
                    </div>
                  ) : (
                    <small className="vz-ws-hint">未检测到本机备用机适配器配置文件</small>
                  )}
                </article>

                <div className="vz-actions">
                  <button
                    type="button"
                    className="vz-btn-primary"
                    disabled={busy || !canSave || hasUncertainPersist}
                    onClick={() => {
                      const nLim = Number(normalLimit);
                      const iLim = Number(importantLimit);
                      const cTurns = Number(coordTurns);
                      const cTokens = Number(coordPromptTokens);
                      const rCtx = Number(recentContextCount);
                      if (
                        normalLimit.trim() === '' ||
                        importantLimit.trim() === '' ||
                        !Number.isInteger(nLim) ||
                        nLim < 1000 ||
                        !Number.isInteger(iLim) ||
                        iLim < 1000
                      ) {
                        setActionErrorState({ section: 'capture', err: safeClientError('默认日预算需为不少于 1000 的整数。') });
                        return;
                      }
                      if (recentContextCount.trim() === '' || !Number.isInteger(rCtx) || rCtx < 0 || rCtx > 12) {
                        setActionErrorState({ section: 'capture', err: safeClientError('跨批次上下文条数需为 0 至 12 的整数。') });
                        return;
                      }
                      if (!HHMM_RE.test(dailyHhmm)) {
                        setActionErrorState({ section: 'capture', err: safeClientError('默认汇总时间需为有效的 HH:mm 北京时间。') });
                        return;
                      }
                      if (
                        coordTurns.trim() === '' ||
                        coordPromptTokens.trim() === '' ||
                        !Number.isInteger(cTurns) ||
                        cTurns < 1 ||
                        cTurns > 200 ||
                        !Number.isInteger(cTokens) ||
                        cTokens < 2000
                      ) {
                        setActionErrorState({ section: 'capture', err: safeClientError('统筹延续轮数需为 1–200，前缀 Token 不少于 2000。') });
                        return;
                      }
                      const idleSec = Number(idleSeconds);
                      if (data?.wechat_adapter?.available && (idleSeconds.trim() === '' || !Number.isInteger(idleSec) || idleSec < 0 || idleSec > 3600)) {
                        setActionErrorState({ section: 'capture', err: safeClientError('主屏空闲归回秒数需为 0 至 3600 的整数。') });
                        return;
                      }
                      const pPoll = Number(phonePollMs);
                      const pBurst = Number(phoneBurstMs);
                      const pBurstDur = Number(phoneBurstDurMs);
                      if (data?.phone_adapter?.available) {
                        if (phonePollMs.trim() === '' || !Number.isInteger(pPoll) || pPoll < 50 || pPoll > 5000) {
                          setActionErrorState({ section: 'capture', err: safeClientError('备用机常态轮询间隔需为 50 至 5000 ms 的整数。') });
                          return;
                        }
                        if (phoneBurstMs.trim() === '' || !Number.isInteger(pBurst) || pBurst < 50 || pBurst > pPoll) {
                          setActionErrorState({
                            section: 'capture',
                            err: safeClientError('备用机新消息提频间隔需为 50 ms 以上，且不能大于常态轮询间隔。'),
                          });
                          return;
                        }
                        if (phoneBurstDurMs.trim() === '' || !Number.isInteger(pBurstDur) || pBurstDur < 1000 || pBurstDur > 30000) {
                          setActionErrorState({ section: 'capture', err: safeClientError('备用机提频持续时长需为 1000 至 30000 ms 的整数。') });
                          return;
                        }
                      }
                      void persistSettings(
                        {
                          defaults: {
                            normal_token_limit: nLim,
                            important_token_limit: iLim,
                            coord_max_turns: cTurns,
                            coord_max_prompt_tokens: cTokens,
                            recent_context_count: rCtx,
                            default_group_daily_hhmm: dailyHhmm,
                          },
                          ...(data?.wechat_adapter?.available
                            ? {
                                wechat_adapter: {
                                  ocr_engine: ocrEngine,
                                  capture_mode: captureMode,
                                  foreground_idle_seconds: idleSec,
                                  taskbar_toggle_enabled: taskbarToggle,
                                },
                              }
                            : {}),
                          ...(data?.phone_adapter?.available
                            ? {
                                phone_adapter: {
                                  notification_enabled: phoneNotifEnabled,
                                  poll_ms: pPoll,
                                  burst_poll_ms: pBurst,
                                  burst_duration_ms: pBurstDur,
                                },
                              }
                            : {}),
                        },
                        'capture',
                        '采集与预算设置已保存',
                      );
                    }}
                  >
                    保存采集与预算设置
                  </button>
                </div>
              </div>
            )}

            {section === 'soul' && soulCfg && (
              <div className="vz-ws-stack" data-settings-soul="1">
                {renderRoutePicker(
                  'soul_section',
                  'Soul 对话默认模型（读取 DSH 宿主配置）',
                  '与「模型与路由」共用，未改动时不重复提交。',
                  soulModel,
                  setSoulModel,
                  'group_notes',
                  true,
                  { hostOnly: true, onDirty: () => { draftVerRef.current.soulModel += 1; } },
                )}
                {invalidSoulModel && (
                  <div className="vz-ws-warn-note" role="alert">
                    请选用 DSH 宿主供应商并填写模型 ID。
                  </div>
                )}

                <article className="vz-ws-card" data-soul-permissions="1">
                  <div>
                    <strong>Soul 动手权限</strong>
                    <small className="vz-ws-hint">台账、聊天记录检索、系统体检和备用机通知等只读查询始终开启。</small>
                  </div>
                  {PERMISSION_ROWS.map(([key, label, hint]) => (
                    <ToggleRow
                      key={key}
                      name={key}
                      label={label}
                      hint={hint}
                      checked={Boolean(soulCfg.tool_permissions?.[key])}
                      disabled={busy || !settingsReady}
                      onChange={v => {
                        setSoul({ ...soulCfg, tool_permissions: { ...soulCfg.tool_permissions, [key]: v } });
                        markDirty('soul');
                      }}
                    />
                  ))}
                </article>

                <article className="vz-ws-card" data-soul-experience="1">
                  <strong>对话体验、壁纸联动与快捷提问</strong>
                  {EXPERIENCE_ROWS.map(([key, label, hint]) => (
                    <ToggleRow
                      key={key}
                      name={key}
                      label={label}
                      hint={hint}
                      checked={Boolean(soulCfg[key])}
                      disabled={busy || !settingsReady}
                      onChange={v => {
                        setSoul({ ...soulCfg, [key]: v });
                        markDirty('soul');
                      }}
                    />
                  ))}
                  <div className="vz-ws-form-grid">
                    <label>
                      <span>忙时等待多少秒后提示（2–30 秒）</span>
                      <input
                        name="busy_ack_seconds"
                        type="number"
                        min={2}
                        max={30}
                        step={1}
                        aria-invalid={invalidSeconds || undefined}
                        disabled={busy || !settingsReady}
                        value={seconds}
                        onChange={e => {
                          setSeconds(e.target.value);
                          markDirty('soul');
                        }}
                      />
                    </label>
                    <label>
                      <span>语音朗读语速（浏览器原生）</span>
                      <select
                        name="tts_rate"
                        disabled={busy || !settingsReady}
                        value={String(soulCfg.tts_rate ?? 1.0)}
                        onChange={e => {
                          setSoul({ ...soulCfg, tts_rate: Number(e.target.value) });
                          markDirty('soul');
                        }}
                      >
                        <option value="0.8">0.8x（较慢）</option>
                        <option value="1">1.0x（标准）</option>
                        <option value="1.2">1.2x（略快）</option>
                        <option value="1.4">1.4x（较快）</option>
                        <option value="1.6">1.6x（高速）</option>
                      </select>
                    </label>
                  </div>
                  {invalidSeconds && (
                    <div className="vz-ws-warn-note" role="alert">
                      请输入 2 到 30 之间的整数秒数。
                    </div>
                  )}
                  <div className="vz-ws-stack">
                    <div className="vz-ws-card-head">
                      <span className="vz-ws-hint">
                        对话快捷提示（每行 1–80 字，最多 12 条 · {promptError || `${soulPromptsList.length} / 12 条`}）
                      </span>
                      <button
                        type="button"
                        disabled={busy || !settingsReady}
                        onClick={() => {
                          setPromptText(DEFAULT_SOUL_PROMPTS.join('\n'));
                          markDirty('soul');
                        }}
                      >
                        恢复默认提示
                      </button>
                    </div>
                    <textarea
                      name="quick_prompts"
                      aria-label="Soul 对话快捷提问"
                      rows={4}
                      aria-invalid={Boolean(promptError) || undefined}
                      disabled={busy || !settingsReady}
                      value={promptText}
                      onChange={e => {
                        setPromptText(e.target.value);
                        markDirty('soul');
                      }}
                    />
                  </div>
                </article>

                <article className="vz-ws-card" data-proactive-settings="1">
                  <div className="vz-ws-card-head">
                    <div>
                      <strong>主动脉搏（定时小报与克制跟进）</strong>
                      <small className="vz-ws-hint">
                        默认关闭，仅生成本地定时小报与跟进卡；遵循免打扰、每日上限与冷却，熟人润色不改写事实。
                      </small>
                    </div>
                    <span className={`vz-badge ${soulPro.enabled ? 'vz-badge-ok' : ''}`}>
                      {soulPro.enabled ? (soulPro.clawbot_enabled ? '已开启 · 本地+微信' : '已开启 · 本地卡片') : '默认关闭'}
                    </span>
                  </div>
                  <ToggleRow
                    name="proactive_enabled"
                    label="开启主动脉搏"
                    checked={soulPro.enabled}
                    disabled={busy || !settingsReady}
                    onChange={v => {
                      setSoul({ ...soulCfg, proactive: { ...soulPro, enabled: v } });
                      markDirty('soul');
                    }}
                  />
                  <ToggleRow
                    name="proactive_morning_enabled"
                    label="晨间小报"
                    checked={soulPro.morning_enabled}
                    disabled={busy || !settingsReady}
                    onChange={v => {
                      setSoul({ ...soulCfg, proactive: { ...soulPro, morning_enabled: v } });
                      markDirty('soul');
                    }}
                  />
                  <ToggleRow
                    name="proactive_evening_enabled"
                    label="晚间复盘"
                    checked={soulPro.evening_enabled}
                    disabled={busy || !settingsReady}
                    onChange={v => {
                      setSoul({ ...soulCfg, proactive: { ...soulPro, evening_enabled: v } });
                      markDirty('soul');
                    }}
                  />
                  <ToggleRow
                    name="proactive_followup_enabled"
                    label="高优 4 小时前 / 逾期 2 小时后轻轻提醒"
                    checked={soulPro.followup_enabled}
                    disabled={busy || !settingsReady}
                    onChange={v => {
                      setSoul({ ...soulCfg, proactive: { ...soulPro, followup_enabled: v } });
                      markDirty('soul');
                    }}
                  />
                  <ToggleRow
                    name="proactive_backlog_enabled"
                    label="晨晚报并入监控群积压摘要"
                    checked={soulPro.backlog_enabled}
                    disabled={busy || !settingsReady}
                    onChange={v => {
                      setSoul({ ...soulCfg, proactive: { ...soulPro, backlog_enabled: v } });
                      markDirty('soul');
                    }}
                  />
                  <ToggleRow
                    name="proactive_polish_enabled"
                    label="熟人口吻开场润色（不改写事实）"
                    checked={soulPro.polish_enabled}
                    disabled={busy || !settingsReady}
                    onChange={v => {
                      setSoul({ ...soulCfg, proactive: { ...soulPro, polish_enabled: v } });
                      markDirty('soul');
                    }}
                  />
                  <ToggleRow
                    name="proactive_clawbot_enabled"
                    label="同步推送到已绑定微信（ClawBot，默认关闭）"
                    checked={soulPro.clawbot_enabled}
                    disabled={busy || !settingsReady}
                    onChange={v => {
                      setSoul({ ...soulCfg, proactive: { ...soulPro, clawbot_enabled: v } });
                      markDirty('soul');
                    }}
                  />
                  <div className="vz-ws-form-grid">
                    <label>
                      <span>晨报时间（北京时间）</span>
                      <input
                        type="time"
                        name="proactive_morning_time"
                        disabled={busy || !settingsReady}
                        value={soulPro.morning_time}
                        onChange={e => {
                          setSoul({ ...soulCfg, proactive: { ...soulPro, morning_time: e.target.value } });
                          markDirty('soul');
                        }}
                      />
                    </label>
                    <label>
                      <span>晚间复盘时间（北京时间）</span>
                      <input
                        type="time"
                        name="proactive_evening_time"
                        disabled={busy || !settingsReady}
                        value={soulPro.evening_time}
                        onChange={e => {
                          setSoul({ ...soulCfg, proactive: { ...soulPro, evening_time: e.target.value } });
                          markDirty('soul');
                        }}
                      />
                    </label>
                  </div>
                  {invalidProTime && (
                    <div className="vz-ws-warn-note" role="alert">
                      请填写有效的 HH:mm 北京时间。
                    </div>
                  )}
                  <div className="vz-actions">
                    <button
                      type="button"
                      disabled={Boolean(previewLoading) || !settingsReady}
                      onClick={() => void runProactivePreview('morning', soulPro.backlog_enabled)}
                    >
                      {previewLoading === 'morning' ? '生成预览中…' : '预览晨报（只读）'}
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(previewLoading) || !settingsReady}
                      onClick={() => void runProactivePreview('evening', soulPro.backlog_enabled)}
                    >
                      {previewLoading === 'evening' ? '生成预览中…' : '预览晚间复盘（只读）'}
                    </button>
                  </div>
                  {previewErr && (
                    <div className="vz-ws-warn-note" role="alert" data-proactive-preview-error="1">
                      {devMode ? `预览失败：${String(previewErr?.message || previewErr)}` : humanizeError(previewErr)}
                    </div>
                  )}
                  {proactivePreview && (
                    <div className="vz-ws-edit-box" data-proactive-preview={proactivePreview.kind}>
                      <div className="vz-ws-card-head">
                        <div className="vz-ws-title-row">
                          <span className="vz-badge vz-badge-brand">零副作用只读预览</span>
                          <strong>{proactivePreview.title}</strong>
                        </div>
                        <button type="button" onClick={() => setProactivePreview(null)}>
                          关闭预览
                        </button>
                      </div>
                      <p className="vz-matter-summary">{proactivePreview.body}</p>
                      <small className="vz-ws-hint">
                        预览时间 {proactivePreview.generated_at_bj} 北京时间 · 不落库、不发微信、不弹窗、不耗模型
                      </small>
                    </div>
                  )}
                </article>

                {onOpenPersona && (
                  <div className="vz-ws-banner">
                    <span>大肥鱼人格锚点、每日手账与活体记忆插槽已独立归入「人格与日记」。</span>
                    <button type="button" onClick={() => onOpenPersona('memory')}>
                      前往活体记忆与人格 →
                    </button>
                  </div>
                )}

                <div className="vz-actions" data-soul-save-bar="1">
                  <button
                    type="button"
                    className="vz-btn-primary"
                    disabled={
                      busy ||
                      !canSave ||
                      hasUncertainPersist ||
                      soulPending.count === 0 ||
                      Boolean(promptError) ||
                      invalidSeconds ||
                      invalidSoulModel ||
                      invalidProTime
                    }
                    onClick={() =>
                      void persistSettings(
                        soulPending.payload,
                        'soul',
                        `已局部保存 ${soulPending.count} 项 Soul 设置并立即生效`,
                      )
                    }
                  >
                    {soulPending.count > 0 ? `保存 Soul 改动（${soulPending.count} 项）` : 'Soul 设置无未保存改动'}
                  </button>
                </div>
              </div>
            )}
          </>
        )}

        {section === 'space' && (
          <div className="vz-ws-stack" data-settings-space="1">
            <article className="vz-ws-card">
              <strong>总览空间布局与启动动画</strong>
              <ToggleRow
                name="space_left_rail"
                label="总览显示左翼本机状态（CPU / 内存 / GPU）"
                checked={spacePrefs?.showLeftRail !== false}
                onChange={v => updateSpacePrefs({ showLeftRail: v })}
              />
              <ToggleRow
                name="space_right_rail"
                label="总览显示右翼今日速览（待办 / 日程 / 待拍板）"
                checked={spacePrefs?.showRightRail !== false}
                onChange={v => updateSpacePrefs({ showRightRail: v })}
              />
              <ToggleRow
                name="boot_sound"
                label="大肥鱼启动动画开启声音"
                hint="默认有声；若浏览器自动播放策略受限会自动静音降级而不改写你的偏好。"
                checked={!muted}
                onChange={v => boot?.setMuted?.(!v)}
              />
              <div className="vz-ws-card-head">
                <div>
                  <strong>启动动画播放频率</strong>
                  <small className="vz-ws-hint">控制每次从 DSH 进入大肥鱼 Soul 空间是否播放蓝金丝带开场动画。</small>
                </div>
                <select
                  aria-label="启动动画播放频率"
                  value={bootMode}
                  onChange={e => {
                    const next = e.target.value;
                    setBootMode(next);
                    boot?.setMode?.(next);
                  }}
                >
                  <option value="always">每次进入播放</option>
                  <option value="once">本次打开仅播一次</option>
                  <option value="off">关闭动画</option>
                </select>
              </div>
              <div className="vz-actions">
                <button type="button" onClick={() => boot?.play?.(true)}>
                  立即重播启动动画
                </button>
              </div>
            </article>

            <article className="vz-ws-card" data-space-prompts-card="1">
              <div className="vz-ws-card-head">
                <div>
                  <strong>总览快捷提问词条（最多 5 条）</strong>
                  <small className="vz-ws-hint">展示在总览底部悬浮输入框上方，点击一键填入主对话。</small>
                </div>
                <span className="vz-badge">{spacePrompts.length} / 5</span>
              </div>
              <div className="vz-ws-stack">
                {spacePrompts.map((p, idx) => (
                  <div key={idx} className="vz-ws-inline-form">
                    <input
                      aria-label={`总览快捷提问 ${idx + 1}`}
                      maxLength={32}
                      value={p}
                      onChange={e => {
                        const next = spacePrompts.slice();
                        next[idx] = e.target.value;
                        setSpacePrompts(next);
                        setSpacePromptsDirty(true);
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setSpacePrompts(spacePrompts.filter((_, i) => i !== idx));
                        setSpacePromptsDirty(true);
                      }}
                    >
                      删除
                    </button>
                  </div>
                ))}
              </div>
              <div className="vz-actions">
                <button
                  type="button"
                  disabled={spacePrompts.length >= 5}
                  onClick={() => {
                    setSpacePrompts([...spacePrompts, '']);
                    setSpacePromptsDirty(true);
                  }}
                >
                  添加提问
                </button>
                <button
                  type="button"
                  className="vz-btn-primary"
                  disabled={!spacePromptsDirty}
                  onClick={() => {
                    const cleaned = spacePrompts.map(s => s.trim()).filter(Boolean).slice(0, 5);
                    updateSpacePrefs({ quickPrompts: cleaned });
                    setSpacePrompts(cleaned);
                    setSpacePromptsDirty(false);
                    setFeedbackState({ section: 'space', text: '总览快捷提问已更新' });
                  }}
                >
                  保存词条
                </button>
              </div>
            </article>

            <article className="vz-ws-card">
              <div className="vz-ws-card-head">
                <div>
                  <strong>语音通话（路线 A 预留）</strong>
                  <small className="vz-ws-hint">
                    已预留空间光球四态联动与语音通话入口，待语音引擎与收音方案商定后开放配置。
                  </small>
                </div>
                <span className="vz-badge">待商定配置</span>
              </div>
            </article>

            {ALLOW_DEV_MODE && (
              <article className="vz-ws-card" data-space-dev-card="1">
                <ToggleRow
                  name="space_dev_mode"
                  label="开发者与诊断模式"
                  hint="开启后展示底层标识、微信窗口诊断、对话底层注入切换与右上角 DEV 诊断抽屉；关闭即进入纯净前台预览。"
                  checked={devMode}
                  onChange={v => setDevMode(v)}
                />
                {devMode && onOpenDevDrawer && (
                  <div className="vz-actions">
                    <button type="button" onClick={onOpenDevDrawer}>
                      打开开发者诊断抽屉
                    </button>
                  </div>
                )}
              </article>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
