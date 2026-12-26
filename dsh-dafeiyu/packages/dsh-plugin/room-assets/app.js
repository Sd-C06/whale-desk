import { isComposingKey } from './keyboard.js';

const embedded = window.parent !== window;
const devParam = new URLSearchParams(location.search).get("dev");
function readStandaloneDevMode() {
  if (devParam === "0" || devParam === "false") return false;
  try {
    if (localStorage.getItem("dafeiyu.soul.allowDevMode") === "false") return false;
    const saved = localStorage.getItem("dafeiyu.soul.devMode");
    if (saved != null) return saved === "true" || saved === "1";
  } catch {}
  return false;
}
let devMode = embedded ? false : readStandaloneDevMode();
let toastIsError = false;
function setDevMode(next) {
  devMode = !!next;
  if (!devMode) {
    errors.length = 0;
    if (toastIsError) {
      clearTimeout(toastTimer);
      const t = $("#toast");
      if (t) { t.textContent = ""; t.hidden = true; }
      toastIsError = false;
    }
    for (const el of document.querySelectorAll("[data-room-error='1']")) {
      el.textContent = "小屋暂时没有回应，请稍后再试。";
    }
  }
}
if (!embedded) {
  window.addEventListener("storage", e => {
    if (e.key === "dafeiyu.soul.devMode" || e.key === "dafeiyu.soul.allowDevMode" || e.key === null) {
      setDevMode(readStandaloneDevMode());
    }
  });
}
function roomError(error) {
  if (!devMode) return '小屋暂时没有回应，请稍后再试。';
  if (!embedded) return error?.message || String(error);
  if (error?.name === 'TypeError') return '小屋暂时无法完成操作，请检查连接。';
  return '小屋暂时没有回应，请稍后再试。';
}
const $ = selector => document.querySelector(selector);
const wallpaper = new URLSearchParams(location.search).get("mode") === "wallpaper";
document.body.classList.toggle("wallpaper", wallpaper);
const errors = [], apiRoot = "../api/";
let home, draft, library = [], selected, tab, editing = false, ready = false;
let sound = false, context, rainGain, shown, pending, currentKey, fadeFrame, bubbleTimer, toastTimer;
let motionEnabled = (() => { try { return localStorage.getItem("dafeiyu.room.motion") !== "off"; } catch { return true; } })();
const motion = typeof createMotionPlayer === "function" ? createMotionPlayer({
  container: $("#motion"),
  getManifest: () => window.DAFEIYU_MOTION,
  resolveUrl: src => src,
  isActive: () => !document.hidden,
  onState: () => { if (home) effects(); },
}) : null;
const roles = { wait:"循环等待", phone:"手机", work:"工作", study:"写手账", sleep:"安睡", alert:"提醒", action:"动作", transition:"过渡" };
const weatherNames = { auto:"自动", rain:"雨夜", clear:"晴夜", snow:"飘雪", day:"日光" };
const gestures = { pet:"摸头", poke:"轻戳", feed:"投喂", play:"陪玩", sleep:"哄睡", wake:"叫醒", lamp:"开关台灯", weather:"切换天气", talk:"留言" };
const icons = {
  study:"M12 6c-3-2-6-2-10-1v14c4-1 7-1 10 1 3-2 6-2 10-1V5c-4-1-7-1-10 1v14",
  mute:"M11 4 5 9H2v6h3l6 5z M16 9l6 6m0-6-6 6", sound:"M11 4 5 9H2v6h3l6 5z M15 8q4 4 0 8M18 5q7 7 0 14",
  select:"M9 4H4v5m11-5h5v5M4 15v5h5m3-8 10 4-5 1-1 5z", down:"m5 9 7 7 7-7", up:"m5 15 7-7 7 7",
  chat:"M20 16a10 9 0 1 0-15 2l-1 4 6-2a10 9 0 0 0 10-4M8 10h8m-8 4h5", send:"m3 10 18-7-7 18-3-8zM11 13 21 3",
  rain:"M6 15a5 5 0 0 1-1-10 7 7 0 0 1 13 2 4 4 0 1 1 1 8M8 18l-1 3m6-4-1 3m6-2-1 3",
  snow:"M12 2v20M3 7l18 10M3 17 21 7M9 4l3 3 3-3M9 20l3-3 3 3",
  day:"M12 7a5 5 0 1 0 .01 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1",
  clear:"M20 15A9 9 0 0 1 9 3a9 9 0 1 0 11 12ZM17 3v6m-3-3h6",
  lamp:"M8 3h8l4 10H4zM12 13v7m-5 1h10m0-8v4",
  flow:"M3 9h6v6H3zM15 3h6v6h-6zM15 15h6v6h-6zM9 12h3V6h3m-3 6v6h3",
  work:"M3 4h18v13H3zM1 20h22", phone:"M7 2h10q1 0 1 2v16q0 2-1 2H7q-1 0-1-2V4q0-2 1-2ZM11 19h2",
  alert:"M12 4a6 6 0 0 0-6 6v4l-2 2h16l-2-2v-4a6 6 0 0 0-6-6Zm-2 15a2 2 0 0 0 4 0",
  sleep:"M20 15A9 9 0 0 1 9 3a9 9 0 1 0 11 12Z", rest:"M20 15A9 9 0 0 1 9 3a9 9 0 1 0 11 12Z",
  today:"M11 4v16l-6-5H2V9h3zM15 9q3 3 0 6m3-10q7 7 0 14",
  close:"M5 5l14 14M5 19 19 5", plus:"M12 5v14M5 12h14",
  media:"M3 4h18v16H3zM3 16l6-6 5 5 3-3 4 4M16 8h1",
  themes:"m3 7 9-5 9 5-9 5zM3 12l9 5 9-5M3 17l9 5 9-5",
  settings:"M3 7h5m4 0h9M3 17h10m4 0h4M8 5h4v4H8zM13 15h4v4h-4z",
  save:"m4 12 5 5L20 6", heart:"M12 21 3 12C-2 4 8 0 12 7 16 0 26 4 21 12Z",
  motion:"M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm5 5 5 3-5 3V9Z",
};
function el(tag, cls, text) {
  const item = document.createElement(tag);
  if (cls) item.className = cls;
  if (text !== undefined) item.textContent = text;
  return item;
}
function svg(tag, attrs) {
  const item = document.createElementNS("http://www.w3.org/2000/svg",tag);
  for (const [k,v] of Object.entries(attrs)) item.setAttribute(k,v);
  return item;
}
function icon(key) {
  const img = svg("svg",{ viewBox:"0 0 24 24", class:"icon", fill:"none", stroke:"currentColor", "stroke-width":1.7, "aria-hidden":true });
  img.append(svg("path",{ d:icons[key] || icons.heart }));
  return img;
}
for (const item of document.querySelectorAll("[data-icon]")) item.prepend(icon(item.dataset.icon));
function row(...children) {
  const box = el("div","row");
  box.append(...children);
  return box;
}
function button(label, handler, glyph, cls) {
  const b = el("button",cls,label);
  if (glyph) b.prepend(icon(glyph));
  b.type = "button";
  b.onclick = handler;
  return b;
}
function toast(text, isError = false) {
  toastIsError = !!isError;
  $("#toast").textContent = text;
  $("#toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("#toast").hidden = true; toastIsError = false; }, 3400);
}
function report(e) {
  const msg = roomError(e);
  errors.push(msg);
  toast(msg, true);
}
window.addEventListener("error", e => report(e.error || e.message));
window.addEventListener("unhandledrejection", e => { e.preventDefault(); report(e.reason); });
window.__roomDebug = () => ({ ready, themeId:home?.config.theme_id, nodeId:home?.node.id, visualPose:home?.visual_pose ?? null,
  mediaKind:home?.node.media_kind, lamp:home?.lamp, weather:home?.weather, hotspotCount:home?.config.hotspots.length,
  nodeCount:home?.config.nodes.length, studioOpen:!$("#drawer").hidden && $("#drawer").classList.contains("studio"),
  wallpaperMode:wallpaper, motion: motion?.status() ?? null, errors:[...errors] });

async function api(path, input) {
  const response = await fetch(apiRoot + path, input ? { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(input) } : {});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "小屋暂时没有回应");
  return data;
}
function url(src, theme = home.config.theme_id) {
  if (src.startsWith("scenes/")) return src;
  if (src.startsWith("custom-assets/")) return apiRoot + "custom-asset?file=" + encodeURIComponent(src.slice(14));
  return apiRoot + "theme-asset?theme=" + encodeURIComponent(theme) + "&file=" + encodeURIComponent(src);
}
function weatherMode() {
  if (home?.weather !== "auto") return home?.weather;
  const hhmm = new Date(Date.now()+28800000).toISOString().slice(11,16);
  return hhmm >= "07:00" && hhmm < "17:30" ? "day" : "rain";
}
function isOnce(n) { return !n.loop || ["transition","action"].includes(n.role); }
function effects() {
  const builtin = home.node.media_kind === "builtin", day = builtin && weatherMode() === "day";
  const effPose = home.visual_pose || home.node.id;
  const effSrc = home.visual_src || home.node.src;
  const neutral = effPose === "desk_neutral";
  const desk = (!neutral && effSrc.includes("desk-")) || effSrc.includes("night-lamp");
  $("#lamp").classList.toggle("on",builtin && !desk && home.lamp);
  $("#cool").classList.toggle("on",builtin && desk && !home.lamp);
  $("#sun").classList.toggle("on",day);
  $("#rays").classList.toggle("on",day);
  const glow = $("#glow");
  const study = !neutral && home.node.role === "study";
  const mState = motion?.status();
  const supine = mState?.poseId === "bed_phone_supine";
  $("#scene").classList.toggle("motion-transition", mState?.phase === "transition");
  glow.hidden = !builtin || neutral || (study ? !home.lamp : !["work","alert","phone","wait"].includes(home.node.role));
  glow.classList.toggle("amber",study);
  const point = study ? [69,13] : desk ? [79,29] : home.node.role === "phone" ? (supine ? [45,44] : [43,56]) : [29,67];
  glow.style.setProperty("--x",point[0]+"%");
  glow.style.setProperty("--y",point[1]+"%");
  $("#phonePing").classList.toggle("held", home.node.id === "bed_phone" && !supine);
  $("#phonePing").classList.toggle("supine", home.node.id === "bed_phone" && supine);
  if (rainGain) rainGain.gain.setTargetAtTime(sound && builtin && weatherMode() === "rain" ? .055 : 0,context.currentTime,.25);
}
function rainSound() {
  context = new AudioContext();
  const buffer = context.createBuffer(1,context.sampleRate*4,context.sampleRate);
  const samples = buffer.getChannelData(0);
  for (let i=0;i<samples.length;i++) samples[i] = Math.random()*2-1;
  const source = context.createBufferSource(), filter = context.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = 1350;
  source.buffer = buffer; source.loop = true;
  rainGain = context.createGain(); rainGain.gain.value = 0;
  source.connect(filter).connect(rainGain).connect(context.destination);
  source.start();
}
$("#sound").onclick = () => {
  sound = !sound;
  if (sound && !context) rainSound();
  if (sound) context.resume();
  $("#sound").replaceChildren(icon(sound ? "sound" : "mute"));
  $("#sound").ariaLabel = $("#sound").title = sound ? "静音" : "开启声音";
  if (shown instanceof HTMLVideoElement) { shown.muted = !sound; shown.volume = 1; }
  if (home) effects();
};
function syncMotionBtn() {
  const btn = $("#motionBtn");
  if (!btn) return;
  const available = !!motion?.status().available;
  btn.hidden = !available;
  btn.classList.toggle("on", motionEnabled);
  btn.replaceChildren(icon("motion"), document.createTextNode(motionEnabled ? "动态" : "静态"));
  btn.title = motionEnabled ? "已开启 2K 动态动画（点击切回静态省电）" : "已切回静态画面（点击恢复 2K 动态动画）";
}
if ($("#motionBtn")) {
  syncMotionBtn();
  $("#motionBtn").onclick = () => {
    motionEnabled = !motionEnabled;
    try { localStorage.setItem("dafeiyu.room.motion", motionEnabled ? "on" : "off"); } catch {}
    syncMotionBtn();
    if (home) motion?.setTarget(home.visual_pose || home.node.id, home.node.media_kind === "builtin" && motionEnabled, home.visual_src || home.node.src);
    toast(motionEnabled ? "已开启 2K 动态角色动画" : "已切换为静态省电模式");
  };
}
function playback(view) {
  const n = view.node, effPose = view.visual_pose || n.id, effSrc = view.visual_src || n.src;
  const src = url(effSrc), key = [src,effPose,view.node_entered_at,n.loop,isOnce(n)].join("|");
  motion?.setTarget(effPose, n.media_kind === "builtin" && motionEnabled, effSrc);
  syncMotionBtn();
  if (pending?.key === key) return;
  if (pending) { pending.abort(); pending = null; }
  if (currentKey === key) { ready = true; return; }
  const video = n.media_kind === "video";
  const layer = [...document.querySelectorAll(video ? "#layers video" : "#layers img")].find(item => item !== shown);
  const token = { key, abort() { layer.onload = layer.oncanplay = layer.onerror = null; if (video) layer.pause(); } };
  pending = token;
  ready = false;
  const reveal = async () => {
    if (token !== pending || (video && layer.readyState < 3)) return;
    layer.onload = layer.oncanplay = null;
    if (video) {
      layer.volume = 0;
      layer.muted = !sound;
      try { await layer.play(); }
      catch {
        if (pending !== token) return;
        layer.muted = true;
        try { await layer.play(); } catch { if (pending === token) layer.onerror(); return; }
      }
    }
    if (pending !== token) return;
    pending = null;
    currentKey = key;
    const previous = shown;
    shown = layer;
    const duration = home.config.crossfade_ms;
    document.documentElement.style.setProperty("--fade", duration+"ms");
    for (const other of document.querySelectorAll("#layers > *")) {
      if (other !== layer && other !== previous && other instanceof HTMLVideoElement) other.pause();
      other.classList.toggle("behind",other === previous);
    }
    layer.classList.add("front");
    if (previous) {
      previous.onended = null;
      previous.classList.remove("front");
    }
    cancelAnimationFrame(fadeFrame);
    const start = performance.now();
    function mix(t) {
      const ratio = duration ? Math.min(1,Math.max(0,(t-start)/duration)) : 1;
      if (video) layer.volume = ratio;
      if (previous instanceof HTMLVideoElement) {
        previous.volume = 1-ratio;
        if (ratio === 1) { previous.pause(); previous.removeAttribute("src"); previous.load(); }
      }
      if (ratio < 1) fadeFrame = requestAnimationFrame(mix);
      else previous?.classList.remove("behind");
    }
    mix(start);
    effects();
    ready = true;
  };
  layer.onerror = () => {
    if (pending !== token) return;
    pending = null;
    report(new Error("素材加载失败，请在小屋工坊中重新选择素材"));
  };
  if (video) {
    layer.loop = !isOnce(n);
    layer.onended = () => {
      if (shown !== layer) return;
      if (layer.loop) { layer.currentTime = 0; layer.play().catch(report); }
      else update("flow/ended",{ node_id:n.id, node_entered_at:view.node_entered_at });
    };
    layer.oncanplay = reveal;
    layer.src = src;
    layer.load();
  } else { layer.onload = reveal; layer.src = src; }
}
const canvas = $("#weather"), ctx = canvas.getContext("2d");
const panes = new Path2D();
for (const points of [
  [[.1324,0],[.3051,0],[.3281,.2619],[.1801,.3439]],
  [[.3214,0],[.4598,0],[.4613,.1905],[.3385,.2553]],
]) {
  points.forEach(([x,y],i) => panes[i ? "lineTo" : "moveTo"](x*1344,y*756));
  panes.closePath();
}
const flecks = Array.from({length:160},()=>({ x:Math.random(), y:Math.random(), speed:.45+Math.random(), p:Math.random()*6.28 }));
function dot(x,y,r,color) {
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.arc(x,y,r,0,Math.PI*2); ctx.fill();
}
function haze(x,y,r,color) {
  const gradient = ctx.createRadialGradient(x,y,0,x,y,r);
  gradient.addColorStop(0,color); gradient.addColorStop(1,"transparent");
  dot(x,y,r,gradient);
}
function weatherFrame(time) {
  requestAnimationFrame(weatherFrame);
  ctx.clearRect(0,0,1344,756);
  if (!home || home.node.media_kind !== "builtin") return;
  const t = time/1000, mode = weatherMode();
  ctx.save();
  ctx.clip(panes);
  if (mode === "clear") haze(370,38,105,"#fff8d570");
  if (mode === "day") {
    for (let i=0;i<3;i++) haze(100+((i*180+t*11)%600),35+i*25,86,"#fffde980");
  } else {
    for (const [i,f] of flecks.entries()) {
      const x = 155+f.x*505;
      if (mode === "snow") dot(x+Math.sin(t+f.p)*12,(f.y*300+t*33*f.speed)%300,1.8*f.speed,"#eff8ffd9");
      if (mode === "clear" && i<70) dot(x,f.y*155,1.2*f.speed,"rgba(255,255,235,"+(.5+.4*Math.sin(t*1.4+f.p))+")");
      if (mode !== "rain" || i > 160 - (home.life?.mood ?? 50)*.38) continue;
      if (i<18) {
        ctx.globalAlpha = .4+.3*Math.sin(t+f.p);
        haze(x,90+f.y*137,9,i%2 ? "#ffbfbf" : "#b2eaff");
        ctx.globalAlpha = 1;
      }
      const drip = i<34, y = (f.y*305+t*f.speed*(drip?17+(home.life?.energy ?? 55)*.13:460))%305-15;
      const left = x-y*(drip ? .018 : .14);
      ctx.strokeStyle = drip ? "#d7ebff62" : "#e6f5ff40";
      ctx.lineWidth = drip ? 1.5 : .9;
      ctx.beginPath(); ctx.moveTo(left,y);
      ctx.lineTo(left+(drip ? .2 : 2.6)*f.speed,y-(drip?10:19)*f.speed); ctx.stroke();
      if (drip) dot(left,y,1.6,"#def4ff9c");
    }
  }
  ctx.restore();
  if (mode === "day") for (const f of flecks.slice(0,45))
    dot(200+f.x*740+12*Math.sin(t*.35+f.p),(f.y*690+t*6*f.speed)%690,1.7*f.speed,"#fff8c897");
}
requestAnimationFrame(weatherFrame);
function particle(text,x,y) {
  const item = el("b","",text);
  item.style.left = x+"%"; item.style.top = y+"%";
  $("#particles").append(item);
  const z = text === "Z";
  item.animate([{opacity:0,transform:"scale(.5)"},{opacity:1,offset:.23},
    {opacity:0,transform:"translate("+((Math.random()-.4)*70)+"px,-90px) scale(1.2)"}],
    {duration:z?3500:1550}).onfinish = () => item.remove();
}
setInterval(() => {
  if (home?.node.role === "sleep" && home.node.media_kind === "builtin" && !document.hidden) particle("Z",37,42);
},1200);

