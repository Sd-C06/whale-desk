import React,{useMemo,useState,useEffect,useRef} from 'react';

const norm=v=>String(v??'').toLowerCase();

export function Library({kind,items,error,onClose,onNative}) {
 const [query,setQuery]=useState('');
 const [open,setOpen]=useState(null);
 const input=useRef(null);
 useEffect(()=>{input.current?.focus()},[kind]);
 const isSkill=kind==='skills';
 const title=isSkill?'SKILLS 库':'插件中心';
 const list=Array.isArray(items)?items:null;
 const rows=useMemo(()=>{
  if(!list)return [];
  const q=norm(query).trim();
  const base=list.map((x,i)=>isSkill
   ?{key:'s:'+(x.name||i),name:x.name||'未命名技能',desc:x.description||'',tag:x.groupTitle||x.provider||'',extra:[['何时使用',x.whenToUse],['来源',x.provider],['层级',x.groupTitle||x.level],['模型可调用',x.modelInvocable?'是':'否'],['用户可调用',x.userInvocable?'是':'否']]}
   :{key:'p:'+(x.name||i),name:x.displayName||x.name||'未命名插件',desc:x.description||'此插件暂未提供说明。',tag:x.statusLabel||(x.enabled===false?'已停用':'已启用'),warn:x.status&&x.status!=='normal'&&x.status!=='disabled',extra:[['包名',x.name],['版本',x.version],['作者',x.publisher||'社区作者'],['状态',x.enabled===false?'已停用':'已启用']]});
  return q?base.filter(r=>norm(r.name+' '+r.desc+' '+r.tag).includes(q)):base;
 },[list,query,isSkill]);
 return <div className="vizor-dock-backdrop" onClick={onClose}>
  <section className="vizor-dock-panel vizor-library" role="dialog" aria-modal="true" aria-label={title} onClick={e=>e.stopPropagation()}>
   <header><div><small>{isSkill?'VIZOR / SKILLS':'VIZOR / PLUGINS'}</small><h2>{title}<em>{list?list.length:'—'}</em></h2></div><button onClick={onClose} aria-label="关闭">×</button></header>
   <div className="vizor-library-bar">
    <input ref={input} value={query} onChange={e=>setQuery(e.target.value)} placeholder={isSkill?'搜索技能名称或说明…':'搜索插件名称、说明或作者…'}/>
    <button className="vizor-library-native" onClick={onNative}>原生面板 ↗</button>
   </div>
   <div className="vizor-library-list">
    {!list&&<p className="vizor-library-empty">{error||'正在读取…'}</p>}
    {list&&rows.length===0&&<p className="vizor-library-empty">{query?'没有匹配的结果':(isSkill?'尚未发现技能':'尚未安装社区插件')}</p>}
    {rows.map(r=><article key={r.key} className={'vizor-library-row'+(open===r.key?' open':'')}>
     <button onClick={()=>setOpen(open===r.key?null:r.key)} aria-expanded={open===r.key}>
      <span className="vizor-library-name">{r.name}{r.tag&&<i className={r.warn?'warn':''}>{r.tag}</i>}</span>
      <span className="vizor-library-desc">{r.desc}</span>
     </button>
     {open===r.key&&<dl>{r.extra.filter(([,v])=>v!==undefined&&v!==null&&v!=='').map(([k,v])=><div key={k}><dt>{k}</dt><dd>{String(v)}</dd></div>)}</dl>}
    </article>)}
   </div>
  </section>
 </div>
}
