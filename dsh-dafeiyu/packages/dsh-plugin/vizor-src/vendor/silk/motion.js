
const STATES = {
  boot: { speed: 0.3, turb: 0.22, expand: 1, bright: 1.0, warm: 0.5, bloom: 0.4 },
  idle: { speed: 0.3, turb: 0.22, expand: 1, bright: 1.0, warm: 0.5, bloom: 0.4 },
  listening: { speed: 0.2, turb: 0.12, expand: 0.94, bright: 1.25, warm: 0.25, bloom: 0.55 },
  thinking: { speed: 0.45, turb: 0.3, expand: 1.0, bright: 1.15, warm: 0.8, bloom: 0.5, mob: 1 },
  speaking: { speed: 0.3, turb: 0.18, expand: 1, bright: 1.08, warm: 0.5, bloom: 0.45, mob: 1 }
};

const timer=new THREE.Clock();let elapsed=0,turn=0,layout=null,paused=false,state='idle';
const lerp=(a,b,t)=>a+(b-a)*t;
let drag=null,rotV={x:0,y:0},tilt=0,mouse={x:0,y:0};
const modes=['idle','listening','thinking','speaking'], names={idle:'待机',listening:'聆听',thinking:'思考',speaking:'说话'};
let locked=false;
const badge=document.createElement('button');badge.style.cssText='position:absolute;right:24px;bottom:44px;z-index:10;border:1px solid #ffffff25;border-radius:16px;background:#070d14c0;color:#bedbea;padding:5px 12px;font:12px system-ui;cursor:pointer';document.body.appendChild(badge);
function showState(){if(typeof stateTxt!=='undefined')stateTxt.textContent=state.toUpperCase();badge.textContent=locked?('视觉联动 · '+names[state]):('视觉演示 · '+names[state]+' · 点击切换');badge.style.opacity=locked?'.45':'1';badge.style.cursor=locked?'default':'pointer';}
function nextState(){if(locked)return;state=modes[(modes.indexOf(state)+1)%modes.length];showState();}badge.onclick=nextState;showState();
canvas.style.cursor='grab';
canvas.addEventListener('pointerdown',e=>{drag={x:e.clientX,y:e.clientY,moved:0};canvas.setPointerCapture(e.pointerId);});
canvas.addEventListener('pointermove',e=>{mouse.x=e.clientX/innerWidth-.5;mouse.y=e.clientY/innerHeight-.5;if(!drag)return;const dx=e.clientX-drag.x,dy=e.clientY-drag.y;drag.moved+=Math.abs(dx)+Math.abs(dy);rotV.y+=dx*.0009;rotV.x+=dy*.0009;drag.x=e.clientX;drag.y=e.clientY;});
canvas.addEventListener('pointerup',e=>{if(drag&&drag.moved<6&&!locked&&Math.hypot(e.clientX-innerWidth/2,e.clientY-innerHeight/2)<Math.min(innerWidth,innerHeight)*.32)nextState();drag=null;});
canvas.addEventListener('pointercancel',()=>{drag=null;});
addEventListener('keydown',e=>{if(e.key==='Escape'&&!locked){state='idle';showState();}});

addEventListener('message',e=>{if(e.source!==parent||e.data?.type!=='vizor-silk-layout')return;layout=e.data;paused=!!e.data.paused;locked=!!e.data.locked;state=STATES[e.data.state]?e.data.state:'idle';showState();});

