import { isComposingKey } from '../../room-assets/keyboard.js';
import React, { useEffect, useRef, useState } from 'react';
import { requestDafeiyu } from './config';
import { InlineAlert } from './devMode';
import { GlassDialog } from './DevDrawer';

const roomPath = '/api/dafeiyu/feiyu-room/room/index.html';
const api = 'feiyu-room/api/';
const actions = { pet: '摸头', poke: '轻戳', feed: '喂食', weather: '切换天气', play: '陪玩',
  sleep: '睡觉', wake: '叫醒', lamp: '切换灯光', talk: '留言' };
const triggers = { journal_settle: '速记或日记整理', memory_write: '写入记忆', device_operating: '操作电脑',
  late_idle: '深夜空闲', soul_busy: '主会话忙碌', phone_activity: '手机任务运行中',
  urgent_notice: '未读要紧提醒', quiet_hours: '免打扰时段', time_range: '指定时段', idle: '空闲' };

function BehaviorRow({ row, rule, data, edit, remove }) {
  const field = (name, label, type = 'text') => <label>{label}
    <input type={type} value={row[name] ?? ''} onChange={e => edit({ [name]: e.target.value || undefined })}/>
  </label>;
  return <article className="vz-behavior" data-room-quick={!rule ? row.id : undefined} data-room-rule={rule ? row.id : undefined}>
    {rule ? <>
      {field('name', '规则名称')}
      <label>触发条件<select value={row.trigger} onChange={e => {
        const trigger = e.target.value, timed = trigger === 'time_range';
        edit({ trigger, start_hhmm: timed ? '13:00' : undefined, end_hhmm: timed ? '14:00' : undefined });
      }}>{Object.entries(triggers).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      {row.trigger === 'time_range' && <>{field('start_hhmm', '开始', 'time')}{field('end_hhmm', '结束', 'time')}</>}
    </> : <>
      {field('label', '按钮名称')}
      <label>互动<select value={row.action || ''} onChange={e => edit({ action: e.target.value || undefined })}>
        <option value="">无</option>
        {data.actions.map(key => <option key={key} value={key}>{actions[key] || key}</option>)}
      </select></label>
      {field('icon', '图标')}{field('send_to_soul', '主会话指令')}
    </>}
    <label>目标节点<select value={row.node_id || ''} onChange={e => edit({ node_id: e.target.value || undefined })}>
      {!rule && <option value="">保持原位</option>}
      {data.destinations.map(d => <option key={d.id} value={d.id}>{d.label}</option>)}
    </select></label>
    {field('say', '气泡或留言')}
    {rule && <label><input type="checkbox" checked={row.enabled} onChange={() => edit({ enabled: !row.enabled })}/> 启用</label>}
    <button onClick={remove}>{rule ? '删除规则' : '删除按钮'}</button>
  </article>;
}

function useBehaviors(open, onApplied) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [retry, setRetry] = useState(0);
  const seq = useRef(0);
  const lock = useRef(false);
  const request = useRef(null);
  const read = signal => requestDafeiyu(api + 'behaviors', undefined, signal);
  useEffect(() => () => {
    seq.current++;
    request.current?.abort();
  }, []);
  useEffect(() => {
    if (open || saving || lock.current) return;
    if (error && data && !error.unknown) return;
    if (!data && !saved && !error) return;
    setData(null);
    setSaved(false);
    setError(null);
  }, [open, saving, error, data, saved]);
  useEffect(() => {
    if (!open || lock.current || (error && data && !error.unknown)) return;
    const id = ++seq.current;
    const controller = request.current = new AbortController();
    setSaved(false);
    setData(null);
    setError(null);
    read(controller.signal).then(result => {
      if (id === seq.current && !controller.signal.aborted) setData(result);
    }).catch(e => { if (id === seq.current && !controller.signal.aborted) setError(e); });
    return () => controller.abort();
  }, [open, retry]);
  const config = data?.config;
  function update(patch) {
    if (lock.current) return;
    seq.current++;
    request.current?.abort();
    setSaved(false);
    setData({ ...data, config: { ...config, ...patch } });
  }
  async function save() {
    if (lock.current || !config) return;
    lock.current = true;
    const id = ++seq.current;
    const controller = request.current = new AbortController();
    const signal = () => AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      let result;
      let recovered = false;
      try {
        result = await requestDafeiyu(api + 'behaviors', config, signal());
      } catch (e) {
        if (id !== seq.current) return;
        if (e.status === 400) { setError(e); return; }
        recovered = true;
        result = await read(signal());
      }
      if (id !== seq.current) return;
      setData(result);
      onApplied(result.config.auto_sync);
      const canonical = value => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
        ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
      if (recovered && canonical(result.config) !== canonical(config)) {
        setError({ unknown: true, checked: true });
      } else setSaved(recovered ? '已重新核对，行为已保存' : '行为已保存');
    } catch (e) {
      if (id === seq.current) setError({ unknown: true, cause: e });
    } finally {
      if (id === seq.current) { lock.current = false; setSaving(false); }
    }
  }
  return { data, config, error, saving, saved, save, update, reload: () => setRetry(n => n + 1) };
}

