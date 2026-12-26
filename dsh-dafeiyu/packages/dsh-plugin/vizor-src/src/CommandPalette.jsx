import { isComposingKey } from '../../room-assets/keyboard.js';
import React, { useLayoutEffect, useRef, useState } from 'react';
import { ALLOW_DEV_MODE } from './devMode';
import { MODULES } from './graph';
import { GlassDialog } from './DevDrawer';

const aliases = {
  works: 'shoujianyudaiban sjydb daiban richeng tongzhi chongtu todo calendar',
  methods: 'renmaiyupindao rmypd mingce caiji contacts',
  ideas: 'rengeyuriji rgyrj jiyi shouzhang history memory diary',
  agents: 'shoujiyuxingdong sjyxd shouji huodong phone',
  concepts: 'nengliyukuozhan nlykz chajian jineng plugins',
  drafts: 'pianhaoyuxitong phyxt shezhi settings preferences',
};
const normalize = text => text.toLocaleLowerCase().replace(/\s+/g, '');

export function CommandPalette({ onClose, execute, rows, devMode, preferences }) {
  const [query, setQuery] = useState('');
  const [index, select] = useState(0);
  const list = useRef(null);
  const groups = [
    ['主舞台', [
      ['workspace', '空间总览', 'kongjianzonglan kjzl workspace home'],
      ['chat', '对话流', 'duihualiu dhl chat'],
      ['room', '2K 动态小屋', 'dongtaixiaowu xw woshi room bedroom'],
    ]],
    ['功能域', MODULES.map(m => ['module:' + m.id, m.title, m.en + ' ' + aliases[m.id]])],
    ['直达子视图', [
      ['module:works:triage', '待你处理（冲突与提醒）', 'dainichuli chongtu triage inbox'],
      ['module:works:todos', '待办清单', 'daibanqingdan todos tasks'],
      ['module:works:matters', '今日日程与活动', 'jinriricheng huodong matters calendar'],
      ['module:works:notices', '桌面通知', 'zhuomiantongzhi notices alerts'],
      ['module:methods:qq', 'QQ 频道与策略', 'qqpindao qq channels'],
      ['module:methods:wechat', '微信频道与策略', 'weixinpindao wechat channels'],
      ['module:methods:discoveries', '待处理新发现会话', 'xinfaxian discoveries'],
      ['module:methods:trash', '会话垃圾桶', 'lajitong trash blacklist'],
      ['module:methods:health', '采集断档与主题域', 'duandang zhutiyu gaps topics'],
      ['module:methods:roster', '人员名册', 'renyuanmingce mingce roster contacts'],
      ['module:ideas:persona', '大肥鱼人格与节律', 'renge maodian persona rhythm'],
      ['module:ideas:diary', '每日手账本', 'meirishouzhang riji diary'],
      ['module:ideas:memory', '活体记忆与引擎插槽', 'huotijiyi memory living'],
      ['module:concepts:senses', '五感与外部插件扩展', 'wugan senses extensions'],
      ['module:drafts:models', '模型与路由设置', 'moxing luyou models provider'],
      ['module:drafts:owner', '主人身份（我是谁）', 'zhurenshenfen woshishui owner identity'],
      ['module:drafts:urgent', '要紧信息提醒规则', 'yaojin tixing urgent alerts'],
      ['module:drafts:capture', '采集与预算设置', 'caiji yusuan capture budget'],
      ['module:drafts:soul', 'Soul 对话与工具配置', 'soul duihua gongju proactive'],
      ['module:drafts:space', '空间与外观偏好', 'kongjian waiguan space appearance'],
      ['module:drafts:system', '后台服务与用量', 'houtaifuwu yongliang services usage'],
      ['module:agents:notifications', '备用机系统通知', 'beiyongji tongzhi notifications'],
      ['module:agents:activities', '备用机画面与活动任务', 'shishihuamian huodongrenwu activities phonepreview'],
    ]],
    ['空间定制', preferences],
    ['最近会话', rows.slice(0, 8).map(row => ['session:' + row.id, row.displayTitle || row.title || '未命名会话', 'session'])],
    ['开发者指令', !ALLOW_DEV_MODE ? [] : devMode ? [
      ['dev', '打开开发者诊断抽屉', 'kaifazhe zhenduan dev debug'],
      ['toggleDev', '切换纯净预览', 'chunjingyulan clean preview'],
      ['replay', '重播启动动画', 'chongbo qidongdonghua replay'],
      ['native', '切回 DSH 原生视图', 'yuanshengshitu native'],
    ] : [['toggleDev', '开启开发者与诊断模式', 'kaifazhe zhenduan dev debug']]],
  ];
  const commands = groups.flatMap(([group, items]) => items.map(([action, title, keys]) => ({ group, action, title, keys })))
    .filter(c => normalize([c.title, c.keys, c.group].join(' ')).includes(normalize(query)));
  // 'shouji' is an exact alias for 手机, and also the beginning of 收件.
  const exact = c => c.keys.toLowerCase().split(' ').includes(normalize(query));
  if (query.trim()) commands.sort((a, b) => Number(exact(b)) - Number(exact(a)));
  const current = Math.min(index, commands.length - 1);
  useLayoutEffect(() => {
    list.current.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [current, query]);
  function keydown(e) {
    if (isComposingKey(e) || !commands.length) return;
    if (e.key === 'Enter') execute(commands[current].action);
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      select((current + (e.key === 'ArrowUp' ? -1 : 1) + commands.length) % commands.length);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }
  return <GlassDialog title="快速跳转与指令" onClose={onClose} className="vz-palette">
    <header><input type="search" placeholder="搜索功能、指令或最近会话…" aria-label="搜索指令"
      role="combobox" aria-controls="vz-commands" aria-expanded="true" aria-activedescendant={current >= 0 ? 'vz-cmd-' + current : undefined}
      value={query} onChange={e => { setQuery(e.target.value); select(0); }} onKeyDown={keydown}/>
      <button onClick={onClose} aria-label="关闭指令">Esc</button></header>
    <div ref={list} id="vz-commands" role="listbox">
      {!commands.length && <p>没有匹配的指令</p>}
      {commands.map(({ group, action, title }, i) => <React.Fragment key={action}>
        {commands[i - 1]?.group !== group && <h3>{group}</h3>}
        <button id={'vz-cmd-' + i} role="option" tabIndex={-1} aria-selected={current === i}
          onPointerMove={() => select(i)} onMouseDown={e => e.preventDefault()} onClick={() => execute(action)}>
          {title}{current === i && <span aria-hidden="true">↵</span>}
        </button>
      </React.Fragment>)}
    </div>
    <footer>↑ ↓ 选择　 Enter 执行　 Esc 返回</footer>
  </GlassDialog>;
}