const reaction = createReactions();
let whispered, lastPingSeq, pingTimer;
function whisper(key) {
  whispered={text:reaction(key),until:Date.now()+3200};
  render(home);
}
let generation = 0, pollBusy = false, deadlineTimer;
async function update(path = "home/state", input) {
  const order = ++generation;
  try {
    const result = await api(path,input);
    if (order !== generation) return;
    render(result.home ?? result);
  } catch (e) { toast(roomError(e), true); }
}
function act(action, more = {}) {
  whispered=undefined;
  $("#pet").hidden = true;
  if (["pet","poke","play","feed"].includes(action)) for (let i=0;i<6;i++)
    setTimeout(()=>particle(i%2 ? "♥" : "✦",31+Math.random()*16,39+Math.random()*15),i*95);
  return update("home/act",{action,...more});
}
function render(view) {
  const before = home?.config;
  home = view;
  playback(view);
  if (ready) effects();
  const effLabel = view.visual_pose === "desk_neutral" ? "书桌小歇" : view.node.label;
  $("#pose").textContent = effLabel;
  const liveLabel = view.live_status.statusText === "在家休息" ? view.mood : view.live_status.statusText;
  $("#live").textContent = liveLabel;
  if (!wallpaper && window.parent !== window) {
    try { window.parent.postMessage({ type: "dafeiyu-room-status", label: effLabel, statusText: liveLabel, auto_sync: view.config.auto_sync }, location.origin); } catch {}
  }
  $("#affection").textContent = view.affection;
  $("#urgent").hidden = !view.live_status.urgent;
  $("#urgent").textContent = view.live_status.urgent;
  const dot=$("#pingDot"), ring=$("#phonePing");
  dot.hidden=!view.unread;
  dot.title="新消息 " + view.unread + " 条";
  dot.textContent=String(Math.min(view.unread,99));
  const supine = motion?.status().poseId === "bed_phone_supine";
  ring.classList.toggle("held",view.node.id==="bed_phone" && !supine);
  ring.classList.toggle("supine",view.node.id==="bed_phone" && supine);
  if (lastPingSeq !== undefined && view.phone_ping_seq > lastPingSeq) {
    clearTimeout(pingTimer);
    dot.classList.add("blink");
    if (view.node.media_kind==="builtin") {
      ring.classList.remove("ping");
      void ring.offsetWidth;
      ring.classList.add("ping");
    }
    pingTimer=setTimeout(()=>{dot.classList.remove("blink");ring.classList.remove("ping");},1200);
  }
  lastPingSeq=view.phone_ping_seq;
  const active=(view.senses??[]).filter(s=>s.state==="active" && s.consent!=="off");
  $("#senses").hidden=!active.length;
  $("#senses").textContent=active.map(s=>({see:"● 镜头",hear:"● 听觉",voice:"● 语音"})[s.sense]).join(" ");
  const climate = $("#climate");
  climate.replaceChildren(icon(weatherMode()), el("span","",weatherNames[home.weather]));
  climate.title = "切换天气 · " + weatherNames[home.weather];
  $("#light").classList.toggle("on",home.lamp);
  $("#light").ariaPressed = home.lamp;
  const bubble = $("#bubble");
  clearTimeout(bubbleTimer);
  const speech=whispered?.until>Date.now() ? {text:whispered.text,until:view.now+whispered.until-Date.now()} : view.bubble;
  const restBySky = { day:"阳光刚好，窝在床上晒晒尾巴～", clear:"窗外星星亮着，发会儿呆～", snow:"窗外飘雪了，盖好小毯子～", rain:"听着窗外雨声发会儿呆～" };
  const speechText = speech && view.node.id === "bed_rest" && speech.text === "听着窗外雨声发会儿呆～"
    ? (restBySky[weatherMode()] ?? speech.text) : speech?.text;
  if (view.config.show_bubble && speech && speech.until > view.now) {
    bubble.textContent = speechText;
    bubble.classList.add("show");
    bubbleTimer = setTimeout(()=>bubble.classList.remove("show"),speech.until-view.now);
  } else bubble.classList.remove("show");
  clearTimeout(deadlineTimer);
  if (view.node_advance_at) deadlineTimer = setTimeout(()=>update(),Math.max(80,view.node_advance_at-view.now+30));
  if (!wallpaper && !editing && JSON.stringify(before?.hotspots) !== JSON.stringify(view.config.hotspots)) drawSpots();
  if (!wallpaper && (before?.theme_id !== view.config.theme_id || JSON.stringify(before?.quick_actions) !== JSON.stringify(view.config.quick_actions))) {
    $("#quickActions").replaceChildren(...view.config.quick_actions.map(q => {
      const btn = button(q.label + (q.send_to_soul ? " · 发送主会话指令" : ""),()=>act("quick",{id:q.id}));
      if (q.icon && /\.png$/i.test(q.icon)) {
        const img = el("img"); img.alt = ""; img.src = url(q.icon.startsWith("videos/") ? q.icon : "custom-assets/"+q.icon); btn.prepend(img);
      } else if (q.icon) btn.prepend(q.icon+" ");
      else {
        const targetRole = q.node_id ? view.config.nodes.find(n => n.id === q.node_id)?.role : undefined;
        const glyph = q.action === "sleep" || targetRole === "sleep" ? "clear"
          : q.action && q.action in icons ? q.action
          : targetRole && targetRole in icons ? targetRole
          : q.id in icons ? q.id : "heart";
        btn.prepend(icon(glyph));
      }
      btn.dataset.quick = q.id;
      if (q.send_to_soul) btn.title = "发送主会话指令";
      return btn;
    }));
  }
  for (const card of document.querySelectorAll(".node")) card.classList.toggle("active",card.dataset.id === view.node.id);
}
async function chat(text) {
  await api("room/chat",{text});
  await update();
}
$("#chat").onsubmit = async e => {
  e.preventDefault();
  const input = $("#chat input"), send = $("#chat button"), text = input.value.trim();
  if (!text || send.disabled) return;
  send.disabled = true;
  try { await chat(text); if (input.value.trim() === text) input.value = ""; }
  catch (e) { toast(roomError(e), true); }
  finally { send.disabled = false; }
};
$("#climate").onclick = ()=>act("weather");
$("#light").onclick = ()=>act("lamp");
$("#fold").onclick = () => {
  const folded = document.body.classList.toggle("folded");
  $("#fold").replaceChildren(icon(folded ? "up" : "down"));
  $("#fold").ariaLabel = $("#fold").title = folded ? "展开底栏" : "收起底栏";
};
function setBox(box,h) {
  for (const [k,v] of Object.entries({left:h.x,top:h.y,width:h.w,height:h.h})) box.style[k] = v*100+"%";
}
function drawSpots() {
  const spots = $("#spots");
  spots.replaceChildren(...(editing ? draft : home.config).hotspots.map(h => {
    let held=false, timer;
    const b = button("",()=>{ if (!editing && !held) hit(h); held=false; });
    if (!editing && (h.id==="bed" || h.id==="desk")) {
      b.onpointerdown=e=>{
        held=false;
        if (e.button!==0 || (h.id==="desk" && !home.node.id.startsWith("desk_"))) return;
        try { b.setPointerCapture(e.pointerId); } catch {}
        timer=setTimeout(()=>{
          held=true;
          act("pet",{long_press:true});
          for (let i=0;i<24;i++) setTimeout(()=>particle("♥",15+Math.random()*67,30+Math.random()*50),i*35);
        },650);
      };
      b.onpointerup=b.onpointercancel=b.onlostpointercapture=()=>clearTimeout(timer);
      b.oncontextmenu=e=>e.preventDefault();
    }
    b.dataset.hotspot = h.id;
    b.ariaLabel = h.label;
    b.append(el("span","",h.label));
    setBox(b,h);
    if (editing) {
      b.append(el("em"));
      b.classList.toggle("chosen",selected === h);
    }
    return b;
  }));
}
let petClosedByBed = false;
function hit(h) {
  if (h.action_type === "interact" && h.id === "bed" && h.interact_action === "pet") {
    if (petClosedByBed) { petClosedByBed = false; return; }
    if (home.node.id.startsWith("desk_")) {
      const restNode = home.config.nodes.find(n => n.role === "wait");
      const phoneNode = home.config.nodes.find(n => n.role === "phone");
      const sleepNode = home.config.nodes.find(n => n.role === "sleep");
      const items = [
        restNode && button("回小床歇会儿", () => act("goto", { node_id: restNode.id })),
        phoneNode && button("趴床玩手机", () => act("goto", { node_id: phoneNode.id })),
        sleepNode ? button("盖被安睡", () => act("goto", { node_id: sleepNode.id })) : button(gestures.sleep, () => act("sleep")),
      ].filter(Boolean);
      $("#pet").replaceChildren(...items);
      $("#pet").hidden = false;
      return;
    }
    whisper(home.node.role === "sleep" ? "sleep" : "bed");
    $("#pet").replaceChildren(...["pet","poke","feed","play",home.node.role === "sleep"?"wake":"sleep"]
      .map(a=>button(gestures[a],()=>act(a))));
    $("#pet").hidden = false;
  } else if (h.action_type==="diary") openDiary();
  else if (h.action_type==="bubble" && ((h.id==="plant" && h.bubble==="给墙角的小绿植松松土，叶子绿油油的～") ||
    (h.id==="whale" && h.bubble==="书架上的小蓝鲸是我的吉祥物哦～"))) whisper(h.id);
  else if (h.action_type === "board" || h.action_type === "desk_drawer") openBoard(h.action_type);
  else if (h.action_type === "node") act("goto",{node_id:h.target_node});
  else if (h.action_type === "soul") chat(h.send_to_soul).catch(e=>toast(roomError(e), true));
  else if (h.action_type === "interact") act(h.interact_action,{ text:h.bubble });
  else act(h.action_type,{ text:h.bubble });
}
document.addEventListener("pointerdown",e=>{
  petClosedByBed = !$("#pet").hidden && !!e.target.closest('[data-hotspot="bed"]');
  if (!e.target.closest("#pet")) $("#pet").hidden = true;
});
$("#journal").onclick = () => openDiary();
function drawer(title,mode = "") {
  $("#pet").hidden = true;
  $("#drawer").className = mode;
  $("#drawer").hidden = false;
  $("#shade").hidden = editing;
  $("#heading").replaceChildren(icon(mode==="journal" ? "study" : mode ? "flow" : "chat"),title);
  $("#tabs").replaceChildren();
  $("#panel").className = "stack";
  $("#panel").replaceChildren();
  return $("#panel");
}
function closeDrawer() {
  $("#shade").hidden = $("#drawer").hidden = true;
  $("#panel").replaceChildren();
  document.body.classList.remove("editing");
  if (editing) { editing = false; drawSpots(); }
  draft = selected = tab = undefined;
}
$("#close").onclick = $("#shade").onclick = closeDrawer;
function closeInner() {
  if (!$("#pet").hidden) $("#pet").hidden = true;
  else if (!$("#drawer").hidden) closeDrawer();
}
document.addEventListener("keydown", e => {
  if (!isComposingKey(e) && !e.repeat && e.key === "Escape") closeInner();
});
if (embedded) {
  const reportLayer = () => {
    const open = !$("#drawer").hidden || !$("#pet").hidden;
    window.parent.postMessage({ type: "dafeiyu-room-layer", open }, location.origin);
    if (open) (document.querySelector("#pet:not([hidden]) button") || $("#close")).focus({ preventScroll: true });
  };
  const observer = new MutationObserver(reportLayer);
  for (const el of [$("#drawer"), $("#pet")]) observer.observe(el, { attributes: true, attributeFilter: ["hidden"] });
  window.addEventListener("message", e => {
    if (e.origin !== location.origin || e.source !== window.parent) return;
    if (e.data?.type === "dafeiyu-room-mode") { setDevMode(e.data.devMode === true); reportLayer(); }
    if (e.data?.type === "dafeiyu-room-close") closeInner();
    if (e.data?.type === "dafeiyu-room-refresh") update().catch(report);
  });
}
async function diaryData(write=false) {
  const response=await fetch("../../living-soul?view=diary",write ? {
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"diary",view:"diary"}),
  } : {});
  const data=await response.json();
  if (!response.ok) throw new Error(data.error?.message || "手账暂时没翻开");
  return data;
}
async function openDiary() {
  const p=drawer("大肥鱼的手账本","journal"), book=el("article","paper"), nav=el("div","pageNav");
  const write=button("记一页今天的手账",()=>load(true),"study","primary");
  const prev=button("← 早一页",()=>show(index+1)), next=button("晚一页 →",()=>show(index-1)), count=el("span");
  let index=0, data;
  nav.append(prev,count,next);
  p.append(book,nav,write,el("small","journalHint","只记今日汇总和心情。同一天再写，会更新这一页。"));
  function show(i) {
    delete book.dataset.roomError;
    index=i;
    const page=data.diaries[i], day=page?.day ?? data.day;
    const date=new Date(day+"T00:00:00Z");
    const stamp=el("div","stamp",day.replaceAll("-"," . ")+"    星期"+"日一二三四五六"[date.getUTCDay()]);
    book.replaceChildren(stamp, el("span","moodMark","♡  "+(page?.mood ?? data.life.mood_label)),
      el("p","entry",page?.text ?? "今天的这一页还是空的。要不要和我一起，记下几件小事？"),
      el("div","signature","大肥鱼  𓆝"));
    prev.disabled=i+1>=data.diaries.length;
    next.disabled=i===0;
    count.textContent=page ? (data.diaries.length-i)+" / "+data.diaries.length : "今天";
  }
  async function load(make) {
    delete book.dataset.roomError;
    write.disabled=prev.disabled=next.disabled=true;
    book.textContent=make ? "正在写今天的手账…" : "正在翻页…";
    try {
      data=await diaryData(make);
      if (!book.isConnected) return;
      show(0);
      if (make) await update();
    } catch(e) { book.dataset.roomError="1"; book.textContent=roomError(e); }
    finally { write.disabled=false; }
  }
  await load(false);
}
function openBoard(type) {
  const desk = type === "desk_drawer", p = drawer(desk ? "书桌 · 今日工作" : "软木板 · 留言墙");
  const stats = el("div","stats");
  for (const [key,name] of Object.entries({matters:"活跃事项",todos:"我的待办",pending:"待审批记忆",backlog:"积压提醒"})) {
    const box = el("div","",name);
    box.append(el("b","",home.memory[key]));
    stats.append(box);
  }
  p.append(stats);
  if (desk) {
    p.append(el("p","hint","近 15 秒内的统计。请在活动大黑板查看待办明细。"));
    if (home.node.id.startsWith("desk_")) p.append(button("摸摸正在干活的大肥鱼",()=>{ closeDrawer(); act("pet"); },"heart","primary"));
    for (const n of home.config.nodes.filter(n=>["work","study","phone","alert"].includes(n.role)))
      p.append(button(n.label,()=>{ closeDrawer(); act("goto",{node_id:n.id}); },n.role));
    return;
  }
  const pins=el("div","pins"), date=new Date(home.now+28800000).toISOString().slice(0,10);
  const seed=Number(date.replaceAll("-",""));
  for (const [i,[label,content]] of [
    ["今日安排",home.memory.todos+" 项待办 · "+home.memory.matters+" 件事"],
    ["鱼的小发现","今晚，台灯的光像一小块蜂蜜。"],
    ["最近留言",home.notes.at(-1)?.text ?? "这里留给你的第一张便签。"],
  ].entries()) {
    const pin=el("div","pin");
    pin.style.transform="rotate("+(((seed*(i+3)+i*7)%9)-4)+"deg)";
    pin.append(el("b","",label),el("p","",content));
    pins.append(pin);
  }
  p.append(pins);
  diaryData().then(d=>{if (d.diaries[0]) pins.children[1].lastChild.textContent=d.diaries[0].text;}).catch(()=>{});
  const note = el("textarea");
  note.placeholder = "给小屋留句话…（Ctrl+Enter 快速贴上）"; note.maxLength = 240;
  const postNote = button("贴到留言墙",async()=>{
    const value = note.value.trim();
    if (!value) { toast("先写一句想留的话吧～"); note.focus(); return; }
    if (postNote.disabled) return;
    postNote.disabled = true;
    try { await act("talk",{text:value}); openBoard(type); }
    finally { postNote.disabled = false; }
  },"plus","primary");
  note.onkeydown = e => { if (!isComposingKey(e) && e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); postNote.click(); } };
  p.append(note, postNote);
  for (const n of [...home.notes].reverse()) {
    const entry = el("div","note");
    entry.append(el("small","",new Date(n.at).toLocaleString("zh-CN")),el("p","",n.text));
    p.append(entry);
  }
}
function field(label,obj,key,choices,refresh,options = {}) {
  const wrap = el("label","",label);
  const control = el(choices ? "select" : "input");
  if (choices) {
    for (const [value,text] of Object.entries(choices)) control.add(new Option(text,value));
  } else Object.assign(control,options);
  control.value = obj[key] ?? "";
  control.oninput = () => {
    const value = control.value;
    if (value === "") delete obj[key];
    else obj[key] = control.type === "number" ? Number(value) : value;
  };
  if (refresh) control.onchange = () => { control.oninput(); refresh(); };
  wrap.append(control);
  return wrap;
}
function check(label,obj,key) {
  const wrap = el("label","check"), input = el("input");
  input.type = "checkbox"; input.checked = !!obj[key];
  input.onchange = ()=>obj[key] = input.checked;
  wrap.append(input,label);
  return wrap;
}
const nodeOptions = () => Object.fromEntries(draft.nodes.map(n=>[n.id,n.label]));
function id() { return crypto.randomUUID(); }
async function save(preview) {
  try {
    // The workbench can edit these while this drawer stays open.
    const {config} = await api("flow");
    if (config.theme_id !== draft.theme_id) return toast("当前主题已更换，请重新打开工坊");
    const {quick_actions,auto_rules,auto_sync} = config;
    const result = await api("flow",{...draft,quick_actions,auto_rules,auto_sync});
    draft = result.config; library = result.media;
    if (preview) await act("goto",{node_id:preview});
    else await update();
    closeDrawer(); toast(preview ? "流程已保存，正在预览" : "小屋设置已保存");
  } catch (e) { toast(roomError(e), true); }
}
async function loadDraft() {
  const result = await api("flow");
  draft = result.config; library = result.media;
}
const spotActions = { interact:"互动", node:"跳转节点", lamp:"切换台灯", weather:"切换天气", board:"留言墙",
  diary:"手账本", desk_drawer:"工作抽屉", soul:"发送主会话指令", bubble:"显示气泡" };