function RoomSettings({ onClose, refresh, invoke, quickButtons, behaviors, devMode }) {
  const { data, config, error, saving, saved, save, update, reload } = behaviors;
  function section(rule) {
    const key = rule ? 'auto_rules' : 'quick_actions', rows = config[key];
    function add() {
      const id = crypto.randomUUID();
      update({ [key]: [...rows, rule ? { id, name: '午后休息', trigger: 'time_range', enabled: true,
        start_hhmm: '13:00', end_hhmm: '14:00', node_id: data.destinations[0]?.id } : { id, label: '新动作', action: 'pet' }] });
    }
    return <>
      <header><h3>{rule ? '自动规则' : '快捷按钮'} · {rows.length} / 20</h3>
        <button disabled={rows.length >= 20} onClick={add}>{rule ? '新增自动规则' : '新增快捷按钮'}</button></header>
      <p>{rule ? '按北京时间执行。同一触发条件下按列表顺序采用首条匹配规则，不同任务按运行优先级执行。' : '主会话指令只在点击快捷按钮时发送。'}</p>
      {rows.map(row => <BehaviorRow key={row.id} row={row} rule={rule} data={data}
        edit={patch => update({ [key]: rows.map(r => r === row ? { ...r, ...patch } : r) })}
        remove={() => update({ [key]: rows.filter(r => r !== row) })}/>)}
    </>;
  }
  return <GlassDialog title="小屋设置" onClose={onClose} className="vz-room-settings">
    <header><h2>小屋设置</h2><button onClick={onClose} aria-label="关闭小屋设置">×</button></header>
    <div className="vz-settings-content">
    <div className="vz-actions">
      <button onClick={refresh}>刷新房间</button>
      <a href={roomPath + '?mode=wallpaper' + (devMode ? '' : '&dev=0')} target="_blank" rel="noopener">纯净壁纸窗口</a>
      <a href={'/api/dafeiyu/' + api + 'wallpaper/export'} download="dafeiyu-wallpaper-engine.zip">导出 Wallpaper 壁纸包</a>
      <a href={roomPath + (devMode ? '' : '?dev=0')} target="_blank" rel="noopener">新窗口打开</a>
    </div>
    <h3>房间互动</h3>
    <div className="vz-actions">
      {Object.entries({ journal: '手账本', motionBtn: '切换动静', edit: '编辑热区', studio: '小屋工坊',
        climate: '切换天气', light: '开关台灯', sound: '切换声音' }).map(([id, label]) =>
          <button key={id} data-room-fixed={id} onClick={() => invoke(id)}>{label}</button>)}
      {quickButtons.map(({ id, label }) => <button key={'quick:' + id} data-quick={id}
        onClick={() => invoke(id, true)}>{label}</button>)}
    </div>
    {config && <fieldset disabled={saving}>
      <label><input type="checkbox" checked={config.auto_sync} onChange={() => update({ auto_sync: !config.auto_sync })}/> 自动同步</label>
      {section(false)}{section(true)}
    </fieldset>}
    </div>
    <footer>
      {error && <InlineAlert source="小屋行为" rawError={error.cause || error}
        message={error.checked ? '已重新读取，当前配置与提交内容不同，请核对。' : error.unknown ? '保存结果待核对，请重新读取。'
          : config ? '保存失败，请核对按钮名称、时间和目标节点。' : '暂时无法读取小屋设置。'}
        onRetry={config && !error.unknown ? save : reload}/>}
      {saved && <span role="status">{saved}</span>}
      {config && <button onClick={save} disabled={saving || (error?.unknown && !error.checked)}>{saving ? '保存中…' : '保存并立即生效'}</button>}
    </footer>
  </GlassDialog>;
}

