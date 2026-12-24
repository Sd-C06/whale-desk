// 只描述原生状态，不阻挡控件，也不改变会话恢复流程。
export function getStartupStatus({workspaces,sessions,sessionId,workspaceReady}) {
  const wp=workspaces?.phase, sp=sessions?.phase;
  if(wp==='error'||wp==='failed')return '工作区清单加载失败，请使用原生工作区入口重试';
  if(sp==='error'||sp==='failed')return '会话清单加载失败，请使用原生会话入口重试';
  if(wp!==undefined&&wp!=='ready')return '正在加载工作区清单…';
  if(sp!==undefined&&sp!=='ready')return '正在加载会话清单…';
  if(sessionId!=null)return workspaceReady?'':'正在关联当前会话的工作目录…';
  if(wp==='ready'&&!workspaces.items?.length)return '请选择工作区';
  return '正在连接会话…';
}