async function startEditing() {
  if (!draft) await loadDraft();
  editing = true;
  document.body.classList.add("editing");
  drawer("编辑家具热区");
  selected = draft.hotspots[0];
  editSpot();
}
$("#edit").onclick = startEditing;
function editSpot() {
  drawSpots();
  const h = selected, p = $("#panel");
  p.replaceChildren(el("p","hint","拖动热区调整位置，拖右下角缩放。在空白处框选新建。"));
  if (h) {
    const picker = { id:h.id };
    p.append(field("当前热区",picker,"id",Object.fromEntries(draft.hotspots.map(s=>[s.id,s.label])),()=>{
      selected = draft.hotspots.find(s=>s.id === picker.id); editSpot();
    }),field("名称",h,"label",null,drawSpots),field("动作",h,"action_type",spotActions,()=>{
      if (h.action_type === "node") h.target_node ??= draft.nodes[0].id;
      if (h.action_type === "interact") h.interact_action ??= "pet";
      editSpot();
    }));
    if (h.action_type === "node") p.append(field("目标节点",h,"target_node",nodeOptions()));
    if (h.action_type === "interact") p.append(field("互动",h,"interact_action",gestures,editSpot));
    if (h.action_type === "bubble" || (h.action_type === "interact" && h.interact_action === "talk")) p.append(field("台词",h,"bubble"));
    if (h.action_type === "soul") p.append(field("点击时发送的指令",h,"send_to_soul"));
    p.append(button("删除此热区",()=>{ draft.hotspots = draft.hotspots.filter(s=>s!==h); selected = draft.hotspots[0]; editSpot(); },null,"danger"));
  }
  p.append(button("保存热区",()=>save(),"save","primary"));
}
function drag(e,move,finish) {
  e.preventDefault();
  function end(event) {
    window.removeEventListener("pointermove",move);
    window.removeEventListener("pointerup",end);
    window.removeEventListener("pointercancel",end);
    finish(event);
  }
  window.addEventListener("pointermove",move);
  window.addEventListener("pointerup",end);
  window.addEventListener("pointercancel",end);
}
const clamp = (n,min,max)=>Math.max(min,Math.min(n,max));
$("#spots").onpointerdown = e=>{
  if (!editing) return;
  const rect = $("#spots").getBoundingClientRect();
  const point = ev=>[clamp((ev.clientX-rect.left)/rect.width,0,1),clamp((ev.clientY-rect.top)/rect.height,0,1)];
  const [x,y] = point(e), target = e.target.closest("button"), resize = e.target.tagName === "EM";
  if (!target && draft.hotspots.length >= 24) return toast("最多可设置 24 个热区");
  const h = target ? draft.hotspots.find(s=>s.id === target.dataset.hotspot) :
    {id:id(),label:"新热区",x,y,w:0,h:0,action_type:"bubble",bubble:"你好呀～"};
  if (!target) draft.hotspots.push(h);
  const start = {...h};
  selected = h; editSpot();
  const box = $("#spots .chosen");
  drag(e,ev=>{
    const [u,v] = point(ev);
    if (!target) Object.assign(h,{x:Math.min(u,x),y:Math.min(v,y),w:Math.abs(u-x),h:Math.abs(v-y)});
    else if (resize) { h.w = clamp(start.w+u-x,.025,1-h.x); h.h = clamp(start.h+v-y,.025,1-h.y); }
    else { h.x = clamp(start.x+u-x,0,1-h.w); h.y = clamp(start.y+v-y,0,1-h.h); }
    setBox(box,h);
  },()=>{
    if (!target && (h.w < .015 || h.h < .015)) { draft.hotspots.pop(); selected = draft.hotspots[0]; }
    editSpot();
  });
};