function useCompanion(sessionId, companion, setCompanion) {
  const pending = companion?.request;
  const [text, setText] = useState(pending?.text || '');
  const [phase, setPhase] = useState(pending ? 'checking' : 'idle');
  const [chatError, setChatError] = useState(null);
  const active = useRef(null);
  const timer = useRef(null);
  const busy = ['sending', 'checking', 'queued'].includes(phase);
  async function submit(request, check) {
    if (active.current) return;
    const controller = active.current = new AbortController();
    setChatError(null);
    setPhase(check ? 'checking' : 'sending');
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]);
      const result = check
        ? await requestDafeiyu('soul-chat?request_id=' + encodeURIComponent(request.request_id), undefined, signal)
        : await requestDafeiyu('soul-chat', request, signal);
      if (controller.signal.aborted) return;
      if (result.session_id !== sessionId) {
        setCompanion(null);
        setPhase('idle');
        setChatError(Object.assign(Error('主会话已切换'), { status: 409 }));
        return;
      }
      if (result.request_id !== request.request_id) throw Error('回执不匹配');
      if (result.queued) {
        setPhase('queued');
        timer.current = setTimeout(() => submit(request, true), 1500);
      } else if (result.reply) {
        setCompanion({ reply: result.reply, fast: result.fast_path });
        setText('');
        setPhase('idle');
        window.dispatchEvent(new Event('dafeiyu:soul-session-updated'));
      } else {
        setPhase('unknown');
        setChatError(Error('暂无回执'));
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err.status === 409) { setCompanion(null); setPhase('idle'); }
      else if (!check && err.status === 400) { setCompanion(null); setPhase('idle'); }
      else if (!check) {
        setPhase('checking');
        timer.current = setTimeout(() => submit(request, true), 0);
        return;
      } else setPhase('unknown');
      setChatError(err);
    } finally {
      if (active.current === controller) active.current = null;
    }
  }
  useEffect(() => {
    if (pending) submit(pending, true);
    return () => {
      clearTimeout(timer.current);
      active.current?.abort();
      active.current = null;
    };
  }, [sessionId]);
  function send(e) {
    e.preventDefault();
    if (busy || active.current || !text.trim()) return;
    if (pending?.expected_session_id && pending.expected_session_id !== sessionId) {
      setCompanion(null);
      setPhase('idle');
      setChatError(Object.assign(Error('主会话已切换'), { status: 409 }));
      return;
    }
    const request = pending || { text: text.trim(), request_id: 'room-' + crypto.randomUUID(), source: 'room', expected_session_id: sessionId };
    setCompanion({ request });
    submit(request, false);
  }
  return { text, setText, send, busy, pending, phase, chatError, check: () => submit(pending, true) };
}

