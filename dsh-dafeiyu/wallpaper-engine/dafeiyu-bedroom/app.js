"use strict";
const $ = selector => document.querySelector(selector);
const prefs = {
  syncenabled:true, syncurl:"http://127.0.0.1:47321", showbubble:true, showhud:true, showclock:true,
  weatheroverride:"follow", fitmode:"cover", interactive:true, rainaudio:false, rainvolume:25, motionenabled:true,
};
const weatherLabels = { rain:"听，雨又落到玻璃上啦。", clear:"一起数星星吧～", snow:"下雪了，窗外好安静。", day:"把阳光也请进来吧！" };
const restBySky = { rain:"听着窗外雨声发会儿呆～", clear:"窗外星星亮着，发会儿呆～", snow:"窗外飘雪了，盖好小毯子～", day:"阳光刚好，晒晒尾巴～" };
const react = createReactions();
let view, paused = false, active = false, request, pollTimer, frame, clockTimer, particleTimer;
let shown, loading, lampPreview, skyPreview, lastPingSeq, pingCount = 0, frameCount = 0, lastBubble = "";
let bubbleTimer, diaryTimer, audio, gain, nextFrame = 0, failures = 0;
let connState = "connecting", lastOnlineAt = 0, firstFailAt = 0, lastOnlineView = null;
const motion = typeof createMotionPlayer === "function" ? createMotionPlayer({
  container: $("#motion"),
  getManifest: () => window.DAFEIYU_MOTION,
  resolveUrl: src => src,
  isActive: () => active,
  onState: () => { if (view) effects(); },
}) : null;
const night = () => {
  const now = new Date(), minutes = now.getHours()*60 + now.getMinutes();
  return minutes < 420 || minutes >= 1050;
};
function localStandby(label = "待连接") {
  const sleep = new Date().getHours() < 7;
  return { online:false, conn_label:label, node_id:sleep ? "bed_sleep" : "bed_rest", role:sleep ? "sleep" : "wait",
    src:sleep ? "scenes/pose-bed-sleep.webp" : "scenes/pose-bed-rest.webp", media_kind:"builtin",
    weather:"auto", lamp:!sleep && night(), crossfade_ms:650, mood:65, energy:55,
    bubble:sleep ? "盖好小被子，晚安……" : night() ? "听着窗外雨声发会儿呆～" : "阳光刚好，晒晒尾巴～" };
}
function offlineSleep() {
  return { online:false, conn_label:"已离线", node_id:"bed_sleep", role:"sleep",
    src:"scenes/pose-bed-sleep.webp", media_kind:"builtin",
    weather:"auto", lamp:false, crossfade_ms:650, mood:60, energy:60,
    bubble:"大肥鱼离线休息中，盖好小被子睡会儿…" };
}
function offline() {
  return connState === "offline" ? offlineSleep() : localStandby("待连接");
}
function localBase() {
  const value = String(prefs.syncurl).trim();
  if (!/^http:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}\/?$/i.test(value)) return "";
  try {
    const url = new URL(value);
    return url.port === "0" ? "" : url.origin;
  } catch { return ""; }
}
function mediaSource(state) {
  if (state.media_kind === "builtin") return /^scenes\/[a-z0-9-]+\.webp$/i.test(state.src) ? state.src : "";
  if (!["video","image"].includes(state.media_kind) || !state.media_url?.startsWith("/api/wallpaper/media?")) return "";
  const base = localBase();
  return base && base + state.media_url;
}
function stopLayer(layer) {
  layer.onload = layer.oncanplay = layer.onerror = null;
  layer.remove();
  if (layer instanceof HTMLVideoElement) {
    layer.pause();
    layer.removeAttribute("src");
    layer.load();
  }
}
function play(layer) {
  if (layer instanceof HTMLVideoElement && active) layer.play().catch(()=>{});
}
function displayMedia(state) {
  const src = mediaSource(state);
  if (!src) return;
  const effPose = state.visual_pose || state.node_id;
  motion?.setTarget(effPose, state.media_kind === "builtin" && prefs.motionenabled, state.src);
  if (loading?.dataset.src === src) return;
  if (loading) { stopLayer(loading); loading = null; }
  if (shown?.dataset.src === src) return;
  const video = state.media_kind === "video";
  const layer = document.createElement(video ? "video" : "img");
  if (state.media_kind !== "builtin") layer.crossOrigin = "anonymous";
  loading = layer;
  layer.dataset.src = src;
  const reveal = () => {
    if (layer !== loading) return;
    layer.onload = layer.oncanplay = null;
    const previous = shown;
    loading = null;
    shown = layer;
    play(layer);
    const ms = Math.max(0, Math.min(2000, state.crossfade_ms ?? 450));
    $("#layers").style.setProperty("--fade",ms+"ms");
    if (previous) {
      previous.className = "previous";
      setTimeout(()=>stopLayer(previous),ms+30);
    }
    void layer.offsetWidth;
    layer.className = "visible";
  };
  layer.onerror = () => {
    if (layer !== loading && layer !== shown) return;
    const wasLoading = layer === loading;
    if (wasLoading) loading = null;
    if (layer === shown) shown = null;
    stopLayer(layer);
    // Only degrade if this failed layer is still the active target; a stale custom layer must never cancel a newer view (e.g. offline sleep).
    if (state.media_kind !== "builtin" && (wasLoading || (!loading && view && mediaSource(view) === src))) {
      displayMedia({ ...view, media_kind:"builtin", src:"scenes/pose-bed-rest.webp" });
    }
  };
  if (video) {
    layer.loop = layer.muted = layer.playsInline = true;
    layer.preload = "auto";
    layer.oncanplay = reveal;
  } else { layer.alt = ""; layer.onload = reveal; }
  $("#layers").append(layer);
  layer.src = src;
}
function sky() {
  const mode = skyPreview ?? (prefs.weatheroverride === "follow" ? view.weather : prefs.weatheroverride);
  return mode in weatherLabels ? mode : night() ? "rain" : "day";
}
function light() { return lampPreview ?? view.lamp; }
function rainSound() {
  const on = active && prefs.rainaudio && sky() === "rain";
  if (on && !audio && window.AudioContext) {
    audio = new AudioContext();
    const buffer = audio.createBuffer(1,audio.sampleRate*5,audio.sampleRate);
    const samples = buffer.getChannelData(0);
    for (let i=0;i<samples.length;i++) samples[i] = Math.random()*2-1;
    const source = audio.createBufferSource(), filter = audio.createBiquadFilter();
    source.buffer = buffer;
    source.loop = true;
    filter.type = "lowpass";
    filter.frequency.value = 1350;
    gain = audio.createGain();
    gain.gain.value = 0;
    source.connect(filter).connect(gain).connect(audio.destination);
    source.start();
  }
  if (!audio) return;
  gain.gain.setTargetAtTime(on ? Math.min(100,Math.max(0,prefs.rainvolume))*.0018 : 0,audio.currentTime,.22);
  if (on && audio.state === "suspended") audio.resume().catch(()=>{});
  if (!active && audio.state === "running") audio.suspend().catch(()=>{});
}
function effects() {
  const builtin = view.media_kind === "builtin", day = builtin && sky() === "day";
  const effPose = view.visual_pose || view.node_id;
  const neutral = effPose === "desk_neutral";
  const desk = (!neutral && /desk-|night-lamp/.test(view.src));
  const study = !neutral && view.role === "study", phone = view.node_id === "bed_phone";
  const mState = motion?.status();
  const supine = mState?.poseId === "bed_phone_supine";
  $("#scene").classList.toggle("desk",desk || neutral);
  $("#scene").classList.toggle("motion-transition", mState?.phase === "transition");
  $("#lamp").classList.toggle("on",builtin && !desk && light());
  $("#cool").classList.toggle("on",builtin && desk && !light());
  $("#sun").classList.toggle("on",day);
  $("#rays").classList.toggle("on",day);
  $("#weather").hidden = !builtin;
  $("#phonePing").classList.toggle("held",phone && !supine);
  $("#phonePing").classList.toggle("supine",phone && supine);
  const glow = $("#glow"), point = study ? [69,13] : desk ? [79,29] : phone ? (supine ? [45,44] : [43,56]) : [29,67];
  glow.hidden = !builtin || neutral || (study ? !light() : !["wait","phone","work","alert"].includes(view.role));
  glow.classList.toggle("amber",study);
  glow.style.setProperty("--x",point[0]+"%");
  glow.style.setProperty("--y",point[1]+"%");
  rainSound();
}
function speak(text) {
  clearTimeout(bubbleTimer);
  $("#bubble span").textContent = text ?? "";
  $("#bubble").classList.toggle("show",!!text && prefs.showbubble);
  bubbleTimer = setTimeout(()=>$("#bubble").classList.remove("show"),7400);
}
function bubbleFor(state) {
  if (!state?.bubble) return "";
  if (state.node_id === "bed_rest" && state.bubble === "听着窗外雨声发会儿呆～") return restBySky[sky()] ?? state.bubble;
  return state.bubble;
}
function render(next) {
  const changed = !view || view.online !== next.online || view.node_id !== next.node_id ||
    (view.visual_pose || "") !== (next.visual_pose || "") || view.src !== next.src;
  if (changed || view.lamp !== next.lamp) lampPreview = undefined;
  if (!view || view.online !== next.online || view.weather !== next.weather) skyPreview = undefined;
  if (!next.online && view?.online) $("#diary").hidden = true;
  view = next;
  document.body.classList.toggle("online",view.online);
  $("#connection").textContent = view.online ? "实时联动" : (view.conn_label || (connState === "offline" ? "已离线" : "待连接"));
  $("#status").textContent = view.online ? view.status_text : "";
  $("#counts").hidden = !view.online;
  $("#matters").textContent = view.counts?.matters ?? 0;
  $("#todos").textContent = view.counts?.todos ?? 0;
  displayMedia(view);
  effects();
  const speech = bubbleFor(view);
  if (changed || (speech && speech !== lastBubble)) {
    lastBubble = speech;
    speak(speech);
  } else if (!speech && lastBubble) {
    lastBubble = "";
    speak("");
  }
  if (view.online && lastPingSeq !== undefined && view.phone_ping_seq > lastPingSeq) {
    pingCount++;
    const ring = $("#phonePing");
    ring.classList.remove("ping");
    void ring.offsetWidth;
    if (view.media_kind === "builtin") ring.classList.add("ping");
    if (!changed) speak("叮，手机亮了一下～");
  }
  if (view.online) lastPingSeq = view.phone_ping_seq;
}
async function poll() {
  const base = localBase();
  if (!active || !prefs.syncenabled || !base) return;
  const controller = new AbortController();
  request = controller;
  const timeout = setTimeout(()=>controller.abort(),1550);
  let next, disabledByGateway = false, failed = false;
  try {
    const response = await fetch(base+"/api/wallpaper/state",{
      cache:"no-store", credentials:"omit", redirect:"error", signal:controller.signal,
    });
    if (response.ok) {
      const state = await response.json();
      if (state.ok === true && state.enabled === false) {
        disabledByGateway = true;
      } else if (state.service === "dafeiyu-wallpaper" && state.enabled && state.online && mediaSource(state)) {
        next = state;
      } else {
        failed = true;
      }
    } else failed = true;
  } catch {
    if (request === controller && active) failed = true;
  } finally { clearTimeout(timeout); }
  if (request !== controller || !active) return;
  request = undefined;

  if (next) {
    if (connState === "offline" || connState === "disabled") lastPingSeq = undefined;
    failures = 0;
    firstFailAt = 0;
    lastOnlineAt = Date.now();
    connState = "online";
    lastOnlineView = next;
    render(next);
    pollTimer = setTimeout(poll, 1800);
    return;
  }
  if (disabledByGateway) {
    failures = 0;
    firstFailAt = 0;
    lastPingSeq = undefined;
    connState = "disabled";
    lastOnlineView = null;
    render(localStandby("待连接"));
    pollTimer = setTimeout(poll, 1800);
    return;
  }
  if (failed) {
    failures++;
    const nowMs = Date.now();
    if (!firstFailAt) firstFailAt = nowMs;
    const refMs = lastOnlineAt || firstFailAt;
    if (failures >= 3 && nowMs - refMs >= 5000) {
      connState = "offline";
      render(offlineSleep());
      pollTimer = setTimeout(poll, Math.min(15000, 1800 * 2 ** Math.min(4, failures - 2)));
      return;
    }
    if (lastOnlineView) {
      connState = "suspect";
      // Hold last valid pose silently during 1-2 transient blips.
    } else {
      connState = "connecting";
      render(localStandby("待连接"));
    }
    pollTimer = setTimeout(poll, 1800);
  }
}
function sync() {
  clearTimeout(pollTimer);
  const old = request;
  request = undefined;
  old?.abort();
  if (!active) return;
  if (!prefs.syncenabled || !localBase()) {
    failures = 0;
    firstFailAt = 0;
    connState = "disabled";
    lastOnlineView = null;
    render(localStandby("待连接"));
    return;
  }
  poll();
}