const orbits=new THREE.Group();world.add(orbits);
const orbitDefs=[[2.15,2.0,.25,.2,0xffb27a],[2.4,2.25,-.3,-.5,0x7fdbff],[1.95,1.85,.45,.9,0xffc79a],[2.6,2.3,.1,2.2,0x9fe3ff]];
const nodes=[];
orbitDefs.forEach(([rx,ry,tx,tz,color],i)=>{const pts=[];for(let j=0;j<=256;j++){const a=j/256*Math.PI*2;pts.push(new THREE.Vector3(Math.cos(a)*rx,Math.sin(a)*ry,0));}
const l=new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),new THREE.LineBasicMaterial({color,transparent:true,opacity:.22,blending:THREE.AdditiveBlending,depthWrite:false}));
const holder=new THREE.Group();holder.rotation.set(tx,0,tz);holder.add(l);orbits.add(holder);
const m=new THREE.Mesh(new THREE.SphereGeometry(.022,12,12),new THREE.MeshBasicMaterial({color:i%2?0xbfeeff:0xffd2a8}));m.visible=false;holder.add(m);nodes.push({m,rx,ry,a:Math.random()*6.28,sp:.04+Math.random()*.05});});
const lbStyle=document.createElement('style');lbStyle.textContent='.vz-labels{position:fixed;inset:0;pointer-events:none;overflow:hidden}.vz-labels span{position:absolute;font:300 15px system-ui,sans-serif;color:#e8f6ff;letter-spacing:.5px;text-shadow:0 0 10px rgba(127,219,255,.55);transform:translate(14px,-130%);white-space:nowrap;font-variant-numeric:tabular-nums}.vz-labels span::before{content:"";position:absolute;left:-19px;top:calc(100% + 2px);width:10px;height:10px;border-radius:50%;background:#dff6ff;box-shadow:0 0 6px 2px var(--g,#7fdbff),0 0 22px 8px var(--g,#7fdbff)}.vz-labels span::after{content:"";position:absolute;left:-14px;top:calc(100% + 14px);width:1px;height:90px;background:linear-gradient(180deg,rgba(127,219,255,.45),transparent)}.vz-labels span.warm{--g:#ffb27a}.vz-labels span.warm::after{background:linear-gradient(180deg,rgba(255,178,122,.45),transparent)}.vz-state{position:fixed;left:50%;bottom:34%;transform:translateX(-50%);font:300 13px system-ui,sans-serif;letter-spacing:.5em;color:#bedbea99;pointer-events:none;text-shadow:0 0 12px rgba(127,219,255,.5)}';document.head.appendChild(lbStyle);
const lbBox=document.createElement('div');lbBox.className='vz-labels';document.body.appendChild(lbBox);
const lbs=nodes.map((n,i)=>{const e=document.createElement('span');if(i%2===0)e.className='warm';lbBox.appendChild(e);return e;});
const relabel=()=>lbs.forEach(e=>{e.textContent=(Math.random()*2-1).toFixed(2)});relabel();setInterval(relabel,2600);
var stateTxt=document.createElement('div');stateTxt.className='vz-state';document.body.appendChild(stateTxt);
const tmpV=new THREE.Vector3();
function animate(){requestAnimationFrame(animate);const dt=Math.min(timer.getDelta(),.05);if(document.hidden||paused)return;const S=STATES[state],f=1-Math.pow(.04,dt);
U.uSpeed.value=lerp(U.uSpeed.value,S.speed*(reduced?.3:1),f);U.uPhase.value+=U.uSpeed.value*dt;U.uRoll.value+=dt*.12*(reduced?.3:1);U.uMob.value=lerp(U.uMob.value,S.mob||0,1-Math.pow(.25,dt));U.uTurb.value=lerp(U.uTurb.value,S.turb,f);U.uExpand.value=lerp(U.uExpand.value,S.expand,f);U.uBright.value=lerp(U.uBright.value,S.bright,f);U.uWarm.value=lerp(U.uWarm.value,S.warm,f*.6);bloom.strength=lerp(bloom.strength,S.bloom,f);
const env=state==='speaking'?Math.max(0,.25+.75*Math.sin(elapsed*6.1)*Math.sin(elapsed*2.3+1)+.25*Math.sin(elapsed*13.7)):0;U.uVib.value=lerp(U.uVib.value,Math.min(1,env),.35);
elapsed+=dt;U.uTime.value=elapsed;rotV.x*=.93;rotV.y*=.93;turn+=rotV.y+(reduced?.0002:.0011)*(state==='thinking'?1.4:1);tilt=(tilt+rotV.x)*.995;core.rotation.z=fibers.rotation.z=turn*.6;world.rotation.y=Math.sin(turn*.5)*.35;world.rotation.x=-1.08+tilt;world.rotation.z=.35;
world.scale.setScalar(1);world.position.set(0,0,0);

{const rp=rpG.attributes.position.array;rainSeeds.forEach((r,i)=>{rp[i*3]=r.x;rp[i*3+1]=r.top-((r.o+elapsed*r.sp*.25)%1)*r.h;rp[i*3+2]=r.z;});rpG.attributes.position.needsUpdate=true;
const w=canvas.clientWidth,h=canvas.clientHeight;nodes.forEach((n,i)=>{n.a+=n.sp*dt*(state==='thinking'?1.5:1);n.m.position.set(Math.cos(n.a)*n.rx,Math.sin(n.a)*n.ry,0);n.m.getWorldPosition(tmpV);tmpV.project(camera);const e=lbs[i];e.style.left=((tmpV.x+1)/2*w)+'px';e.style.top=((1-tmpV.y)/2*h)+'px';e.style.opacity=tmpV.z<1?'.9':'0';});
orbits.rotation.z+=dt*.01;stateTxt.textContent=state.toUpperCase();}

const p=0; // 原版全息导航未展开
U.uGain.value=1-Math.min(1,p*1.6);
const d=U.uDorm.value;U.uDorm.value+=((document.body.classList.contains('dormant')||document.body.classList.contains('demo')?1:0)-d)*(1-Math.pow(.2,dt));
rainM.opacity=.15*(1-p*.85)*(1-U.uDorm.value);rpM.opacity=.8*(1-p*.85)*(1-U.uDorm.value);
orbits.visible=p<.3&&U.uDorm.value<.6;lbBox.style.opacity=p>.05?'0':'';
camera.position.x=lerp(camera.position.x,mouse.x*.35,.03);camera.position.y=lerp(camera.position.y,-mouse.y*.25,.03);camera.lookAt(0,-.28,0);composer.render();}animate();