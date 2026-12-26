import { useDevMode, humanizeError } from './devMode';
import React, { useState } from 'react';

export function Analysis({ node, graph, onGo, onAction, onClose, onDelete, currentSessionId }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [devMode] = useDevMode();
  const rows = (node.details || []).filter(
    ([key, v]) => (devMode || !['包名', '技能标识', '会话编号', '工作目录'].includes(key)) && v !== undefined && v !== null && v !== '',
  );
  const related = (node.skillPairing?.names || [])
    .map(name => graph?.nodes.find(n => n.originalName === name))
    .filter(Boolean);
  const session = node.action?.startsWith('session:');
  const current = session && node.action.slice(8) === String(currentSessionId);
  const remove = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await onDelete(node);
    } catch (e) {
      setError(humanizeError(e));
      setBusy(false);
    }
  };
  return (
    <section className="vizor-detail glass vz-analysis-full" data-vizor-analysis={node.id}>
      <header>
        <span>
          {node.title}
          {node.tag && <i className="vizor-detail-tag">{node.tag}</i>}
        </span>
        <button onClick={onClose} aria-label="关闭详情" disabled={busy}>
          ×
        </button>
      </header>
      <div className="vz-analysis-body">
        {node.originalName ? (
          <>
            <section className="vizor-skill-purpose">
              <h3>用途与适用场景</h3>
              <p>{node.body}</p>
            </section>
            <section className="vizor-skill-counter" aria-label="技能调用次数">
              <div>
                <span>调用次数</span>
                <strong>
                  —<small>次</small>
                </strong>
              </div>
              <p>
                暂无统计
                <small>当前技能接口未提供调用记录；查看详情不计为调用。</small>
              </p>
            </section>
            <section className="vizor-skill-related">
              <h3>
                建议搭配使用 <small>{related.length} 项</small>
              </h3>
              <p>{node.skillPairing?.reason || '暂无搭配建议。'}</p>
              <div>
                {related.map(n => (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => onGo(n.id)}
                    title={devMode ? n.originalName : undefined}
                  >
                    <span>
                      {n.title}
                      <b aria-hidden="true">↗</b>
                    </span>
                    <small>{n.body}</small>
                  </button>
                ))}
              </div>
              <small className="vizor-skill-note">按用途推荐，可按任务选择组合；点击仅查看详情，不自动调用技能。</small>
            </section>
          </>
        ) : session ? (
          <section className="vizor-skill-purpose" data-session-detail="1">
            <h3>{current ? '当前大肥鱼 Soul 主会话' : 'DSH 历史工作区会话'}</h3>
            <p>
              {current
                ? '这是大肥鱼正在使用的主对话会话，与 2K 小屋、主动提醒和微信 ClawBot 共享连续记忆与待办上下文。'
                : '这是保存在 DeepSeek Harness 中的独立工作会话；切换过去会保留原生工作界面，不注入大肥鱼 Soul 人格或工具，随时可从左栏回到大肥鱼。'}
            </p>
            {node.summary && <p className="vz-session-summary">{node.summary}</p>}
          </section>
        ) : (
          <p>{node.body || '打开原生功能面板，保留全部配置和扩展能力。'}</p>
        )}
        {devMode && node.originalName && (
          <details className="vizor-skill-original">
            <summary>查看英文标识与原始说明</summary>
            <code>{node.originalName}</code>
            <p>{node.originalDescription || '未提供原始说明。'}</p>
            {node.originalWhen && <p>{node.originalWhen}</p>}
          </details>
        )}
        {rows.length > 0 && (
          <dl className="vizor-detail-list">
            {rows.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{String(v)}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      <footer className="vz-analysis-foot">
        <button className="vizor-primary" onClick={() => onAction(node)} disabled={busy}>
          {current ? '进入当前对话' : node.actionLabel || '打开 ' + node.title} →
        </button>
        {session && onDelete && (
          <div className="vizor-memory-delete">
            {confirm ? (
              <>
                <p>确定删除「{node.title}」的会话记录？此操作不可撤销，不删除工作区文件。</p>
                <div>
                  <button disabled={busy} onClick={() => setConfirm(false)}>
                    取消
                  </button>
                  <button className="vizor-danger" disabled={busy} onClick={remove}>
                    {busy ? '正在删除…' : '确认删除'}
                  </button>
                </div>
              </>
            ) : (
              <button
                className="vizor-danger"
                disabled={current}
                title={current ? '请先切换到其他会话再删除' : ''}
                onClick={() => setConfirm(true)}
              >
                删除会话
              </button>
            )}
            {current && <small>当前会话受保护，请先切换到其他会话。</small>}
            {error && <p role="alert">{error}</p>}
          </div>
        )}
      </footer>
    </section>
  );
}