const canvas = $("#weather"), ctx = canvas.getContext("2d");
// Draw only the window crop, with the room's original 1344 × 756 coordinates.
ctx.translate(-150,0);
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
  frame = requestAnimationFrame(weatherFrame);
  if (canvas.hidden || time+.5 < nextFrame) return;
  const step = 1000/60;
  nextFrame = Math.max(nextFrame+step,time+step/2);
  frameCount++;
  ctx.clearRect(150,0,500,280);
  const t = time/1000, mode = sky();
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
      if (mode !== "rain" || i > 160 - (view.mood ?? 50)*.38) continue;
      if (i<18) {
        ctx.globalAlpha = .4+.3*Math.sin(t+f.p);
        haze(x,90+f.y*137,9,i%2 ? "#ffbfbf" : "#b2eaff");
        ctx.globalAlpha = 1;
      }
      const drip = i<34, y = (f.y*305+t*f.speed*(drip?17+(view.energy ?? 55)*.13:460))%305-15;
      const left = x-y*(drip ? .018 : .14);
      ctx.strokeStyle = drip ? "#d7ebff62" : "#e6f5ff40";
      ctx.lineWidth = drip ? 1.5 : .9;
      ctx.beginPath(); ctx.moveTo(left,y);
      ctx.lineTo(left+(drip ? .2 : 2.6)*f.speed,y-(drip?10:19)*f.speed); ctx.stroke();
      if (drip) dot(left,y,1.6,"#def4ff9c");
    }
  }
  ctx.restore();
}

