// Scope every lookup to the owning hero frame, even when an embedded editor precedes ours.
export function ownComposer(root) {
  const frame = root?.closest('[data-conversation-content]');
  return Array.from(frame?.querySelectorAll('[data-composer-seat]') || [])
    .find(seat => seat.closest('[data-conversation-content]') === frame);
}

function messageEditor(seat, frame) {
  if (!seat) return null;
  const candidates = [...seat.querySelectorAll('textarea, [contenteditable="true"], input[type="text"]')]
    .filter(el => el.closest('[data-conversation-content]') === frame &&
      !el.closest('[type="search"],[role="search"],[role="searchbox"],[role="menu"],[role="listbox"],[role="dialog"],[data-composer-chip],[data-composer-aux],[inert],[hidden]') &&
      !/搜索|搜索框|search|filter|筛选/i.test([el.placeholder, el.name, el.getAttribute('aria-label')].join(' ')) &&
      !el.disabled && !el.readOnly && el.getAttribute('aria-disabled') !== 'true' && el.getClientRects().length);
  const direct = candidates.find(el => el.matches('[data-composer-input],[data-lexical-editor="true"],[data-message-editor]'));
  const scoped = candidates.find(el => el.matches('textarea,[contenteditable="true"]') &&
    el.closest('[data-composer-input],[data-lexical-editor="true"],[data-message-editor]'));
  const fallback = candidates.filter(el => el.matches('textarea,[contenteditable="true"][role="textbox"]'));
  return direct || scoped || (fallback.length === 1 ? fallback[0] : null);
}

async function insert(editor, text) {
  if (!editor) return false;
  editor.focus({ preventScroll: true });
  const rich = editor.isContentEditable;
  const read = () => rich ? editor.textContent : editor.value;
  const original = read();
  const addition = (original.trim() ? ' ' : '') + text;
  const next = original + addition;
  if (rich) {
    const selection = window.getSelection();
    selection.selectAllChildren(editor);
    selection.collapseToEnd();
    document.execCommand('insertText', false, addition);
  } else {
    const proto = editor instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(editor, next);
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: addition }));
    editor.setSelectionRange(next.length, next.length);
  }
  const matches = () => editor.isConnected && read().replace(/\u00a0/g, ' ') === next.replace(/\u00a0/g, ' ');
  const applied = matches();
  await Promise.resolve();
  return applied && matches();
}

export async function fillComposer(root, text) {
  const frame = root?.closest('[data-dafeiyu-soul-frame="on"]');
  if (!frame || !root.isConnected) return { ok: false };
  const editor = messageEditor(ownComposer(root), frame);
  if (await insert(editor, text).catch(() => false)) return { ok: true };
  try {
    await navigator.clipboard.writeText(text);
    return { ok: false, message: '已复制话题，可粘贴到对话框。' };
  } catch {
    return { ok: false, message: '未能写入对话框，请手动复制话题。' };
  }
}
