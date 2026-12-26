import React, { useEffect, useState } from 'react';
import { GlassDialog } from './DevDrawer';
import { requestDafeiyu } from './config';
import { InlineAlert } from './devMode';

const setSilk = state => window.dispatchEvent(new CustomEvent('vizor-silk-state', { detail: { state } }));
function VoicePreview({ devMode, onClose }) {
  useEffect(() => () => setSilk(null), [devMode]);
  return <section className="vz-glass vz-voice" role="dialog" aria-label="语音通话">
    <header><h3>语音通话 · 路线 A</h3><button aria-label="关闭语音说明" onClick={onClose}>×</button></header>
    <p>路线 A（VAD 打断 + 流式 ASR/TTS 秒回）语音通道接口与光球 4 态联动已就绪，待选定语音服务方案后一键接入。</p>
    <p>当前仅预览光球，不会启用麦克风。</p>
    {devMode && <div className="vz-actions">{['idle','listening','thinking','speaking'].map((state, i) =>
      <button key={state} onClick={() => setSilk(state)}>{['待机','聆听','思考','说话'][i]}</button>)}</div>}
  </section>;
}

export function SpaceTools({ prompts, devMode, voice, toggle, fill }) {
  return <div className="vz-quick">
    <div className="vz-quick-prompts">{prompts.map((text, i) => <button key={i} title={text} onClick={() => fill(text)}>{text}</button>)}</div>
    <button data-vizor-voice-trigger="1" aria-expanded={voice} onClick={toggle}>
      <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true"><path d="M2 8v4m4-8v12m4-15v18m4-14v10m4-7v4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/></svg>语音通话
    </button>
    {voice && <VoicePreview devMode={devMode} onClose={toggle}/>}
  </div>;
}

export function PromptEditor({ prompts, onSave, onClose }) {
  const [values, set] = useState(prompts);
  return <GlassDialog title="编辑快捷提问" onClose={onClose}>
    <header><h2>快捷提问 · {values.length} / 5</h2><button onClick={onClose}>取消</button></header>
    <p>点击词条会填入主对话框，可编辑后再发送。</p>
    {values.map((text, i) => <div className="vz-prompt-row" key={i}>
      <input aria-label={'第 ' + (i + 1) + ' 条提问'} value={text} onChange={e => set(values.map((v, j) => j === i ? e.target.value : v))}/>
      <button onClick={() => set(values.filter((_, j) => j !== i))}>删除</button>
    </div>)}
    <div className="vz-actions">
      <button disabled={values.length >= 5} onClick={() => set([...values, ''])}>添加提问</button>
      <button onClick={() => onSave(values)}>保存提问</button>
    </div>
  </GlassDialog>;
}

export function Diary({ onClose }) {
  const [pages, setPages] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    const abort = new AbortController();
    requestDafeiyu('living-soul?view=diary', undefined, abort.signal)
      .then(data => setPages(data.diaries)).catch(e => { if (!abort.signal.aborted) setError(e); });
    return () => abort.abort();
  }, []);
  return <GlassDialog title="每日手账" onClose={onClose}>
    <header><h2>每日手账</h2><button onClick={onClose}>关闭</button></header>
    {error ? <InlineAlert rawError={error} source="每日手账" message="暂时无法打开手账。"/> :
      pages?.length ? pages.map(page => <article key={page.id}><h3>{page.day}</h3><p>{page.text}</p></article>) :
      <p>{pages ? '还没有手账。' : '正在翻开手账…'}</p>}
  </GlassDialog>;
}
