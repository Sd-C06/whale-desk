import React,{useEffect,useRef,useState} from 'react';
// Stylized geographic silhouettes, drawn locally without tile or model requests.
const LAND=[[-168,70,-140,70,-125,58,-123,45,-105,22,-88,17,-81,25,-80,32,-64,48,-80,60,-110,73,-168,70],[-81,12,-68,10,-48,-4,-35,-10,-44,-24,-53,-34,-68,-55,-75,-40,-80,-10,-81,12],[-53,60,-43,60,-22,76,-42,83,-60,76,-53,60],[-17,36,8,37,32,31,44,12,51,11,40,-12,31,-29,18,-35,10,-20,-3,4,-17,15,-17,36],[-10,36,-10,55,10,60,27,71,60,70,95,77,140,70,179,64,160,51,142,46,130,35,122,24,108,20,104,2,98,7,80,8,72,22,55,26,42,12,32,31,20,40,-10,36],[112,-11,132,-12,146,-20,153,-29,138,-39,115,-33,112,-11],[47,-13,50,-18,47,-26,44,-24,47,-13],[130,31,141,43,145,44,141,35,130,31],[166,-35,178,-38,173,-46,166,-45,166,-35]];
export function GeoGlobe({city}){
 const ref=useRef(null),motion=useRef({angle:0,tilt:22,drag:null,suppressClick:false}),[expanded,setExpanded]=useState(false);
 const pointerDown=e=>{
  if(e.button!==0)return;
  const m=motion.current;m.suppressClick=false;
  m.drag={id:e.pointerId,x:e.clientX,y:e.clientY,angle:m.angle,tilt:m.tilt,moved:false};
  e.currentTarget.setPointerCapture(e.pointerId);e.currentTarget.style.cursor='grabbing';
 };
 const pointerMove=e=>{
  const m=motion.current,d=m.drag;if(!d||d.id!==e.pointerId)return;
  const dx=e.clientX-d.x,dy=e.clientY-d.y;
  if(Math.hypot(dx,dy)>4)d.moved=true;
  if(!d.moved)return;
  const scale=480/Math.max(1,e.currentTarget.getBoundingClientRect().width);
  m.angle=d.angle-dx*scale*.5;m.tilt=Math.max(-75,Math.min(75,d.tilt+dy*scale*.4));
 };
 const pointerEnd=e=>{
  const m=motion.current;if(!m.drag||m.drag.id!==e.pointerId)return;
  m.suppressClick=m.drag.moved;m.drag=null;e.currentTarget.style.cursor='grab';
  if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);
 };
 const lat=Number(city?.latitude),lon=Number(city?.longitude),valid=!!city&&Number.isFinite(lat)&&Number.isFinite(lon);
 useEffect(()=>{
  const canvas=ref.current,ctx=canvas.getContext('2d');if(!ctx)return;
  const dpr=Math.min(window.devicePixelRatio||1,2);canvas.width=480*dpr;canvas.height=250*dpr;ctx.scale(dpr,dpr);
  let frame=0,last=0;const start=performance.now(),reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
  const m=motion.current;m.angle=valid?lon:105;m.tilt=valid?lat:22;m.drag=null;
  function draw(now){frame=requestAnimationFrame(draw);if(document.hidden){last=now;return;}if(now-last<50)return;const dt=last?Math.min((now-last)/1000,.1):0;last=now;
   if(!reduced&&!m.drag)m.angle=(m.angle+dt*6)%360;
   const t=reduced?0:(now-start)/1000,angle=m.angle,tilt=m.tilt,R=94,cx=240,cy=122;
   ctx.clearRect(0,0,480,250);const rad=Math.PI/180;
   function project(lo,la){const a=(lo-angle)*rad,b=la*rad,c=tilt*rad;const x=Math.cos(b)*Math.sin(a),z=Math.cos(b)*Math.cos(a),y=Math.sin(b);return [cx+x*R,cy-(y*Math.cos(c)-z*Math.sin(c))*R,z*Math.cos(c)+y*Math.sin(c)];}
   function line(points,color,width=1){ctx.beginPath();let pen=false;for(const [lo,la] of points){const [x,y,z]=project(lo,la);if(z<0){pen=false;continue;}if(!pen)ctx.moveTo(x,y);else ctx.lineTo(x,y);pen=true;}ctx.strokeStyle=color;ctx.lineWidth=width;ctx.stroke();}
   const glow=ctx.createRadialGradient(cx,cy,5,cx,cy,115);glow.addColorStop(0,'#17394728');glow.addColorStop(.8,'#17394712');glow.addColorStop(1,'#17394700');ctx.fillStyle=glow;ctx.fillRect(110,0,260,250);
   for(let la=-60;la<=60;la+=30)line(Array.from({length:181},(_,i)=>[-180+i*2,la]),'#72bddb38');
   for(let lo=-180;lo<180;lo+=30)line(Array.from({length:91},(_,i)=>[lo,-90+i*2]),'#72bddb38');
   for(const poly of LAND){const pts=[];for(let i=0;i<poly.length-2;i+=2){const n=Math.max(1,Math.ceil(Math.hypot(poly[i+2]-poly[i],poly[i+3]-poly[i+1])/2));for(let j=0;j<=n;j++)pts.push([poly[i]+(poly[i+2]-poly[i])*j/n,poly[i+1]+(poly[i+3]-poly[i+1])*j/n]);}line(pts,'#9bddeb9c',1.1);}
   ctx.strokeStyle='#83d7ef66';ctx.lineWidth=1;ctx.beginPath();ctx.arc(cx,cy,R+1,0,Math.PI*2);ctx.stroke();
   ctx.save();ctx.translate(cx,cy);ctx.rotate(-.25);ctx.strokeStyle='#d8b47d55';ctx.beginPath();ctx.ellipse(0,0,117,30,0,0,Math.PI*2);ctx.stroke();ctx.restore();
   for(let a=0;a<360;a+=10){const r=a%30===0?104:101;ctx.beginPath();ctx.moveTo(cx+Math.cos(a*rad)*99,cy+Math.sin(a*rad)*99);ctx.lineTo(cx+Math.cos(a*rad)*r,cy+Math.sin(a*rad)*r);ctx.strokeStyle='#83c8df55';ctx.stroke();}
   if(valid){const [x,y,z]=project(lon,lat);if(z>0){const pulse=(t*.45)%1;ctx.strokeStyle=`rgba(237,198,133,${(1-pulse)*.65})`;ctx.beginPath();ctx.arc(x,y,5+pulse*17,0,Math.PI*2);ctx.stroke();ctx.fillStyle='#ffe1a5';ctx.shadowColor='#ffd28d';ctx.shadowBlur=9;ctx.beginPath();ctx.arc(x,y,3,0,Math.PI*2);ctx.fill();ctx.shadowBlur=0;ctx.strokeStyle='#e3c18a99';ctx.beginPath();ctx.moveTo(x+7,y);ctx.lineTo(x+24,y-16);ctx.lineTo(x+56,y-16);ctx.stroke();}}
   ctx.fillStyle='#7399ab';ctx.font='9px monospace';ctx.fillText('N',237,11);ctx.fillText('GEO / '+(valid?'CITY ANCHOR':'NO LOCATION'),12,236);ctx.fillStyle='#c4ad87';ctx.fillText(valid?'REFERENCE':'UNASSIGNED',365,236);
  }frame=requestAnimationFrame(draw);return()=>cancelAnimationFrame(frame);
 },[lat,lon,valid]);
 return <div className="vz-geo"><button className="vz-globe-button" onClick={()=>{if(motion.current.suppressClick){motion.current.suppressClick=false;return;}setExpanded(x=>!x)}} aria-expanded={expanded} aria-label="展开天气城市坐标"><canvas ref={ref} aria-hidden="true" onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerEnd} onPointerCancel={pointerEnd} onLostPointerCapture={pointerEnd} style={{touchAction:"none",cursor:"grab",userSelect:"none"}} title="拖动旋转地球，松手继续自转"/><span className="vz-geo-name"><i/>{city?.name||'选择天气城市'}<small>{expanded?'收起坐标 −':'坐标详情 +'}</small></span></button><div className="vz-geo-source">拖动旋转 · 天气城市参考点，非实时定位</div>{expanded&&<div className="vz-geo-coords">{valid?<><span>纬度 <b>{Math.abs(lat).toFixed(4)}° {lat>=0?'N':'S'}</b></span><span>经度 <b>{Math.abs(lon).toFixed(4)}° {lon>=0?'E':'W'}</b></span></>:<span>请先选择天气城市</span>}<small>本地动画 · 无持续模型调用</small></div>}</div>;
}
