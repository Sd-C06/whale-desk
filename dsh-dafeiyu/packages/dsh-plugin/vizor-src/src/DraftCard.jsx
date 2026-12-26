import React from 'react';
import { requestDafeiyu } from './config';
import { InlineAlert, useDevMode } from './devMode';
import { cleanChatDisplayName, safeClientError } from './agendaHelpers';

export const DRAFT_CHANNELS = { qq: 'QQ', wechat: '微信', clawbot: '绑定微信' };
export const PROACTIVE_KINDS = { morning: '晨报', evening: '晚间复盘', followup: '待办提醒' };
export const DELIVERY_ERRORS = {
  failed: '发送失败，请检查投递记录。',
  expired: '投递已过期。',
  unknown: '投递结果待核对，请先查看回执。',
};

export function DraftCard({ item, busy, act, edit, setEdit }) {
  const [devMode] = useDevMode();
  const { draft_id: id, body, delivery, platform, status } = item;
  const value = status !== 'queued' && edit?.version === item.updated_at ? edit.body : body;
  const dirty = value !== body;
  const queued = status === 'queued';
  const step = delivery?.owner_read_at
    ? 4
    : delivery?.status === 'platform_accepted'
      ? 3
      : queued
        ? 2
        : status === 'copied'
          ? 1
          : 0;
  const disabled = busy || !value.trim();
  const channelLabel = DRAFT_CHANNELS[platform] || (devMode ? platform : '受控渠道');
  const titleText = item.conversation_title
    ? cleanChatDisplayName(
        {
          display_name: item.conversation_title,
          conversation_id: item.conversation_id,
          scope_key: item.scope_key,
          platform,
        },
        devMode,
      )
    : channelLabel || '受控拟稿';

  function apply(action) {
    act(async signal => {
      const post = (key, patch) => requestDafeiyu('drafts', { draft_id: id, action: key, ...patch }, signal);
      const normalized = value.trim();
      if (action === 'copy') {
        if (!navigator.clipboard?.writeText) throw safeClientError('当前环境无法访问剪贴板');
        await navigator.clipboard.writeText(normalized);
      }
      const data = await post(
        action,
        action === 'send_clawbot' || action === 'copy'
          ? { body: normalized, expected_updated_at: item.updated_at }
          : action === 'update'
            ? { body: normalized }
            : {},
      );
      setEdit(null);
      return { drafts: data.drafts };
    });
  }

  return (
    <article data-draft-id={id}>
      <strong>
        <small>{channelLabel}</small>
        {titleText}
      </strong>
      <div className="vz-progress">
        {['草稿', '已复制', '已入队', '平台已收', '主人已读'].map((name, i) =>
          i === 1 && platform === 'clawbot' && status !== 'copied' ? null : (
            <span key={i} aria-current={i === step ? 'step' : undefined}>
              {name}
            </span>
          ),
        )}
      </div>
      <textarea
        rows={2}
        data-draft-body={id}
        aria-label="拟稿正文"
        disabled={busy || queued}
        onChange={e => setEdit(e.target.value)}
        value={value}
      />
      {DELIVERY_ERRORS[delivery?.status] && (
        <InlineAlert
          source="拟稿投递"
          message={DELIVERY_ERRORS[delivery.status]}
          rawError={delivery.last_error_code || delivery.status}
        />
      )}
      {delivery?.status === 'waiting_context' && <p>等待微信上下文</p>}
      {!queued && (
        <div className="vz-actions">
          <button type="button" disabled={disabled || !dirty} onClick={() => apply('update')}>
            保存修改
          </button>
          <button type="button" disabled={disabled} onClick={() => apply('copy')}>
            复制正文并标记已复制
          </button>
          {platform === 'clawbot' && (
            <button type="button" disabled={disabled} onClick={() => apply('send_clawbot')}>
              确认发到绑定微信
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => apply('discard')}>
            作废
          </button>
        </div>
      )}
    </article>
  );
}
