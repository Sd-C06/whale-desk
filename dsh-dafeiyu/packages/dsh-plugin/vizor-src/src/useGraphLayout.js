import {useEffect,useMemo,useRef,useState} from 'react';
import {MODULES,layoutWorkerSource} from './graph';
const cache=new Map();
// 后台布局返回前的临时坐标：画布据此隐藏散点，避免先画一遍再整片跳位。
const provisional=new WeakSet();
export const isProvisionalLayout=layout=>provisional.has(layout);
const remember=(key,value)=>{cache.set(key,value);if(cache.size>6)cache.delete(cache.keys().next().value)};
export function useGraphLayout(graph){
 const key=JSON.stringify([graph.nodes.map(n=>[n.id,n.kind,n.folder,n.level]),graph.links.map(l=>[l.a,l.b,l.kind])]);
 const payload=useMemo(()=>({nodes:graph.nodes.map(({id,kind,folder,level})=>({id,kind,folder,level})),links:graph.links.map(({a,b,kind})=>({a,b,kind}))}),[key]);
 const worker=useRef(null),sequence=useRef(0),previous=useRef({}),settled=useRef(null);
 const [result,setResult]=useState(null);
 const fallback=useMemo(()=>{const value=Object.fromEntries(payload.nodes.map((n,i)=>{
  if(previous.current[n.id])return [n.id,previous.current[n.id]];
  if(n.kind==='core')return [n.id,[0,0]];
  const m=MODULES.find(m=>m.kind===n.kind||'f:'+m.id===n.id);
  const a=(m?.angle||0)*Math.PI/180+Math.sin(i*2.39996)*.45;
  const radius=n.kind==='folder'?230:300+(i%9)*17;
  return [n.id,[Math.cos(a)*radius,Math.sin(a)*radius*.82]];
 }));if(typeof Worker!=='undefined'&&!Object.keys(previous.current).length)provisional.add(value);return value},[payload]);
 useEffect(()=>{
  let url;
  try{url=URL.createObjectURL(new Blob([layoutWorkerSource()],{type:'text/javascript'}));worker.current=new Worker(url)}catch(error){console.warn('后台布局不可用，使用轻量布局',error)}
  return()=>{worker.current?.terminate();worker.current=null;if(url)URL.revokeObjectURL(url)};
 },[]);
 useEffect(()=>{
  if(cache.has(key))return;
  const w=worker.current;if(!w)return;
  const id=++sequence.current;
  const receive=e=>{if(e.data.id!==id)return;remember(key,e.data.layout);setResult({key,layout:e.data.layout})};
  const fail=()=>console.warn('后台布局失败，保留轻量布局');
  w.addEventListener('message',receive);w.addEventListener('error',fail);
  // 合并恢复工作区期间连续到达的清单更新。
  // 按完整数据恢复自然扇形，不能锁住清单尚未齐全时的汇聚点；画布负责平滑过渡。
  const timer=setTimeout(()=>{try{w.postMessage({id,...payload,fixed:null})}catch{fail()}},120);
  return()=>{clearTimeout(timer);w.removeEventListener('message',receive);w.removeEventListener('error',fail)};
 },[key,payload]);
 const layout=cache.get(key)||(result?.key===key?result.layout:fallback);
 previous.current=layout;
 if(!provisional.has(layout))settled.current=layout;
 return layout;
}