function particle(text,x,y) {
  const p = document.createElement("b");
  p.textContent = text;
  p.style.cssText = "left:"+x+"%;top:"+y+"%";
  $("#particles").append(p);
  const sleep = text !== "♥";
  if (sleep) p.className = "zzz";
  const drift = (Math.random()-.45)*80;
  p.animate([{ opacity:0, transform:"scale(.45)" },{ opacity:1, offset:.26 },
    { opacity:0, transform:"translate("+drift+"px,-10vh) scale(1.15)" }],{
      duration:sleep ? 3200 : 1450, easing:"ease-out",
    }).onfinish = ()=>p.remove();
}
function clock() {
  const now = new Date();
  $("#time").textContent = now.toTimeString().slice(0,5);
  $("#date").textContent = (now.getMonth()+1)+"月"+now.getDate()+"日　星期"+"日一二三四五六"[now.getDay()];
  if (connState === "connecting" || connState === "disabled") render(localStandby("待连接"));
  else effects();
}
$("#spots").onclick = event => {
  if (!prefs.interactive || !active) return;
  event.target?.blur?.();
  if (event.target.id !== "nightstand") $("#diary").hidden = true;
  switch (event.target.id) {
    case "lampSpot":
      lampPreview = !light();
      speak(lampPreview ? "给你留一盏暖暖的小灯～" : view.role === "study" ? "诶，我还在写呢……" : "关好台灯啦。");
      break;
    case "windowSpot": {
      const modes = Object.keys(weatherLabels);
      skyPreview = modes[(modes.indexOf(sky())+1)%modes.length];
      speak(weatherLabels[skyPreview]);
      break;
    }
    case "fishSpot": {
      const rect = $("#scene").getBoundingClientRect();
      const x = (event.clientX-rect.left)*100/rect.width, y = (event.clientY-rect.top)*100/rect.height;
      const sleepy = view.role === "sleep";
      for (let i=-1;i<=1;i++) particle(sleepy ? "Zzz" : "♥",x+i*1.5,y+Math.abs(i)*1.8);
      if (!sleepy) motion?.playAction("bed_happy");
      speak(react(sleepy ? "sleep" : "bed"));
      break;
    }
    case "nightstand":
      clearTimeout(diaryTimer);
      $("#entry").textContent = view.diary_preview || "这一页还空着。等我写好手账，再来翻翻吧。";
      $("#diary").hidden = !$("#diary").hidden;
      if (!$("#diary").hidden) diaryTimer = setTimeout(()=>$("#diary").hidden = true,8000);
      break;
  }
  effects();
};
$("#diary").onclick = ()=>$("#diary").hidden = true;
document.addEventListener("keydown", e => { if (e.key === "Escape") $("#diary").hidden = true; });
document.addEventListener("click", e => { if (!$("#diary").hidden && !e.target.closest("#diary,#nightstand")) $("#diary").hidden = true; });
function activity() {
  const running = !paused && !document.hidden;
  if (running === active) return;
  active = running;
  document.body.classList.toggle("paused",!active);
  cancelAnimationFrame(frame);
  clearInterval(clockTimer);
  clearInterval(particleTimer);
  if (active) {
    clock();
    play(shown);
    motion?.setActive(true);
    frame = requestAnimationFrame(weatherFrame);
    clockTimer = setInterval(clock,1000);
    particleTimer = setInterval(()=>{
      if (view.media_kind !== "builtin") return;
      if (view.role === "sleep") particle("Zzz",35,39);
      if (view.role === "action") particle("♥",40,35);
    },2250);
  } else {
    motion?.setActive(false);
    for (const video of document.querySelectorAll("video")) video.pause();
    rainSound();
  }
  sync();
}
window.wallpaperPropertyListener = {
  applyUserProperties(values) {
    const previousUrl = prefs.syncurl, wasEnabled = prefs.syncenabled;
    for (const key of Object.keys(prefs)) if (values[key]?.value !== undefined) prefs[key] = values[key].value;
    if (values.weatheroverride) skyPreview = undefined;
    document.body.classList.toggle("contain",prefs.fitmode === "contain");
    $("#clock").hidden = !prefs.showclock;
    $("#hud").hidden = !prefs.showhud;
    $("#spots").hidden = !prefs.interactive;
    if (!prefs.interactive) {
      lampPreview = skyPreview = undefined;
      $("#diary").hidden = true;
    }
    if (values.showbubble) { lastBubble = bubbleFor(view); speak(lastBubble); }
    if (values.motionenabled && view) displayMedia(view);
    if (previousUrl !== prefs.syncurl || wasEnabled !== prefs.syncenabled) {
      lastPingSeq = undefined;
      failures = 0;
      firstFailAt = 0;
      lastOnlineAt = 0;
      lastOnlineView = null;
      connState = prefs.syncenabled && localBase() ? "connecting" : "disabled";
      render(offline());
      sync();
    }
    effects();
  },
  setPaused(value) { paused = value; activity(); },
};
window.__wallpaperDebug = () => ({
  ready:!!shown && !loading, online:view.online, connState, failures, nodeId:view.node_id, visualPose:view.visual_pose ?? null,
  mediaKind:view.media_kind, weather:sky(), lamp:light(), frames:frameCount, paused:!active, phonePingSeq:lastPingSeq, pingCount,
  diaryOpen:!$("#diary").hidden, showClock:!$("#clock").hidden, showHud:!$("#hud").hidden,
  motion: motion?.status() ?? null,
});
render(offline());
document.addEventListener("visibilitychange",activity);
window.addEventListener("DOMContentLoaded",activity);
