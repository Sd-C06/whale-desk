import { isComposingKey } from '../../room-assets/keyboard.js';
import React, { useLayoutEffect, useRef } from 'react';
import { clearDiagErrors, useDiagErrors } from './devMode';

export function GlassDialog({ title, onClose, children, className = '' }) {
  const modal = useRef(null);
  useLayoutEffect(() => {
    const el = modal.current;
    const previous = document.activeElement;
    el.querySelector('input,button')?.focus({ preventScroll: true });
    return () => {
      if (previous?.isConnected && (el.contains(document.activeElement) || document.activeElement === document.body))
        requestAnimationFrame(() => {
          // The parent restores the native seat in its layout effect after this modal unmounts.
          if (previous.isConnected && document.activeElement === document.body)
            previous.focus({ preventScroll: true });
        });
    };
  }, []);
  function trap(e) {
    if (isComposingKey(e) || e.key !== 'Tab') return;
    const items = [...modal.current.querySelectorAll('input,textarea,select,button,a[href],summary')]
      .filter(el => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length);
    if (document.activeElement === (e.shiftKey ? items[0] : items.at(-1))) {
      e.preventDefault();
      (e.shiftKey ? items.at(-1) : items[0])?.focus();
    }
  }
  return <div className={'vz-shade ' + className} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <section ref={modal} className="vz-glass vz-modal" role="dialog" aria-modal="true" aria-label={title} onKeyDown={trap}>
      {children}
    </section>
  </div>;
}

export function DevDrawer({ onClose, onClean, replay, native, diagnostics }) {
  const errors = useDiagErrors();
  return <GlassDialog title="开发者与诊断" onClose={onClose}>
    <header><h2>开发者与诊断</h2><button onClick={onClose} aria-label="关闭开发者与诊断">×</button></header>
    <h3>模式预览</h3>
    <button onClick={onClean}>切换到最终纯净预览</button>
    <p>关闭后调试入口和错误详情会隐藏。可从「偏好与系统 → 空间与外观偏好」或 Ctrl+K 重新开启。</p>
    <h3>快捷排障</h3>
    <div className="vz-actions">
      <button title="重播启动动画" onClick={replay}>重播启动动画</button>
      <button onClick={native}>切回 DSH 原生视图</button>
      <button onClick={diagnostics}>打开后台服务与用量</button>
    </div>
    <header><h3>实时接口与错误日志 · {errors.length}</h3><button disabled={!errors.length} onClick={clearDiagErrors}>清空</button></header>
    <p>仅在本次使用期间保留最近 30 条接口错误。</p>
    {!errors.length && <p>暂无错误记录</p>}
    {errors.map((row, i) => <article key={i}><div><time>{new Date(row.at).toLocaleTimeString()}</time> · {row.source}</div>
      <code>{[row.method, row.endpoint, row.code, row.count > 1 && "×" + row.count].filter(Boolean).join(' · ')}</code></article>)}
  </GlassDialog>;
}
