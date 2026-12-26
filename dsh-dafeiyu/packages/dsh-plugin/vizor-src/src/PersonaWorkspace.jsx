import React, { useCallback, useEffect, useRef, useState } from 'react';
import { requestDafeiyu } from './config';
import { InlineAlert, useDevMode } from './devMode';
import { clockFmt, formatBj, safeClientError } from './agendaHelpers';

const SENSE_LABELS = {
  see: '视觉摄像头',
  hear: '听觉麦克风',
  voice: '语音发声',
};
const SENSE_RECOMMENDED = {
  see: 'dsh-see-world',
  hear: 'dsh-camera-bridge',
  voice: 'dsh-tts-bridge',
};
const SENSE_RECOMMENDED_ZH = {
  see: '视觉感知扩展',
  hear: '听觉桥接扩展',
  voice: '语音发声扩展',
};
const EXT_LABELS_ZH = {
  'dsh-fish-memory': '大肥鱼记忆扩展',
  'dsh-living-memory': '活体记忆扩展',
};
const SENSE_STATES = {
  absent: '未安装',
  muted: '已安装',
  available: '可用',
  active: '使用中',
  error: '探测失败',
};
const ORIGIN_LABELS = {
  fish_inferred: '鱼的推断',
  owner_said: '主人交代',
  owner_confirmed: '主人确认',
  fish_diary: '鱼的手账',
  import_hindsight: '迁移导入',
};
const MEMORY_STATES = {
  awake: '清醒',
  hazy: '迷糊',
  dormant: '沉睡',
};
const MEMORY_KINDS = [
  ['preference', '主人偏好'],
  ['anchor', '人格锚点'],
  ['episode', '相处经历'],
  ['promise', '重要约定'],
  ['lesson', '踩坑教训'],
  ['fact', '事实'],
];
const SOUL_PERMISSION_ROWS = [
  ['manage_todos', '允许修改与自建待办'],
  ['manage_conversations', '允许管理会话策略'],
  ['ack_gaps', '允许确认采集断档'],
  ['confirm_decisions', '允许登记台账决定'],
  ['dispatch_activities', '允许派发手机活动'],
];

function formatValidUntil(ms) {
  if (ms == null) return '';
  if (!Number.isFinite(ms) || Math.abs(ms) > 8.64e15 || Math.abs(ms + 8 * 3_600_000) > 8.64e15) {
    return ' · 有效期时间待核对';
  }
  return ' · 有效期至 ' + formatBj(new Date(ms).toISOString());
}

function splitLines(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map(v => v.trim())
    .filter(Boolean);
}

const SECTION_META = {
  persona: { eyebrow: 'PERSONA / 人格与日记', title: '大肥鱼人格与生活节律' },
  diary: { eyebrow: 'DIARY / 人格与日记', title: '每日手账本' },
  memory: { eyebrow: 'MEMORY / 人格与日记', title: '活体记忆与引擎插槽' },
  senses: { eyebrow: 'SENSES / 能力与扩展', title: '五感与外部插件扩展' },
  'soul-preset': { eyebrow: 'ISOLATION / 能力与扩展', title: 'Soul 隔离预设' },
};

// Track aborted in-flight writes across brief unmount/remount cycles so the section reconciles on reopen.
const pendingAbortedBySection = new Map();
// Dedicated latch for aborted 'remember' writes so another aborted action on 'memory' can never overwrite it.
let pendingRememberUnreconciled = false;