const sceneNames = { "pose-bed-rest":"躺床发呆", "pose-bed-phone":"趴床玩手机", "pose-bed-sleep":"盖被安睡",
  "pose-bed-happy":"开心互动", "pose-desk-work":"书桌办公", "pose-desk-study":"书桌写手账", "pose-desk-neutral":"书桌小歇",
  "pose-desk-alert":"要紧提醒", "room-day":"晴日空房", "room-night-off":"雨夜空房", "room-night-lamp":"暖灯空房",
  "overlay-lamp":"暖光图层", "overlay-day-window":"日光窗景图层" };
function mediaLabel(src) {
  const file = src.split("/").pop();
  return sceneNames[file.replace(".webp","")] || file;
}
function thumbnail(media,controls = false) {
  const video = media.media_kind === "video", item = el(video?"video":"img");
  if (video) { item.controls = controls; item.muted = true; item.preload = "metadata"; item.playsInline = true; }
  else item.alt = mediaLabel(media.src);
  item.src = url(media.src,draft.theme_id);
  return item;
}
const tabs = { flow:"画布流程图", media:"素材库", themes:"主题包", settings:"偏好设置" };
$("#studio").onclick = async ()=>{
  await loadDraft();
  selected = draft.nodes.find(n=>n.id === home.node.id) ?? draft.nodes[0];
  drawer("小屋工坊","studio");
  showTab("flow");
};
function showTab(key) {
  tab = key;
  $("#tabs").replaceChildren(...Object.entries(tabs).map(([name,label])=>
    button(label,()=>showTab(name),name,name === key ? "selected" : "")));
  const p = $("#panel");
  p.className = ""; p.replaceChildren();
  if (key === "flow") graph(p);
  if (key === "media") mediaTab(p);
  if (key === "themes") themesTab(p);
  if (key === "settings") {
    const prefs = el("div","stack"), mode = {weather:home.weather};
    prefs.style.maxWidth = "480px";
    prefs.append(field("主题名",draft,"theme_name"),field("画面叠化时间（毫秒，0–2000）",draft,"crossfade_ms",null,null,{type:"number",min:0,max:2000}),
      check("显示底部气泡",draft,"show_bubble"),field("默认天气",mode,"weather",weatherNames),
      button("编辑家具热区",startEditing,"select"),button("保存设置",async()=>{
        if (mode.weather !== home.weather) await act("weather",mode);
        await save();
      },"save","primary"));
    p.append(prefs);
  }
}
function graph(panel) {
  panel.className = "graph";
  let zoom = 1;
  const space = el("div","space"), viewport = el("div","viewport"), board = el("div"), inspector = el("div","stack inspector");
  board.id = "graph"; viewport.append(board); space.append(viewport,inspector);
  panel.append(row(button("新增节点",()=>{
    if (draft.nodes.length >= 30) return toast("最多 30 个节点");
    const base = draft.nodes[0];
    selected = {id:id(),role:"action",label:"新动作",src:base.src,media_kind:base.media_kind,loop:false,duration_sec:5,
      x:Math.round(viewport.scrollLeft/zoom+30),y:Math.round(viewport.scrollTop/zoom+25)};
    draft.nodes.push(selected); draw();
  },"plus"),el("span","hint","拖动节点排布，从右侧圆点拖到目标节点连线"),el("span","spacer"),
  button("保存流程",()=>save(),"save","primary")),space);
  function fit() {
    zoom = clamp(Math.min(viewport.clientWidth/798, viewport.clientHeight/605),.62,1);
    board.style.zoom = zoom;
  }
  fit();
  const observer = new ResizeObserver(() => requestAnimationFrame(()=>{ if (viewport.isConnected) fit(); else observer.disconnect(); }));
  observer.observe(viewport);
  function wires() {
    const layer = svg("svg",{}), defs = svg("defs",{}), marker = svg("marker",{id:"arrow",viewBox:"0 0 10 10",refX:9,refY:5,markerWidth:5,markerHeight:5,orient:"auto-start-reverse"});
    marker.append(svg("path",{ d:"M0 0L10 5L0 10Z",fill:"#9caee6" })); defs.append(marker); layer.append(defs);
    board.querySelector("svg")?.remove(); board.prepend(layer);
    for (const e of draft.edges) {
      const a = draft.nodes.find(n=>n.id === e.from), b = draft.nodes.find(n=>n.id === e.to);
      const dx = b.x-a.x, dy = b.y-a.y;
      const x = a.x+164, y = a.y+39, u = b.x, v = b.y+39;
      let d;
      if (Math.abs(dx) < 120 && Math.abs(dy) > 78) {
        const start = a.y+(dy>0 ? 78 : 0), end = b.y+(dy>0 ? 0 : 78);
        d = "M"+(a.x+82)+","+start+" C"+(a.x+82)+","+(start+end)/2+" "+(u+82)+","+(start+end)/2+" "+(u+82)+","+end;
      } else if (Math.abs(dx) > 410) {
        // Bypass the middle column using separate lanes for the return trip.
        const above = Math.min(a.y,b.y)<150, offset = dx>0 ? 58 : 105;
        const via = above ? Math.max(8,Math.min(...draft.nodes.map(n=>n.y))-(dx>0?36:19)) :
          Math.max(...draft.nodes.map(n=>n.y))+ (dx>0?96:112);
        const start = a.y+(above?0:78), end = b.y+(above?0:78), ax = a.x+offset, bx = b.x+offset;
        const sign = Math.sign(dx);
        d = "M"+ax+","+start+" Q"+ax+","+via+" "+(ax+sign*26)+","+via+" H"+(bx-sign*26)+" Q"+bx+","+via+" "+bx+","+end;
      } else if (dx>0) {
        d = "M"+x+","+y+" C"+(x+55)+","+y+" "+(u-55)+","+v+" "+(u-5)+","+v;
      } else {
        const above = dy>0, side = above ? -1 : 1;
        const via = (above ? Math.min(a.y,b.y)-19 : Math.max(a.y,b.y)+97);
        const ax = a.x+35, bx = u+132;
        d = "M"+ax+","+(y+side*39)+" Q"+ax+","+via+" "+(ax-19)+","+via+" H"+(bx+19)+" Q"+bx+","+via+" "+bx+","+(v+side*39);
      }
      const line = svg("path",{ d, class:"link"+(selected===e?" chosen":""), "marker-end":"url(#arrow)" });
      const title = svg("title",{}); title.textContent = a.label+" → "+b.label;
      line.append(title); line.onclick = ()=>{selected=e; draw();}; layer.append(line);
      if (e.label) {
        const text = svg("text",{x:(x+u)/2,y:(y+v)/2-6,"text-anchor":"middle"});
        const mid = line.getPointAtLength(line.getTotalLength()/2);
        text.setAttribute("x",mid.x); text.setAttribute("y",mid.y-6);
        text.textContent = e.label; layer.append(text);
      }
    }
  }
  function removeNode(n) {
    const remaining = draft.nodes.filter(x=>x!==n);
    if (!remaining.some(x=>x.role === "wait" && x.loop)) return toast("请先保留一个循环等待节点");
    if (draft.quick_actions.some(q=>q.node_id===n.id) || draft.auto_rules.some(r=>r.node_id===n.id) ||
      draft.hotspots.some(h=>h.action_type==="node" && h.target_node===n.id)) return toast("请先修改引用此节点的快捷按钮、自动规则或热区");
    draft.nodes = remaining; draft.edges = draft.edges.filter(e=>e.from!==n.id && e.to!==n.id);
    selected = remaining[0]; draw();
  }
  function inspect() {
    const n = selected;
    inspector.replaceChildren();
    if (draft.edges.includes(n)) {
      inspector.append(el("h3","","连线设置"),field("起点",n,"from",nodeOptions(),draw),field("终点",n,"to",nodeOptions(),draw),
        field("连线名称",n,"label",null,wires),button("删除连线",()=>{
          draft.edges = draft.edges.filter(e=>e!==n); selected = draft.nodes[0]; draw();
        },null,"danger"));
      return;
    }
    const choices = Object.fromEntries(library.map(m=>[m.src,mediaLabel(m.src)]));
    const lamp = { mode:n.lamp_default === undefined ? "keep" : n.lamp_default?"on":"off" };
    inspector.append(el("h3","","节点设置"),field("名称",n,"label",null,drawCards),
      row(field("角色",n,"role",roles,drawCards),field("台灯默认",lamp,"mode",{keep:"沿用",on:"开灯",off:"关灯"},()=>{
        n.lamp_default = lamp.mode === "keep" ? undefined : lamp.mode === "on";
      })),field("场景素材",n,"src",choices,()=>{
        n.media_kind = library.find(m=>m.src===n.src).media_kind; drawCards();
      }),row(check("循环播放",n,"loop"),field("时长（秒）",n,"duration_sec",null,null,{type:"number",min:.01,step:.1,placeholder:"自动"})),
      field("兜底气泡",n,"prompt_bubble"),
      row(button("跳转预览",()=>save(n.id),"save","primary"),button("删除节点",()=>removeNode(n),null,"danger")),
      el("small","","预览会保存整张画布。动作与过渡始终只播放一次。"));
    const outgoing = draft.edges.filter(e=>e.from===n.id);
    if (outgoing.length) inspector.append(el("h3","","出边 · "+outgoing.length));
    for (const e of outgoing) inspector.append(button("→ "+nodeOptions()[e.to],()=>{selected=e; draw();}));
  }
  function size() {
    board.style.width = Math.max(...draft.nodes.map(n=>n.x+198))+"px";
    board.style.height = Math.max(...draft.nodes.map(n=>n.y+150))+"px";
  }
  function drawCards() {
    board.querySelectorAll(".node").forEach(n=>n.remove());
    size();
    for (const n of draft.nodes) {
      const card = el("div","node"), text = el("div"), anchor = el("i","output");
      card.classList.toggle("active",n.id===home.node.id); card.classList.toggle("chosen",selected===n);
      card.dataset.id = n.id; card.tabIndex = 0;
      card.style.left = n.x+"px"; card.style.top = n.y+"px";
      text.append(el("strong","",n.label),el("small","",roles[n.role]));
      card.append(el("i"),thumbnail(n),text,anchor);
      card.onkeydown = e=>{ if (!isComposingKey(e) && e.key==="Enter") {selected=n; draw();} };
      card.onpointerdown = e=>{
        if (e.target===anchor) {
          const line = svg("line",{x1:n.x+164,y1:n.y+39,x2:n.x+164,y2:n.y+39,stroke:"#9ee9db","stroke-width":2});
          board.querySelector("svg").append(line);
          drag(e,ev=>{
            const rect = board.getBoundingClientRect();
            line.setAttribute("x2",(ev.clientX-rect.left)/zoom); line.setAttribute("y2",(ev.clientY-rect.top)/zoom);
          },ev=>{
            line.remove();
            const to = document.elementFromPoint(ev.clientX,ev.clientY)?.closest(".node")?.dataset.id;
            if (!to || n.id===to) return;
            if (draft.edges.length>=60) return toast("最多 60 条连线");
            selected = draft.edges.find(link=>link.from===n.id && link.to===to);
            if (!selected) { selected = {id:id(),from:n.id,to,label:""}; draft.edges.push(selected); }
            draw();
          });
          return;
        }
        selected = n;
        board.querySelectorAll(".node").forEach(c=>c.classList.toggle("chosen",c===card));
        inspect(); wires();
        const x=n.x,y=n.y;
        drag(e,ev=>{
          n.x = clamp(Math.round(x+(ev.clientX-e.clientX)/zoom),10,10000);
          n.y = clamp(Math.round(y+(ev.clientY-e.clientY)/zoom),26,10000);
          card.style.left=n.x+"px"; card.style.top=n.y+"px"; size(); wires();
        },()=>{});
      };
      board.append(card);
    }
  }
  function draw() { drawCards(); wires(); inspect(); }
  draw();
}
function uploader(label,accept,path,done) {
  const file = el("input"); file.type = "file"; file.accept = accept;
  const btn = button(label,()=>file.click(),"plus","primary");
  file.onchange = async ()=>{
    const item = file.files[0];
    if (!item) return;
    if (item.size > (path==="media/upload"?24:81)*1024*1024) return toast("文件过大，请缩小后重试");
    btn.disabled = true;
    try {
      const data_base64 = await new Promise((resolve,reject)=>{
        const reader = new FileReader();
        reader.onload = ()=>resolve(reader.result.split(",")[1]);
        reader.onerror = ()=>reject(reader.error);
        reader.readAsDataURL(item);
      });
      await api(path,{filename:item.name,data_base64});
      await done(); toast("已添加到小屋工坊");
    } catch (e) { toast(roomError(e), true); }
    finally { btn.disabled = false; file.value = ""; }
  };
  return btn;
}
function mediaTab(p) {
  const grid = el("div","grid");
  const refresh = async()=>{ library = (await api("media/list")).media; showTab("media"); };
  p.append(row(uploader("上传素材",".mp4,.webm,.png,.jpg,.jpeg,.webp","media/upload",refresh),
    el("small","","图片或视频，每个文件最多 24 MiB")),grid);
  for (const m of library) {
    const card = el("div","tile stack");
    card.append(thumbnail(m,true),el("strong","",mediaLabel(m.src)));
    if (m.src.startsWith("custom-assets/")) card.append(button("删除素材",async()=>{
      const user = draft.nodes.find(n=>n.src===m.src);
      if (user) return toast("节点「"+user.label+"」正在使用此素材");
      try { await api("media/delete",{file:m.src.slice(14)}); await refresh(); }
      catch (e) { toast(roomError(e), true); }
    },null,"danger"));
    else card.append(el("small","",m.media_kind==="builtin" ? "内置场景" : "主题素材"));
    grid.append(card);
  }
}
async function themesTab(p) {
  const result = await api("themes");
  if (tab!=="themes") return;
  const grid = el("div","grid"), link = el("a","","导出当前主题");
  link.href = apiRoot+"themes/export"; link.download = "dafeiyu-bedroom.zip";
  p.append(row(uploader("导入主题包",".zip,.fishtheme","themes/import",()=>showTab("themes")),link),
    el("p","hint","支持本地 ZIP 和 fish-house 主题。切换会替换当前流程，想保留修改请先保存并导出。"),grid);
  for (const t of result.themes) {
    const card = el("div","tile stack"), img = el("img"), active = t.theme_id===result.current;
    img.alt = t.theme_name;
    img.src = t.cover ? url(t.cover,t.theme_id) : "scenes/room-night-off.webp";
    const apply = button(active?"重新应用":"应用主题",async()=>{
      await api("themes/apply",{theme_id:t.theme_id}); await update(); closeDrawer();
    },null,"primary");
    const buttons = row(apply);
    if (!active && t.theme_id!=="builtin-bedroom") buttons.append(button("删除",async()=>{
      await api("themes/delete",{theme_id:t.theme_id}); showTab("themes");
    },null,"danger"));
    card.append(img,el("strong","",t.theme_name),el("small","",(active?"正在使用 · ":"")+t.node_count+" 个节点"),buttons);
    grid.append(card);
  }
}
async function poll() {
  if (document.hidden || pollBusy) return;
  pollBusy = true;
  try { await update(); } finally { pollBusy = false; }
}
// Preserve the standalone room's existing script entry points after switching to ES modules.
if (!embedded) Object.assign(window, { api, act });
if (wallpaper) poll(); else act("visit");
setInterval(poll,1500);
document.addEventListener("visibilitychange", () => {
  motion?.setActive(!document.hidden);
  poll();
});
