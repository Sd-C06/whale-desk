import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { requestDafeiyu } from './config';
import { InlineAlert } from './devMode';
import { DraftCard, PROACTIVE_KINDS as kinds } from './DraftCard';

export function ChatTray({ paused, initialExpanded, onExpand, onWorks, fill }) {
  const tray = useRef(null);
  const [edits, setEdits] = useState({});
  const seq = useRef(0);
  const pending = useRef(null);
  const action = useRef(null);
  const [data, setData] = useState({ cards: [], drafts: [], loaded: false });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const count = data.cards.length + data.drafts.length;
  const expand = count > 0 && initialExpanded;
  const refresh = useCallback(async () => {
    if (document.hidden || action.current) return;
    const id = ++seq.current;
    pending.current?.abort();
    const controller = pending.current = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    const [cards, drafts] = await Promise.allSettled([
      requestDafeiyu('proactive/cards', undefined, signal),
      requestDafeiyu('drafts?status=active', undefined, signal),
    ]);
    if (id !== seq.current) return;
    setData(old => ({
      loaded: true,
      cards: cards.value?.enabled === false ? [] : cards.value?.active ?? old.cards,
      drafts: drafts.value?.drafts ?? old.drafts,
    }));
    setError(old => old?.action ? old : cards.reason || drafts.reason || null);
  }, []);
  useEffect(() => {
    if (paused) return;
    refresh();
    const timer = setInterval(refresh, 15000);
    window.addEventListener('dafeiyu:soul-session-updated', refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener('dafeiyu:soul-session-updated', refresh);
      seq.current++;
      pending.current?.abort();
      action.current?.abort();
      action.current = null;
      setBusy(false);
    };
  }, [refresh, paused]);

  useLayoutEffect(() => {
    const el = tray.current;
    if (!el) return;
    el.inert = !!paused;
    const frame = el.closest('[data-dafeiyu-soul-frame]');
    if (!frame) return;
    if (paused) { frame.style.removeProperty('--vz-tray'); return; }
    const resize = () => frame.style.setProperty('--vz-tray', (el.offsetHeight + 6) + 'px');
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    resize();
    return () => { observer.disconnect(); frame.style.removeProperty('--vz-tray'); };
  }, [count, expand, error, paused]);

  async function act(run) {
    if (action.current) return;
    pending.current?.abort();
    const id = ++seq.current;
    const controller = action.current = new AbortController();
    setBusy(true); setError(null);
    try {
      const patch = await run(controller.signal);
      if (seq.current === id) {
        setData(old => ({ ...old, ...patch }));
        window.dispatchEvent(new Event('dafeiyu:soul-session-updated'));
      }
    } catch (err) {
      if (seq.current === id) {
        if (err.status === 409) setData(old => ({ ...old, drafts: [] }));
        setError({ action: true, cause: err });
      }
    } finally {
      if (action.current === controller) action.current = null;
      if (seq.current === id) { setBusy(false); refresh(); }
    }
  }
  function cardAction(card_id, action) {
    act(async signal => {
      const result = await requestDafeiyu('proactive/action', { card_id, action }, signal);
      return { cards: result.enabled === false ? [] : result.active };
    });
  }
  useEffect(() => {
    if (!count && initialExpanded && data.loaded && !busy && !error) onExpand(false);
  }, [count, initialExpanded, busy, data.loaded, onExpand, error]);
  if (!count && !error) return null;
  const alert = error && <InlineAlert source="待你处理" rawError={error.action ? error.cause : error}
    message={error.cause?.status === 409 ? '草稿已变更，请核对最新正文后重新确认。'
      : error.action ? '操作没有完成，请核对最新状态。' : '暂时无法刷新提醒与拟稿。'}
    onRetry={() => { setError(null); refresh(); }} onDismiss={() => setError(null)}/>;
  if (!count) return <div ref={tray} className="vz-tray-error" hidden={paused}>{alert}</div>;
  return <section className="vz-glass vz-tray" ref={tray} aria-label="待你处理" hidden={paused}>
    {!!count && <button className="vz-tray-toggle" aria-expanded={expand} onClick={() => onExpand(!expand)}>
      待你处理 · {count}<span>{data.cards.length} 条提醒　{data.drafts.length} 份拟稿　{expand ? '⌃' : '⌄'}</span>
    </button>}
    {alert}
    {expand && <div className="vz-tray-items">
      {data.cards.map(c => <article key={c.card_id} data-proactive-card-id={c.card_id}>
        <details><summary><small>{kinds[c.kind] || '主动提醒'}</small>{c.title}</summary><p>{c.body}</p></details>
        <div className="vz-actions">
          <button onClick={onWorks}>查看待办</button>
          <button onClick={() => fill('关于「' + c.title + '」，我们一起理一下重点和下一步安排。' + c.body.slice(0, 200))}>和她聊聊这件事</button>
          <button disabled={busy} onClick={() => cardAction(c.card_id, 'snooze')}>稍后再看</button>
          <button disabled={busy} onClick={() => cardAction(c.card_id, 'dismiss')}>收起</button>
        </div>
      </article>)}
      {data.drafts.map(d => <DraftCard key={d.draft_id} item={d} act={act} busy={busy} edit={edits[d.draft_id]}
        setEdit={body => setEdits(old => ({ ...old, [d.draft_id]: body == null ? null : { version: d.updated_at, body } }))}/>)}
    </div>}
  </section>;
}