export function PersonaWorkspace({ section, paused, soulMeta, onOpenSoulSettings }) {
  const [devMode] = useDevMode();
  const [lifeData, setLifeData] = useState(null);
  const [diaryData, setDiaryData] = useState(null);
  const [memData, setMemData] = useState(null);
  const [settingsData, setSettingsData] = useState(null);
  const [settingsStale, setSettingsStale] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [busy, setBusy] = useState(false);

  // Section-scoped status banners (prevents cross-section feedback/error leakage on fast tab switches).
  const [loadErrorState, setLoadErrorState] = useState(null);
  const [actionErrorState, setActionErrorState] = useState(null);
  const [feedbackState, setFeedbackState] = useState(null);
  const [reconcileState, setReconcileState] = useState(null);
  const [rememberUncertain, setRememberUncertain] = useState(() => pendingRememberUnreconciled);

  // Persona anchor drafts (independent dirty guard so refresh never clobbers edits)
  const [anchorName, setAnchorName] = useState('');
  const [anchorRelation, setAnchorRelation] = useState('');
  const [anchorHabits, setAnchorHabits] = useState('');
  const [anchorPinned, setAnchorPinned] = useState('');
  const [anchorDirty, setAnchorDirty] = useState(false);
  const anchorDirtyRef = useRef(false);
  anchorDirtyRef.current = anchorDirty;

  // Rhythm drafts
  const [roomBubbles, setRoomBubbles] = useState(true);
  const [dailyBudget, setDailyBudget] = useState('6000');
  const [rhythmDirty, setRhythmDirty] = useState(false);
  const rhythmDirtyRef = useRef(false);
  rhythmDirtyRef.current = rhythmDirty;

  // Memory engine drafts
  const [memBackend, setMemBackend] = useState('both');
  const [autoHarvest, setAutoHarvest] = useState(true);
  const [memCfgDirty, setMemCfgDirty] = useState(false);
  const memCfgDirtyRef = useRef(false);
  memCfgDirtyRef.current = memCfgDirty;

  // Memory search & add & merge drafts
  const [query, setQuery] = useState('');
  const [tag, setTag] = useState('');
  const [appliedFilter, setAppliedFilter] = useState({ q: '', tag: '' });
  const filterRef = useRef(appliedFilter);
  filterRef.current = appliedFilter;
  const [addKind, setAddKind] = useState('preference');
  const [addText, setAddText] = useState('');
  const [addTags, setAddTags] = useState('');
  const [addValidUntil, setAddValidUntil] = useState('');
  const [mergeDraft, setMergeDraft] = useState(null);
  const [activeMergeDraft, setActiveMergeDraft] = useState(null);

  const mountedRef = useRef(true);
  const sectionRef = useRef(section);
  sectionRef.current = section;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const seqRef = useRef(0);
  const pendingRef = useRef(null);
  const actionRef = useRef(null);
  const actionMetaRef = useRef(null);
  const actionGenRef = useRef(0);
  const submittingRef = useRef(false);

  const abortInFlightAction = useCallback(() => {
    const prev = actionRef.current;
    const meta = actionMetaRef.current;
    if (!prev) return;
    actionRef.current = null;
    actionMetaRef.current = null;
    submittingRef.current = false;
    if (meta) {
      pendingAbortedBySection.set(meta.section, meta);
      if (meta.kind === 'remember') {
        pendingRememberUnreconciled = true;
        if (mountedRef.current) setRememberUncertain(true);
      }
    }
    prev.abort();
    if (mountedRef.current) setBusy(false);
  }, []);

  useEffect(
    () => () => {
      mountedRef.current = false;
      seqRef.current += 1;
      pendingRef.current?.abort();
      abortInFlightAction();
    },
    [abortInFlightAction],
  );

  // Switching sections aborts any stale in-flight write for the old section and records reconciliation for it,
  // ensuring the new section is never blocked or polluted by old receipts/errors.
  const prevSectionRef = useRef(section);
  useEffect(() => {
    if (prevSectionRef.current !== section) {
      prevSectionRef.current = section;
      if (actionMetaRef.current && actionMetaRef.current.section !== section) {
        abortInFlightAction();
      }
      setActionErrorState(old => (old?.section === section ? old : null));
      setFeedbackState(old => (old?.section === section ? old : null));
    }
  }, [section, abortInFlightAction]);

  const syncLifeDrafts = useCallback(snap => {
    const a = snap?.anchors;
    if (a && !anchorDirtyRef.current) {
      setAnchorName(a.core?.name || '');
      setAnchorRelation(a.core?.relationship || '');
      setAnchorHabits((a.expression?.habits || []).join('\n'));
      setAnchorPinned((a.soft?.pinned || []).map(p => p.text).join('\n'));
    }
  }, []);

  const syncSettingsDrafts = useCallback(snap => {
    const s = snap?.settings?.soul;
    if (!s) return;
    if (!rhythmDirtyRef.current) {
      setRoomBubbles(s.life_rhythm_room_bubbles !== false);
      setDailyBudget(String(s.life_daily_token_budget ?? 6000));
    }
    if (!memCfgDirtyRef.current) {
      setMemBackend(s.memory_backend || 'both');
      setAutoHarvest(s.auto_harvest_memory !== false);
    }
  }, []);

  const syncMemoryDrafts = useCallback(next => {
    setMergeDraft(cur => {
      if (!cur) return null;
      const cand = (next?.pending || []).find(p => p.id === cur.id);
      const targets = (cand?.similar_items || []).filter(s => s.mergeable !== false && !s.is_curated && !s.is_diary);
      return cand && targets.some(s => s.id === cur.target_id) ? cur : null;
    });
    setActiveMergeDraft(cur => {
      if (!cur) return null;
      return (next?.maintenance?.duplicate_pairs || []).some(
        p => p.duplicate.id === cur.id && p.primary.id === cur.target_id,
      )
        ? cur
        : null;
    });
  }, []);

  const refresh = useCallback(
    async (force = false, filterOverride = null, targetSection = sectionRef.current) => {
      if (!mountedRef.current) return null;
      if (force !== true && (document.hidden || submittingRef.current || pausedRef.current)) return null;
      if (targetSection !== sectionRef.current) return null;
      const id = ++seqRef.current;
      pendingRef.current?.abort();
      const ctrl = (pendingRef.current = new AbortController());
      const sig = AbortSignal.any([ctrl.signal, AbortSignal.timeout(12000)]);
      const flt = filterOverride || filterRef.current;
      let effFilter = flt;
      try {
        if (targetSection === 'persona') {
          const [life, setRes] = await Promise.all([
            requestDafeiyu('living-soul', undefined, sig),
            requestDafeiyu('settings', undefined, sig),
          ]);
          if (!mountedRef.current || id !== seqRef.current || ctrl.signal.aborted || sectionRef.current !== targetSection) {
            return null;
          }
          setLifeData(life);
          setSettingsData(setRes);
          setSettingsStale(false);
          syncLifeDrafts(life);
          syncSettingsDrafts(setRes);
        } else if (targetSection === 'diary') {
          const d = await requestDafeiyu('living-soul?view=diary', undefined, sig);
          if (!mountedRef.current || id !== seqRef.current || ctrl.signal.aborted || sectionRef.current !== targetSection) {
            return null;
          }
          setDiaryData(d);
        } else if (targetSection === 'memory') {
          const recoveringRemember = pendingRememberUnreconciled && !filterOverride;
          effFilter = recoveringRemember && (flt.q.trim() || flt.tag.trim()) ? { q: '', tag: '' } : flt;
          if (recoveringRemember && effFilter !== flt) {
            setQuery('');
            setTag('');
            setAppliedFilter(effFilter);
            filterRef.current = effFilter;
          }
          const qs = new URLSearchParams({ tag: effFilter.tag.trim(), q: effFilter.q.trim(), deep: 'true' }).toString();
          const [m, setRes] = await Promise.all([
            requestDafeiyu('living-memory?' + qs, undefined, sig),
            requestDafeiyu('settings', undefined, sig),
          ]);
          if (!mountedRef.current || id !== seqRef.current || ctrl.signal.aborted || sectionRef.current !== targetSection) {
            return null;
          }
          setMemData(m);
          setSettingsData(setRes);
          setSettingsStale(false);
          syncMemoryDrafts(m);
          syncSettingsDrafts(setRes);
        } else if (targetSection === 'senses') {
          const life = await requestDafeiyu('living-soul', undefined, sig);
          if (!mountedRef.current || id !== seqRef.current || ctrl.signal.aborted || sectionRef.current !== targetSection) {
            return null;
          }
          setLifeData(life);
        } else if (targetSection === 'soul-preset') {
          const setRes = await requestDafeiyu('settings', undefined, sig);
          if (!mountedRef.current || id !== seqRef.current || ctrl.signal.aborted || sectionRef.current !== targetSection) {
            return null;
          }
          setSettingsData(setRes);
          setSettingsStale(false);
        }
        setLoadErrorState(old => (old?.section === targetSection ? null : old));
        setUpdatedAt(Date.now());
        const isUnfiltered = targetSection !== 'memory' || (!effFilter.q.trim() && !effFilter.tag.trim());
        const hadAborted =
          pendingAbortedBySection.has(targetSection) || (targetSection === 'memory' && pendingRememberUnreconciled);
        if (hadAborted && !pausedRef.current && isUnfiltered) {
          pendingAbortedBySection.delete(targetSection);
          if (targetSection === 'memory') {
            pendingRememberUnreconciled = false;
            setRememberUncertain(false);
          }
          setReconcileState({
            section: targetSection,
            text: '上次提交在切换面板时已中断等待，已重新同步最新状态，请先核对结果再决定是否重试。',
          });
        } else if (targetSection === 'memory' && isUnfiltered && !pendingRememberUnreconciled) {
          setRememberUncertain(false);
        }
        return true;
      } catch (err) {
        if (mountedRef.current && id === seqRef.current && !ctrl.signal.aborted && sectionRef.current === targetSection) {
          if (targetSection === 'soul-preset' || targetSection === 'persona' || targetSection === 'memory') {
            setSettingsStale(true);
          }
          setLoadErrorState({ section: targetSection, err });
        }
        return null;
      }
    },
    [syncLifeDrafts, syncMemoryDrafts, syncSettingsDrafts],
  );

  useEffect(() => {
    if (paused) {
      abortInFlightAction();
      return;
    }
    void refresh(true, null, section);
    const onSync = () => void refresh(false, null, sectionRef.current);
    window.addEventListener('dafeiyu:soul-session-updated', onSync);
    return () => {
      window.removeEventListener('dafeiyu:soul-session-updated', onSync);
      seqRef.current += 1;
      pendingRef.current?.abort();
    };
  }, [paused, section, refresh, abortInFlightAction]);

  // Runs a write action bound to its initiating section & generation; never leaks receipts or aborts another section's load.
  async function runAction(kind, fn, defaultOk) {
    if (submittingRef.current) return false;
    const origin = sectionRef.current;
    const gen = ++actionGenRef.current;
    submittingRef.current = true;
    pendingRef.current?.abort();
    const ctrl = (actionRef.current = new AbortController());
    actionMetaRef.current = { section: origin, kind };
    const cancelSig = ctrl.signal;
    setBusy(true);
    setActionErrorState(old => (old?.section === origin ? null : old));
    setFeedbackState(old => (old?.section === origin ? null : old));
    try {
      const outcome = await fn(cancelSig, origin);
      if (!mountedRef.current || cancelSig.aborted || gen !== actionGenRef.current || sectionRef.current !== origin) {
        return false;
      }
      const msg = typeof outcome === 'string' ? outcome : outcome?.msg;
      setFeedbackState({ section: origin, text: msg || defaultOk });
      if (outcome && typeof outcome === 'object' && outcome.readError) {
        setLoadErrorState({ section: origin, err: outcome.readError });
      }
      window.dispatchEvent(new Event('dafeiyu:soul-session-updated'));
      return true;
    } catch (err) {
      if (mountedRef.current && !cancelSig.aborted && gen === actionGenRef.current && sectionRef.current === origin) {
        setActionErrorState({ section: origin, err });
        if (err?.status === 409 || /刷新|已变化|已被处理|冲突|已生效|已撤回|已按其他/.test(String(err?.message || ''))) {
          if (kind === 'merge') setMergeDraft(null);
          else if (kind === 'merge_active') setActiveMergeDraft(null);
          void refresh(true, null, origin);
        }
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

  const lifeReady = Boolean(lifeData?.anchors);
  const settingsReady = Boolean(settingsData?.settings?.soul);

  async function saveAnchors(e) {
    e.preventDefault();
    const anchors = lifeData?.anchors;
    if (!anchors) return;
    const pinnedLines = splitLines(anchorPinned);
    if (pinnedLines.length > 6) {
      setActionErrorState({ section: 'persona', err: safeClientError('钉住的软锚点最多保留 6 条。') });
      return;
    }
    if (pinnedLines.join('\n').length > 240) {
      setActionErrorState({ section: 'persona', err: safeClientError('钉住的软锚点总长度请控制在 240 字以内。') });
      return;
    }
    const pinned = pinnedLines.map(text => anchors.soft?.pinned?.find(p => p.text === text) || { text, since: Date.now() });
    const nextAnchors = {
      ...anchors,
      core: { ...anchors.core, name: anchorName.trim(), relationship: anchorRelation.trim() },
      expression: { ...anchors.expression, habits: splitLines(anchorHabits) },
      soft: { ...anchors.soft, pinned },
    };
    return await runAction(
      'anchors',
      async (cancelSig, origin) => {
        const res = await requestDafeiyu(
          'living-soul',
          { action: 'anchors', anchors: nextAnchors },
          AbortSignal.any([cancelSig, AbortSignal.timeout(15000)]),
        );
        if (mountedRef.current && !cancelSig.aborted && sectionRef.current === origin) {
          setLifeData(res);
          setAnchorDirty(false);
          anchorDirtyRef.current = false;
          syncLifeDrafts(res);
        }
        return '大肥鱼人格锚点已保存';
      },
      '大肥鱼人格锚点已保存',
    );
  }

  async function saveRhythm(e) {
    e.preventDefault();
    if (!settingsReady) return;
    const budget = Number(dailyBudget);
    if (!Number.isInteger(budget) || budget < 0 || budget > 50000) {
      setActionErrorState({ section: 'persona', err: safeClientError('手账每日 Token 上限需为 0 至 50000 的整数。') });
      return;
    }
    return await runAction(
      'rhythm',
      async (cancelSig, origin) => {
        const res = await requestDafeiyu(
          'settings',
          { soul: { life_rhythm_room_bubbles: roomBubbles, life_daily_token_budget: budget } },
          AbortSignal.any([cancelSig, AbortSignal.timeout(15000)]),
        );
        if (mountedRef.current && !cancelSig.aborted && sectionRef.current === origin) {
          setSettingsData(res);
          setSettingsStale(false);
          setRhythmDirty(false);
          rhythmDirtyRef.current = false;
          syncSettingsDrafts(res);
        }
        return '生活节律设置已保存';
      },
      '生活节律设置已保存',
    );
  }

  async function writeDiaryToday() {
    return await runAction(
      'diary',
      async (cancelSig, origin) => {
        await requestDafeiyu('living-soul', { action: 'diary' }, AbortSignal.any([cancelSig, AbortSignal.timeout(15000)]));
        try {
          const d = await requestDafeiyu(
            'living-soul?view=diary',
            undefined,
            AbortSignal.any([cancelSig, AbortSignal.timeout(12000)]),
          );
          if (mountedRef.current && !cancelSig.aborted && sectionRef.current === origin) {
            setDiaryData(d);
            setLoadErrorState(old => (old?.section === origin ? null : old));
          }
          return '已更新今天的手账';
        } catch (readError) {
          if (cancelSig.aborted) throw readError;
          return {
            msg: '今天的手账已写入，但刷新列表失败或超时；请点上方「刷新」核对，无需重复写入。',
            readError,
          };
        }
      },
      '已更新今天的手账',
    );
  }

  async function saveMemoryConfig(e) {
    e.preventDefault();
    if (!settingsReady) return;
    return await runAction(
      'memory_cfg',
      async (cancelSig, origin) => {
        const res = await requestDafeiyu(
          'settings',
          { soul: { memory_backend: memBackend, auto_harvest_memory: autoHarvest } },
          AbortSignal.any([cancelSig, AbortSignal.timeout(15000)]),
        );
        if (mountedRef.current && !cancelSig.aborted && sectionRef.current === origin) {
          setSettingsData(res);
          setSettingsStale(false);
          setMemCfgDirty(false);
          memCfgDirtyRef.current = false;
          syncSettingsDrafts(res);
        }
        return '记忆引擎配置已保存';
      },
      '记忆引擎配置已保存',
    );
  }

  // Returns true iff the write POST succeeded (so merge drafts stay intact on error/abort).
  async function mutateMemory(body, okMsg, clearFilter = false) {
    const kind = body?.action === 'merge' ? 'merge' : body?.action === 'merge_active' ? 'merge_active' : 'mutate';
    return await runAction(
      kind,
      async (cancelSig, origin) => {
        const res = await requestDafeiyu('living-memory', body, AbortSignal.any([cancelSig, AbortSignal.timeout(15000)]));
        const nextFilter = clearFilter ? { q: '', tag: '' } : filterRef.current;
        if (clearFilter && mountedRef.current && !cancelSig.aborted) {
          setQuery('');
          setTag('');
          setAppliedFilter(nextFilter);
          filterRef.current = nextFilter;
        }
        const qs = new URLSearchParams({ tag: nextFilter.tag.trim(), q: nextFilter.q.trim(), deep: 'true' }).toString();
        try {
          const nextMem = await requestDafeiyu(
            'living-memory?' + qs,
            undefined,
            AbortSignal.any([cancelSig, AbortSignal.timeout(12000)]),
          );
          if (mountedRef.current && !cancelSig.aborted && sectionRef.current === origin) {
            setMemData(nextMem);
            syncMemoryDrafts(nextMem);
            setLoadErrorState(old => (old?.section === origin ? null : old));
          }
        } catch (readError) {
          if (cancelSig.aborted) throw readError;
          return {
            msg: '变更已写入，但刷新列表失败或超时；请点上方「刷新」核对，无需重复提交。',
            readError,
          };
        }
        if (res?.related?.duplicate_of) return '已保存（提示：与已有记忆内容相同）';
        if (res?.related?.similar_items?.length) return `已保存（提示：发现 ${res.related.similar_items.length} 条相似记忆）`;
        return okMsg;
      },
      okMsg,
    );
  }

  async function submitNewMemory(e) {
    e.preventDefault();
    if (rememberUncertain) return false;
    const textVal = addText.trim();
    if (!textVal) return false;
    const tagsList = addTags
      .split(/[\s，,]+/)
      .map(s => s.trim())
      .filter(Boolean);
    const payload = {
      action: 'remember',
      kind: addKind,
      text: textVal,
      tags: tagsList,
      ...(addKind === 'promise' && addValidUntil.trim() ? { valid_until_bj: addValidUntil.trim() } : {}),
    };
    return await runAction(
      'remember',
      async (cancelSig, origin) => {
        const res = await requestDafeiyu('living-memory', payload, AbortSignal.any([cancelSig, AbortSignal.timeout(15000)]));
        const nextFilter = { q: '', tag: '' };
        if (mountedRef.current && !cancelSig.aborted) {
          setQuery('');
          setTag('');
          setAppliedFilter(nextFilter);
          filterRef.current = nextFilter;
          setAddText('');
          setAddTags('');
          setAddValidUntil('');
        }
        try {
          const nextMem = await requestDafeiyu(
            'living-memory?tag=&q=&deep=true',
            undefined,
            AbortSignal.any([cancelSig, AbortSignal.timeout(12000)]),
          );
          if (mountedRef.current && !cancelSig.aborted && sectionRef.current === origin) {
            setMemData(nextMem);
            syncMemoryDrafts(nextMem);
            setLoadErrorState(old => (old?.section === origin ? null : old));
          }
        } catch (readError) {
          if (cancelSig.aborted) throw readError;
          return {
            msg: '新记忆已写入，但刷新列表失败或超时；请点上方「刷新」核对，无需重复提交。',
            readError,
          };
        }
        if (res?.related?.duplicate_of) return '已记住（提示：与已有记忆内容相同）';
        if (res?.related?.similar_items?.length) return `已记住（提示：发现 ${res.related.similar_items.length} 条相似记忆）`;
        return '已记住这条新记忆';
      },
      '已记住这条新记忆',
    );
  }

  const meta = SECTION_META[section] || SECTION_META.persona;
  const loadError = loadErrorState?.section === section ? loadErrorState.err : null;
  const actionError = actionErrorState?.section === section ? actionErrorState.err : null;
  const feedback = feedbackState?.section === section ? feedbackState.text : '';
  const reconcile = reconcileState?.section === section ? reconcileState.text : '';
  const life = lifeData?.life || diaryData?.life;
  const stats = memData?.stats;
  const pendingMem = memData?.pending || [];
  const maint = memData?.maintenance;
  const expiredPromises = maint?.expired_promises || [];
  const dupPairs = maint?.duplicate_pairs || [];
  const maintCount = expiredPromises.length + dupPairs.length;
  const hasFilter = Boolean(appliedFilter.q.trim() || appliedFilter.tag.trim());
  const soulCfg = settingsData?.settings?.soul;
  const toolPerms = soulCfg?.tool_permissions;

  return (
    <section
      className="vz-glass vz-focused-pane"
      data-vizor-workspace="persona"
      data-persona-panel={section}
      aria-label={meta.title}
    >
      <header className="vz-ws-head">
        <div>
          <span className="vz-ws-eyebrow">{meta.eyebrow}</span>
          <h2>{meta.title}</h2>
        </div>
        <div className="vz-ws-head-tools">
          {life && (
            <span className="vz-badge vz-badge-brand">
              {life.mood_label || '状态正常'} · 心情 {life.mood} · 精力 {life.energy}
            </span>
          )}
          {updatedAt && <small className="vz-ws-stamp">同步 {clockFmt.format(updatedAt)}</small>}
          <button
            type="button"
            disabled={busy}
            aria-label={'刷新' + meta.title}
            onClick={() => void refresh(true, null, section)}
          >
            ↻ 刷新
          </button>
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
                ? actionError.status === 400 || actionError.status === 409
                  ? '提交内容校验未通过或状态已变化，请核对后重试。'
                  : '操作没有完成，请核对后重试。'
                : '暂时无法读取最新数据，请点重试核对。'
          }
          onRetry={() => {
            setActionErrorState(old => (old?.section === section ? null : old));
            setLoadErrorState(old => (old?.section === section ? null : old));
            void refresh(true, null, section);
          }}
          onDismiss={() => {
            setActionErrorState(old => (old?.section === section ? null : old));
            setLoadErrorState(old => (old?.section === section ? null : old));
          }}
        />
      )}

      {feedback && (
        <div className="vz-ws-status" role="status" data-persona-feedback="1">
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
        <div className="vz-ws-status" role="status" data-persona-reconcile="1">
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
        {section === 'persona' && (
          <div className="vz-ws-stack">
            {!lifeReady ? (
              <p className="vz-ws-empty">
                {loadError ? '暂时无法读取人格锚点，请点击上方「重试」重新加载。' : '正在读取人格锚点与生活节律…'}
              </p>
            ) : (
              <>
                <form className="vz-ws-card vz-ws-form-grid" onSubmit={saveAnchors} data-persona-anchors-form="1">
                  <div className="vz-ws-card-head vz-ws-span-all">
                    <div>
                      <strong>核心人格锚点</strong>
                      <small className="vz-ws-hint">定义大肥鱼对自己的称呼、与你的相处边界以及日常口吻习惯。</small>
                    </div>
                    {anchorDirty && <span className="vz-badge vz-badge-warn">未保存</span>}
                  </div>
                  <label>
                    <span>称呼</span>
                    <input
                      name="anchor_name"
                      aria-label="称呼"
                      disabled={busy}
                      value={anchorName}
                      onChange={e => {
                        setAnchorName(e.target.value);
                        setAnchorDirty(true);
                      }}
                    />
                  </label>
                  <label>
                    <span>关系边界</span>
                    <input
                      name="anchor_relation"
                      aria-label="关系边界"
                      disabled={busy}
                      value={anchorRelation}
                      onChange={e => {
                        setAnchorRelation(e.target.value);
                        setAnchorDirty(true);
                      }}
                    />
                  </label>
                  <label className="vz-ws-span-all">
                    <span>说话习惯（每行一条）</span>
                    <textarea
                      name="anchor_habits"
                      aria-label="说话习惯"
                      rows={3}
                      disabled={busy}
                      value={anchorHabits}
                      onChange={e => {
                        setAnchorHabits(e.target.value);
                        setAnchorDirty(true);
                      }}
                    />
                  </label>
                  <label className="vz-ws-span-all">
                    <span>钉住的软锚点（最多 6 条、共 240 字，每行一条）</span>
                    <textarea
                      name="anchor_pinned"
                      aria-label="钉住的软锚点"
                      rows={3}
                      disabled={busy}
                      value={anchorPinned}
                      onChange={e => {
                        setAnchorPinned(e.target.value);
                        setAnchorDirty(true);
                      }}
                    />
                  </label>
                  <div className="vz-actions vz-ws-span-all">
                    <button type="submit" className="vz-btn-primary" disabled={busy || !lifeReady}>
                      保存人格锚点
                    </button>
                  </div>
                </form>

                <form className="vz-ws-card vz-ws-form-grid" onSubmit={saveRhythm} data-persona-rhythm-form="1">
                  <div className="vz-ws-card-head vz-ws-span-all">
                    <div>
                      <strong>生活节律与手账预算</strong>
                      <small className="vz-ws-hint">
                        北京时间 23:30 自动写手账；预算设为 0 时使用零消耗本地模板，问候只在 2K 小屋里展示。
                      </small>
                    </div>
                    <div className="vz-actions">
                      {!settingsReady && <span className="vz-badge vz-badge-warn">待加载配置</span>}
                      <span className="vz-badge">今日已用 {lifeData?.tokens ?? 0} Token</span>
                    </div>
                  </div>
                  <label>
                    <span>房间早晚问候气泡</span>
                    <select
                      name="life_rhythm_room_bubbles"
                      aria-label="房间早晚问候气泡"
                      disabled={busy || !settingsReady}
                      value={String(roomBubbles)}
                      onChange={e => {
                        setRoomBubbles(e.target.value === 'true');
                        setRhythmDirty(true);
                      }}
                    >
                      <option value="true">开启</option>
                      <option value="false">关闭</option>
                    </select>
                  </label>
                  <label>
                    <span>手账每日 Token 上限（0–50000）</span>
                    <input
                      name="life_daily_token_budget"
                      aria-label="手账每日 Token 上限"
                      type="number"
                      min={0}
                      max={50000}
                      step={1}
                      disabled={busy || !settingsReady}
                      value={dailyBudget}
                      onChange={e => {
                        setDailyBudget(e.target.value);
                        setRhythmDirty(true);
                      }}
                    />
                  </label>
                  <div className="vz-actions vz-ws-span-all">
                    <button type="submit" className="vz-btn-primary" disabled={busy || !settingsReady}>
                      保存生活节律
                    </button>
                  </div>
                </form>
              </>
            )}
          </div>
        )}

        {section === 'diary' && (
          <div className="vz-ws-stack">
            <div className="vz-ws-banner">
              <span>
                {diaryData?.day ? `今天 ${diaryData.day}（北京时间）` : '每日手账记录'} · 最近保存{' '}
                {diaryData?.diaries?.length ?? 0} 页生活片段
              </span>
              <button type="button" className="vz-btn-primary" disabled={busy} onClick={() => void writeDiaryToday()}>
                记一页今天的手账
              </button>
            </div>
            {!diaryData && !loadError ? (
              <p className="vz-ws-empty">正在翻开手账本…</p>
            ) : diaryData?.diaries?.length ? (
              <div className="vz-ws-stack">
                {diaryData.diaries.map(page => (
                  <article key={page.id} className="vz-ws-card" data-diary-page={page.day}>
                    <div className="vz-ws-card-head">
                      <strong>{page.day}</strong>
                      {page.mood && <span className="vz-badge vz-badge-brand">{page.mood}</span>}
                    </div>
                    <p className="vz-matter-summary">{page.text}</p>
                  </article>
                ))}
              </div>
            ) : (
              <p className="vz-ws-empty">还没有手账记录，可以点上方按钮现在记一页。</p>
            )}
          </div>
        )}

        {section === 'memory' && (
          <div className="vz-ws-stack">
            {stats && (
              <div className="vz-ws-pills" data-living-stats="1">
                <span className="vz-badge vz-badge-ok">清醒 {stats.awake}</span>
                <span className="vz-badge vz-badge-brand">迷糊 {stats.hazy}</span>
                <span className="vz-badge">沉睡 {stats.dormant}</span>
                <span className="vz-badge">日记 {stats.diary}</span>
                {(stats.pending_verify ?? pendingMem.length) > 0 && (
                  <span className="vz-badge vz-badge-warn">待核对 {stats.pending_verify ?? pendingMem.length}</span>
                )}
                {maintCount > 0 && <span className="vz-badge vz-badge-warn">需整理 {maintCount}</span>}
              </div>
            )}

            <form className="vz-ws-card vz-ws-form-grid" onSubmit={saveMemoryConfig} data-memory-engine-form="1">
              <div className="vz-ws-card-head vz-ws-span-all">
                <div>
                  <strong>记忆引擎插槽</strong>
                  <small className="vz-ws-hint">
                    可选本地 SQLite 活体记忆、混合模式或 Hindsight；通用第三方陪伴记忆插槽已预留。
                  </small>
                </div>
                <div className="vz-actions">
                  {!settingsReady && <span className="vz-badge vz-badge-warn">{loadError ? '配置未就绪' : '读取配置中'}</span>}
                  {settingsReady && memCfgDirty && <span className="vz-badge vz-badge-warn">未保存</span>}
                </div>
              </div>
              <label>
                <span>主会话记忆引擎</span>
                <select
                  name="memory_backend"
                  aria-label="主会话记忆引擎"
                  disabled={busy || !settingsReady}
                  value={memBackend}
                  onChange={e => {
                    setMemBackend(e.target.value);
                    setMemCfgDirty(true);
                  }}
                >
                  <option value="living">只用本地活体记忆</option>
                  <option value="both">本地优先，合并 Hindsight</option>
                  <option value="hindsight">只用 Hindsight</option>
                </select>
              </label>
              <label>
                <span>对话后自动提炼待核对</span>
                <select
                  name="auto_harvest_memory"
                  aria-label="对话后自动提炼待核对"
                  disabled={busy || !settingsReady}
                  value={String(autoHarvest)}
                  onChange={e => {
                    setAutoHarvest(e.target.value === 'true');
                    setMemCfgDirty(true);
                  }}
                >
                  <option value="true">开启（仅进入待核对队列）</option>
                  <option value="false">关闭</option>
                </select>
              </label>
              <div className="vz-actions vz-ws-span-all">
                <button type="submit" className="vz-btn-primary" disabled={busy || !settingsReady}>
                  保存记忆引擎
                </button>
              </div>
            </form>

            {maintCount > 0 && (
              <section className="vz-ws-group" data-living-maintenance="1">
                <div className="vz-ws-group-head">
                  <h3>记忆健康巡检与整理建议</h3>
                  <span className="vz-badge vz-badge-warn">
                    过期约定 {expiredPromises.length} · 疑似重复 {dupPairs.length}
                  </span>
                </div>
                {expiredPromises.map(p => (
                  <article key={'exp:' + p.id} className="vz-ws-card vz-ws-card-warn" data-expired-promise-id={p.id}>
                    <div className="vz-ws-card-head">
                      <strong>{p.text}</strong>
                      <span className="vz-badge vz-badge-warn">约定已过期</span>
                    </div>
                    <small className="vz-ws-hint">
                      {(p.tags || []).join(' ')}
                      {formatValidUntil(p.valid_until)}
                    </small>
                    <div className="vz-actions">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void mutateMemory({ action: 'retract', id: p.id }, '已撤回过期约定')}
                      >
                        撤回过期约定
                      </button>
                    </div>
                  </article>
                ))}
                {dupPairs.map(pair => {
                  const key = pair.duplicate.id + ':' + pair.primary.id;
                  const activeEdit =
                    activeMergeDraft &&
                    activeMergeDraft.id === pair.duplicate.id &&
                    activeMergeDraft.target_id === pair.primary.id
                      ? activeMergeDraft
                      : null;
                  return (
                    <article key={'dup:' + key} className="vz-ws-card" data-dup-pair-id={pair.duplicate.id}>
                      <div className="vz-ws-card-head">
                        <strong>{pair.primary.text}</strong>
                        <span className="vz-badge vz-badge-warn">
                          {pair.reason === 'exact' ? '内容重复' : `高度相似 ${Math.round(pair.similarity * 100)}%`}
                        </span>
                      </div>
                      <small className="vz-ws-hint">另一条：{pair.duplicate.text}</small>
                      <div className="vz-actions">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            setActiveMergeDraft(
                              activeEdit
                                ? null
                                : { id: pair.duplicate.id, target_id: pair.primary.id, text: pair.primary.text },
                            )
                          }
                        >
                          {activeEdit ? '收起合并' : '合并重复项'}
                        </button>
                      </div>
                      {activeEdit && (
                        <div className="vz-ws-edit-box" data-active-merge-form={pair.duplicate.id}>
                          <label>
                            <span>合并后的最终结论（最多 160 字）</span>
                            <input
                              maxLength={160}
                              disabled={busy}
                              value={activeEdit.text}
                              onChange={e => setActiveMergeDraft({ ...activeEdit, text: e.target.value })}
                            />
                          </label>
                          <div className="vz-actions">
                            <button
                              type="button"
                              className="vz-btn-primary"
                              disabled={busy || !activeEdit.text.trim()}
                              onClick={() => {
                                const subId = activeEdit.id;
                                const subTarget = activeEdit.target_id;
                                void mutateMemory(
                                  {
                                    action: 'merge_active',
                                    id: subId,
                                    target_id: subTarget,
                                    text: activeEdit.text,
                                  },
                                  '已合并两条重复记忆',
                                ).then(ok => {
                                  if (ok) {
                                    setActiveMergeDraft(cur =>
                                      cur && cur.id === subId && cur.target_id === subTarget ? null : cur,
                                    );
                                  }
                                });
                              }}
                            >
                              确认合并
                            </button>
                            <button type="button" disabled={busy} onClick={() => setActiveMergeDraft(null)}>
                              取消
                            </button>
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </section>
            )}

            {pendingMem.length > 0 && (
              <section className="vz-ws-group" data-living-pending="1">
                <div className="vz-ws-group-head">
                  <h3>待核对记忆队列</h3>
                  <span className="vz-badge vz-badge-warn">{pendingMem.length} 条 · 确认后才会参与对话召回</span>
                </div>
                {pendingMem.map(cand => {
                  const mergeTargets = (cand.similar_items || []).filter(
                    s => s.mergeable !== false && !s.is_curated && !s.is_diary,
                  );
                  const activeMerge = mergeDraft?.id === cand.id ? mergeDraft : null;
                  return (
                    <article key={cand.id} className="vz-ws-card vz-ws-card-warn" data-pending-memory-id={cand.id}>
                      <div className="vz-ws-card-head">
                        <strong>{cand.text}</strong>
                        <div className="vz-actions">
                          <span className="vz-badge vz-badge-warn">
                            {cand.is_legacy_tagged ? '历史待核对' : ORIGIN_LABELS[cand.origin] || cand.origin}
                          </span>
                          {cand.duplicate_of && <span className="vz-badge vz-badge-err">疑似重复</span>}
                        </div>
                      </div>
                      {cand.tags?.length > 0 && <small className="vz-ws-hint">{cand.tags.join(' ')}</small>}
                      {cand.similar_items?.length > 0 && (
                        <small className="vz-ws-hint">
                          相似已有记忆：
                          {cand.similar_items
                            .slice(0, 3)
                            .map(
                              s =>
                                (s.exact_duplicate ? '[重复]' : '') +
                                s.text +
                                (s.is_curated ? '（精选文档）' : s.is_diary ? '（日记）' : ''),
                            )
                            .join('；')}
                        </small>
                      )}
                      <div className="vz-actions">
                        <button
                          type="button"
                          className="vz-btn-primary"
                          disabled={busy}
                          onClick={() =>
                            void mutateMemory({ action: 'confirm', id: cand.id }, '已确认生效').then(ok => {
                              if (ok) setMergeDraft(cur => (cur?.id === cand.id ? null : cur));
                            })
                          }
                        >
                          确认生效
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void mutateMemory({ action: 'ignore', id: cand.id }, '已忽略该候选').then(ok => {
                              if (ok) setMergeDraft(cur => (cur?.id === cand.id ? null : cur));
                            })
                          }
                        >
                          忽略
                        </button>
                        {!cand.is_curated && !cand.is_diary && mergeTargets.length > 0 && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              setMergeDraft(
                                activeMerge ? null : { id: cand.id, target_id: mergeTargets[0].id, text: cand.text },
                              )
                            }
                          >
                            {activeMerge ? '收起合并' : '合并到旧项'}
                          </button>
                        )}
                      </div>
                      {activeMerge && (
                        <div className="vz-ws-edit-box" data-merge-form={cand.id}>
                          <label>
                            <span>选择要合并的旧记忆</span>
                            <select
                              value={activeMerge.target_id}
                              disabled={busy}
                              onChange={e => setMergeDraft({ ...activeMerge, target_id: e.target.value })}
                            >
                              {mergeTargets.map(t => (
                                <option key={t.id} value={t.id}>
                                  {t.text}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label>
                            <span>合并后的最终结论（最多 160 字）</span>
                            <input
                              maxLength={160}
                              disabled={busy}
                              value={activeMerge.text}
                              onChange={e => setMergeDraft({ ...activeMerge, text: e.target.value })}
                            />
                          </label>
                          <div className="vz-actions">
                            <button
                              type="button"
                              className="vz-btn-primary"
                              disabled={busy || !activeMerge.text.trim()}
                              onClick={() => {
                                const subId = cand.id;
                                const subTarget = activeMerge.target_id;
                                void mutateMemory(
                                  {
                                    action: 'merge',
                                    id: subId,
                                    target_id: subTarget,
                                    text: activeMerge.text,
                                  },
                                  '已合并并保留替代关系',
                                ).then(ok => {
                                  if (ok) {
                                    setMergeDraft(cur =>
                                      cur && cur.id === subId && cur.target_id === subTarget ? null : cur,
                                    );
                                  }
                                });
                              }}
                            >
                              确认合并
                            </button>
                            <button type="button" disabled={busy} onClick={() => setMergeDraft(null)}>
                              取消
                            </button>
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </section>
            )}

            <section className="vz-ws-group">
              <div className="vz-ws-group-head">
                <h3>手动新增一条记忆</h3>
                <span className="vz-ws-hint">写简短明确结论，最多 160 字</span>
              </div>
              {rememberUncertain && (
                <div className="vz-ws-warn-note" role="status" data-remember-uncertain="1">
                  上次新增记忆提交尚未确认同步结果，请先点上方「刷新」核对是否已入库，再决定是否重新提交。
                </div>
              )}
              <form className="vz-ws-card vz-ws-form-grid" onSubmit={submitNewMemory} data-memory-add-form="1">
                <label>
                  <span>类型</span>
                  <select
                    name="kind"
                    aria-label="记忆类型"
                    disabled={busy || rememberUncertain}
                    value={addKind}
                    onChange={e => setAddKind(e.target.value)}
                  >
                    {MEMORY_KINDS.map(([k, lbl]) => (
                      <option key={k} value={k}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>标签（可选，空格或逗号分隔）</span>
                  <input
                    name="tags"
                    aria-label="记忆标签"
                    placeholder="#主人偏好/饮食"
                    disabled={busy || rememberUncertain}
                    value={addTags}
                    onChange={e => setAddTags(e.target.value)}
                  />
                </label>
                <label className="vz-ws-span-all">
                  <span>简短结论（最多 160 字）</span>
                  <input
                    name="memory_text"
                    aria-label="记忆结论"
                    maxLength={160}
                    required
                    placeholder="例如：喝乌龙茶不喜欢加糖"
                    disabled={busy || rememberUncertain}
                    value={addText}
                    onChange={e => setAddText(e.target.value)}
                  />
                </label>
                {addKind === 'promise' && (
                  <label className="vz-ws-span-all">
                    <span>约定期限（北京时间，可选）</span>
                    <input
                      name="valid_until_bj"
                      aria-label="约定期限"
                      placeholder="2026-12-28 15:00"
                      disabled={busy || rememberUncertain}
                      value={addValidUntil}
                      onChange={e => setAddValidUntil(e.target.value)}
                    />
                  </label>
                )}
                <div className="vz-actions vz-ws-span-all">
                  <button type="submit" className="vz-btn-primary" disabled={busy || rememberUncertain || !addText.trim()}>
                    记住这条记忆
                  </button>
                </div>
              </form>
            </section>

            <section className="vz-ws-group">
              <div className="vz-ws-group-head">
                <h3>检索已有记忆（含沉睡项）</h3>
                <span className="vz-badge">{memData?.items?.length ?? 0} 条结果</span>
              </div>
              <form
                className="vz-ws-inline-form"
                onSubmit={e => {
                  e.preventDefault();
                  const next = { q: query, tag };
                  setAppliedFilter(next);
                  filterRef.current = next;
                  void refresh(true, next, 'memory');
                }}
              >
                <input
                  type="search"
                  aria-label="检索记忆关键词"
                  placeholder="关键词（可查沉睡记忆）…"
                  disabled={busy}
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                />
                <input
                  type="search"
                  aria-label="按标签筛选记忆"
                  placeholder="筛选标签（如 #主人偏好）…"
                  disabled={busy}
                  value={tag}
                  onChange={e => setTag(e.target.value)}
                />
                <button type="submit" disabled={busy}>
                  查看记忆
                </button>
                {hasFilter && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      const next = { q: '', tag: '' };
                      setQuery('');
                      setTag('');
                      setAppliedFilter(next);
                      filterRef.current = next;
                      void refresh(true, next, 'memory');
                    }}
                  >
                    清空筛选
                  </button>
                )}
              </form>
              {!memData && !loadError ? (
                <p className="vz-ws-empty">正在读取活体记忆…</p>
              ) : memData?.items?.length ? (
                <div className="vz-ws-stack">
                  {memData.items.map(item => (
                    <article key={item.id} className="vz-ws-card" data-memory-id={item.id}>
                      <div className="vz-ws-card-head">
                        <strong className="vz-ws-title">{item.text}</strong>
                        <div className="vz-actions">
                          <span className={`vz-badge ${item.state === 'awake' ? 'vz-badge-ok' : ''}`}>
                            {MEMORY_STATES[item.state] || item.state} {Number(item.vivid ?? 0).toFixed(2)}
                          </span>
                          {item.pinned && <span className="vz-badge vz-badge-brand">已钉住</span>}
                        </div>
                      </div>
                      <div className="vz-ws-card-head">
                        <small className="vz-ws-hint">
                          {(item.tags || []).join(' ')}
                          {formatValidUntil(item.valid_until)}
                          {devMode ? ` · ${item.id}` : ''}
                        </small>
                        <div className="vz-actions">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void mutateMemory(
                                { action: 'pin', id: item.id, pinned: !item.pinned },
                                item.pinned ? '已取消钉住' : '已钉住该记忆',
                              )
                            }
                          >
                            {item.pinned ? '取消钉住' : '钉住'}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void mutateMemory({ action: 'retract', id: item.id }, '已撤回该记忆')}
                          >
                            撤回
                          </button>
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <p className="vz-ws-empty">
                  {hasFilter ? '当前筛选条件下没有匹配的记忆，可点「清空筛选」查看全部。' : '这里还没有活体记忆记录。'}
                </p>
              )}
            </section>
          </div>
        )}

        {section === 'senses' && (
          <div className="vz-ws-stack">
            <div className="vz-ws-banner">
              <span>仅探测已注册工具，绝不主动启动摄像头或麦克风；授权随时可撤回。</span>
              <button
                type="button"
                className="vz-btn-primary"
                disabled={busy}
                onClick={() =>
                  void runAction(
                    'senses_probe',
                    async (cancelSig, origin) => {
                      const res = await requestDafeiyu(
                        'living-soul',
                        undefined,
                        AbortSignal.any([cancelSig, AbortSignal.timeout(15000)]),
                      );
                      if (mountedRef.current && !cancelSig.aborted && sectionRef.current === origin) {
                        setLifeData(res);
                        setLoadErrorState(old => (old?.section === origin ? null : old));
                      }
                      return '已重新探测外部五感与插件工具';
                    },
                    '已重新探测',
                  )
                }
              >
                重新探测
              </button>
            </div>
            {!lifeData && !loadError ? (
              <p className="vz-ws-empty">正在探测五感工具与外部插件…</p>
            ) : (
              <>
                <div className="vz-ws-stack">
                  {(lifeData?.senses || []).map(s => (
                    <article key={s.sense} className="vz-ws-card" data-sense-row={s.sense}>
                      <div className="vz-ws-card-head">
                        <div className="vz-ws-title-row">
                          <strong>{SENSE_LABELS[s.sense] || s.sense}</strong>
                          <span className={`vz-badge ${s.state === 'available' || s.state === 'active' ? 'vz-badge-ok' : ''}`}>
                            {SENSE_STATES[s.state] || s.state}
                          </span>
                        </div>
                        <select
                          aria-label={(SENSE_LABELS[s.sense] || s.sense) + '授权'}
                          value={s.consent}
                          disabled={!s.provider || busy}
                          onChange={e => {
                            const consent = e.target.value;
                            void runAction(
                              'senses_consent',
                              async (cancelSig, origin) => {
                                const res = await requestDafeiyu(
                                  'living-soul',
                                  { action: 'consent', sense: s.sense, consent },
                                  AbortSignal.any([cancelSig, AbortSignal.timeout(15000)]),
                                );
                                if (mountedRef.current && !cancelSig.aborted && sectionRef.current === origin) {
                                  setLifeData(res);
                                }
                                return '感知授权已更新';
                              },
                              '感知授权已更新',
                            );
                          }}
                        >
                          <option value="off">授权关闭</option>
                          <option value="session">仅本次会话</option>
                          <option value="always">始终允许</option>
                        </select>
                      </div>
                      <small className="vz-ws-hint">
                        {s.provider
                          ? `已接入工具来源：${devMode ? s.provider : '已安装插件'}`
                          : devMode
                            ? `未探测到工具 · 可在 DSH 插件中心安装 ${SENSE_RECOMMENDED[s.sense] || '对应扩展'} 后返回重新探测`
                            : `未探测到工具 · 可在 DSH 插件中心安装「${SENSE_RECOMMENDED_ZH[s.sense] || '对应扩展'}」后返回重新探测`}
                      </small>
                    </article>
                  ))}
                </div>
                {lifeData?.extensions?.length > 0 && (
                  <article className="vz-ws-card" data-senses-extensions="1">
                    <strong>社区陪伴记忆插件探测</strong>
                    <div className="vz-ws-pills">
                      {lifeData.extensions.map((ext, idx) => (
                        <span key={ext.name} className={`vz-badge ${ext.detected ? 'vz-badge-ok' : ''}`}>
                          {devMode ? ext.name : EXT_LABELS_ZH[ext.name] || `陪伴记忆扩展 ${idx + 1}`} ·{' '}
                          {ext.detected ? '已发现工具' : '未探测到工具'}
                        </span>
                      ))}
                    </div>
                  </article>
                )}
              </>
            )}
          </div>
        )}

        {section === 'soul-preset' && (
          <div className="vz-ws-stack">
            <article className="vz-ws-card">
              <div className="vz-ws-card-head">
                <strong>会话级插件与工具隔离已启用</strong>
                <span className="vz-badge vz-badge-ok">{devMode ? soulMeta?.preset_id || 'dafeiyu-soul' : 'Soul 专属预设'}</span>
              </div>
              <p className="vz-matter-summary">
                大肥鱼 Soul 运行在专属的隔离预设中：人格提示、活体记忆召回、主会话工具与深海 VIZOR 界面只对当前 Soul 会话生效；普通代码开发与日常工作会话保持 100% 零注入、零工具污染、零用量计量。
              </p>
              <div className="vz-ws-kv-grid">
                <div className="vz-ws-kv">
                  <span>工作会话隔离</span>
                  <b>零提示注入 · 零工具拦截</b>
                </div>
                <div className="vz-ws-kv" data-preset-kv="memory_backend">
                  <span>记忆引擎模式</span>
                  <b>
                    {settingsStale
                      ? '状态未知'
                      : !settingsReady
                        ? '读取中…'
                        : soulCfg.memory_backend === 'both'
                          ? '本地活体 + Hindsight'
                          : soulCfg.memory_backend === 'hindsight'
                            ? 'Hindsight'
                            : '本地活体记忆'}
                  </b>
                </div>
                {SOUL_PERMISSION_ROWS.map(([key, label]) => (
                  <div className="vz-ws-kv" key={key} data-preset-perm={key}>
                    <span>{label}</span>
                    <b>
                      {settingsStale
                        ? '状态未知'
                        : !settingsReady || !toolPerms
                          ? '读取中…'
                          : toolPerms[key]
                            ? '已开启'
                            : '只读保护'}
                    </b>
                  </div>
                ))}
              </div>
              {onOpenSoulSettings && (
                <div className="vz-actions">
                  <button type="button" className="vz-btn-primary" onClick={onOpenSoulSettings}>
                    前往 Soul 对话与工具权限设置 →
                  </button>
                </div>
              )}
            </article>
          </div>
        )}
      </div>
    </section>
  );
}