export function RoomStage({ panel, setPanel, onChat, onKey, devMode, roomLayer, sessionId, companion, setCompanion }) {
  const frame = useRef(null);
  const [revision, reload] = useState(0);
  const [status, setStatus] = useState(null);
  const [frameError, setFrameError] = useState(null);
  const [statusError, setStatusError] = useState(null);
  const [editing, setEditing] = useState(false);
  const [doc, setDoc] = useState(null);
  const settings = panel === 'settings';
  const close = () => setPanel(null);
  const post = (type, extra) => frame.current?.contentWindow?.postMessage({ type, ...extra }, location.origin);
  const behaviors = useBehaviors(settings, auto_sync => {
    setStatus(old => ({ ...old, auto_sync }));
    post('dafeiyu-room-refresh');
  });
  const { text, setText, send, busy, pending, phase, chatError, check } = useCompanion(sessionId, companion, setCompanion);
  const reply = companion?.reply;
  useEffect(() => {
    if (doc) post('dafeiyu-room-mode', { devMode });
  }, [doc, devMode]);
  useEffect(() => {
    const abort = new AbortController();
    let seq = 0;
    const poll = async () => {
      if (document.hidden) return;
      const id = ++seq;
      try {
        const next = await requestDafeiyu(api + 'status', undefined, abort.signal);
        if (id === seq && !abort.signal.aborted) { setStatus(next); setStatusError(null); }
      } catch (e) { if (id === seq && !abort.signal.aborted) setStatusError(e); }
    };
    function receive(e) {
      if (e.origin !== location.origin || e.source !== frame.current?.contentWindow) return;
      if (e.data?.type === 'dafeiyu-room-layer') setEditing(e.data.open === true);
      if (e.data?.type !== 'dafeiyu-room-status') return;
      seq++;
      setStatus(e.data);
      setStatusError(null);
    }
    window.addEventListener('message', receive);
    poll();
    const timer = setInterval(poll, 2500);
    return () => { clearInterval(timer); abort.abort(); window.removeEventListener('message', receive); };
  }, [revision]);
  useEffect(() => {
    if (!doc) return;
    const hasLayer = () => !!doc.querySelector('#drawer:not([hidden]), #pet:not([hidden])');
    roomLayer.current = () => {
      if (!hasLayer()) return false;
      post('dafeiyu-room-close');
      return true;
    };
    const key = e => {
      if (isComposingKey(e) || (e.key === 'Escape' && hasLayer())) return;
      onKey(e, doc);
    };
    doc.addEventListener('keydown', key, true);
    return () => { roomLayer.current = null; doc.removeEventListener('keydown', key, true); };
  }, [doc, onKey, roomLayer]);
  const refresh = () => { close(); setDoc(null); setEditing(false); reload(n => n + 1); };
  function invoke(id, quick = false) {
    const target = quick ? doc?.querySelector('[data-quick="' + CSS.escape(id) + '"]') : doc?.getElementById(id);
    if (!target) return;
    close();
    frame.current.focus();
    target.click();
  }
  return <section className="vz-room">
    <iframe ref={frame} key={revision} src={roomPath} title="大肥鱼的家 · 单间卧室" allow="fullscreen 'self'"
      onLoad={e => {
        const next = e.currentTarget.contentDocument;
        if (!next?.querySelector('#stage')) { setDoc(null); setFrameError(new Error('小屋画面未加载')); return; }
        setFrameError(null);
        next.documentElement.dataset.vizorRoom = 'on';
        setDoc(next);
      }}/>
    {!editing && <>
      <button className="vz-room-trigger" onClick={() => setPanel('settings')} aria-expanded={settings}>
        <small data-room-status="1">{status?.label || '在家'} · {status?.auto_sync ? '同步中' : '手动'}</small> 小屋设置
      </button>
      {(frameError || statusError) && <div className="vz-room-alert"><InlineAlert source={frameError ? '小屋画面' : '小屋状态'}
        rawError={frameError || statusError} message={frameError ? '小屋画面未加载，请刷新重试。' : '暂时无法读取小屋状态。'} onRetry={refresh}/></div>}
      {!settings && <div className="vz-companion">
        {panel !== 'companion' ? <button onClick={() => setPanel('companion')}>💬 和大肥鱼聊一句</button> : <>
          {chatError && <InlineAlert source="小屋伴聊" rawError={chatError}
            message={chatError.status === 409 ? '主会话已切换，请重新核对后再发送。' : pending ? '回复待核对，可按原请求重新查询。' : '没能提交，请核对消息。'}
            onRetry={pending ? check : undefined}/>}
          {reply && <div className="vz-reply" role="status"><span>{reply}</span><button onClick={onChat}>继续深聊 →</button></div>}
          <form onSubmit={send}>
            <input autoFocus aria-label="和大肥鱼聊一句" placeholder="想和她说点什么？" maxLength={4000}
              disabled={busy} readOnly={!!pending} value={text}
              onKeyDown={e => { if (isComposingKey(e) && e.key === 'Enter') e.preventDefault(); }} onChange={e => setText(e.target.value)}/>
            <button disabled={busy || !text.trim()}>{phase === 'queued' ? '排队中…' : phase === 'checking' ? '核对中…' : busy ? '等她回复…' : pending ? '按原请求重试' : '发送'}</button>
            <button type="button" aria-label="收起伴聊" onClick={close}>×</button>
          </form>
        </>}
      </div>}
    </>}
    {settings && <RoomSettings onClose={close} refresh={refresh} invoke={invoke} devMode={devMode}
      quickButtons={Array.from(doc?.querySelectorAll('#quickActions [data-quick]') || [], btn => ({ id: btn.dataset.quick, label: btn.textContent }))}
      behaviors={behaviors}/>}
  </section>;
}
