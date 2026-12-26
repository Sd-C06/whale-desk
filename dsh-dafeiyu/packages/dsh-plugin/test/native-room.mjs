import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { until } from "./support.mjs";

// A real-time Edge run, independent from the original virtual-time regression.
// Each page gets a fresh browser profile under the disposable Desktop profile.
export async function withEdge(name, exercise, { deviceScaleFactor } = {}) {
  const dir = join(process.cwd(), name+"-edge");
  const child = spawn(process.env.M6_BROWSER, ["--headless",
    ...(deviceScaleFactor ? ["--force-device-scale-factor=" + deviceScaleFactor] : []), "--no-first-run", "--no-default-browser-check",
    "--disable-background-networking", "--disable-extensions", "--no-proxy-server", "--enable-unsafe-swiftshader",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--window-size=1440,1060",
    "--user-data-dir=" + dir, "--remote-debugging-port=0", "about:blank"], { windowsHide: true, stdio: "ignore" });
  const exited = once(child, "exit");
  let socket, seq = 0;
  const requests = new Map(), errors = [];
  function call(method, params = {}) {
    const id = ++seq;
    const result = Promise.withResolvers();
    requests.set(id, result);
    socket.send(JSON.stringify({ id, method, params }));
    return result.promise;
  }
  async function run(expression) {
    const reply = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    assert.equal(reply.exceptionDetails, undefined, reply.exceptionDetails?.exception?.description);
    return reply.result.value;
  }
  try {
    let debug;
    await until(() => {
      try { debug = Number(readFileSync(join(dir, "DevToolsActivePort"), "utf8").split("\n")[0]); } catch {}
      return !!debug;
    }, 6000);
    const pages = await (await fetch("http://127.0.0.1:" + debug + "/json/list")).json();
    socket = new WebSocket(pages.find(p => p.type === "page").webSocketDebuggerUrl);
    socket.onmessage = ({ data }) => {
      const msg = JSON.parse(data);
      if (name === "wallpaper" && msg.method === "Network.loadingFailed" && !msg.params.canceled)
        errors.push([msg.params.errorText,msg.params.blockedReason,msg.params.corsErrorStatus]);
      if (name === "wallpaper" && msg.method === "Log.entryAdded" && msg.params.entry.level === "error")
        errors.push(msg.params.entry.text);
      if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails.exception?.description);
      if (msg.method === "Runtime.consoleAPICalled" && ["error","assert"].includes(msg.params.type))
        errors.push(msg.params.args.map(a=>a.description ?? a.value).join(" "));
      if (msg.method === "Network.responseReceived" && msg.params.response.status >= 400 && msg.params.response.url.includes("/api/dafeiyu/"))
        errors.push([msg.params.response.url, msg.params.response.status]);
      const pending = requests.get(msg.id);
      if (!pending) return;
      requests.delete(msg.id);
      if (msg.error) pending.reject(new Error(msg.error.message));
      else pending.resolve(msg.result);
    };
    await once(socket, "open");
    await call("Runtime.enable");
    await call("Network.enable");
    if (name === "wallpaper") await call("Log.enable");
    const wait = async (expression, ms = 6000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await run("Boolean("+expression+")")) return;
        await delay(100);
      }
      assert.fail(expression + " " + JSON.stringify({ errors, page: await run(
        "[document.body.innerText.slice(-460),window.__wallpaperDebug?.(),document.querySelector('iframe.dfy-room-frame')?.contentWindow.__roomDebug?.(),window.room?.()?.document.querySelectorAll('path.link').length,window.inside && window.room?.() && inside('.inspector h3')?.textContent]") }));
    };
    await exercise({call,run,wait,errors});
  } finally {
    if (socket?.readyState === 1) { socket.send(JSON.stringify({ id: ++seq, method: "Browser.close" })); socket.close(); }
    await Promise.race([exited, delay(1500)]);
    if (child.exitCode === null) child.kill();
  }
}

// Runs inside Edge. Both embedded and desktop players exercise the same real WebM.
export async function syntheticWebM() {
  const canvas=document.createElement("canvas"), pen=canvas.getContext("2d");
  canvas.width=160; canvas.height=90;
  // A detached timed capture can produce only an EBML header in headless Edge.
  // Request each rendered frame explicitly, including on a busy compositor.
  const stream=canvas.captureStream(0), track=stream.getVideoTracks()[0];
  const mimeType=MediaRecorder.isTypeSupported("video/webm;codecs=vp8") ? "video/webm;codecs=vp8" : "video/webm";
  const recorder=new MediaRecorder(stream,{mimeType}), parts=[];
  recorder.ondataavailable=e=>parts.push(e.data);
  const done=new Promise(resolve=>recorder.onstop=resolve);
  recorder.start();
  for(let i=0;i<16;i++){
    await new Promise(requestAnimationFrame);
    pen.fillStyle="rgb("+i*10+",90,160)";pen.fillRect(0,0,160,90);
    track.requestFrame();
    await new Promise(r=>setTimeout(r,65));
  }
  recorder.stop(); await done; stream.getTracks().forEach(t=>t.stop());
  const bytes=new Uint8Array(await new Blob(parts).arrayBuffer());
  if (bytes.length<=110) throw Error("Edge produced an empty WebM without video frames");
  return btoa(Array.from(bytes,b=>String.fromCharCode(b)).join(""));
}

export async function checkRoom(port, ping, seedProactiveCard) {
  await withEdge("room",async ({call,run,wait,errors})=>{
    await call("Page.navigate", { url: "http://127.0.0.1:" + port + "/?room-check" });
    await wait("document.querySelectorAll('.dfy-tab').length === 8");
    // The minimal Desktop slot fixture has no session-maybe adapter before the panel mounts.
    for (const error of errors) assert.match(String(error), /SlotAssemblyError: scope 'session-maybe' rendered without an installed adapter/);
    errors.length = 0;
    await run("window.pick = label => [...document.querySelectorAll('button')].find(b => b.textContent === label).click();" +
      "window.frame = () => document.querySelector('iframe.dfy-room-frame'); window.room = () => frame()?.contentWindow; pick('大肥鱼的家')");
    await wait("document.querySelector('[data-room-status]')?.textContent.includes(' · ')");
    await wait("document.querySelector('a[download=\"dafeiyu-wallpaper-engine.zip\"]')?.href.endsWith('/feiyu-room/api/wallpaper/export')");
    assert.equal(await run("frame().getAttribute('src')"), "/api/dafeiyu/feiyu-room/room/index.html");
    await run("window.debugRoom=()=>room()?.__roomDebug?.();window.inside=s=>room().document.querySelector(s)");
    await wait("debugRoom()?.ready && debugRoom().hotspotCount === 8 && debugRoom().nodeCount === 7");
    const capture = async name => {
      const output = process.env.DFY_ROOM_SCREENSHOT;
      if (!output) return;
      const dir = output.endsWith(".png") ? dirname(output) : output;
      mkdirSync(dir,{ recursive:true });
      await delay(850);
      const clip = name==="settings-living-soul" ? await run(`(()=>{
        const r=document.querySelector('.dfy-living').getBoundingClientRect();
        return {x:r.x+scrollX-14,y:r.y+scrollY-12,width:r.width+28,height:r.height+24,scale:1};
      })()`) : undefined;
      const image = await call("Page.captureScreenshot", { format:"png",clip });
      const path = output.endsWith(".png") && name === "bed-rest" ? output : join(dir, name+".png");
      writeFileSync(path, Buffer.from(image.data,"base64"));
    };
    await run("frame().scrollIntoView({block:'center',behavior:'instant'});inside('[data-hotspot=window]').click()");
    await wait("debugRoom().weather === 'rain'");
    if (await run("debugRoom().nodeId !== 'bed_sleep'")) {
      await run("inside('[data-hotspot=bed]').click(); inside('#pet button:last-child').click()");
      await wait("debugRoom().nodeId==='bed_sleep'");
    }
    await run("inside('[data-hotspot=bed]').click()");
    await wait("!inside('#pet').hidden");
    // Repeat real mouse click on bed toggles #pet closed cleanly, then reopen and wake.
    const bedCenter = await run("(()=>{const f=frame().getBoundingClientRect(), b=inside('[data-hotspot=bed]').getBoundingClientRect(); return {x:f.x+1+b.x+b.width/2,y:f.y+1+b.y+b.height/2}})()");
    for (const type of ["mousePressed","mouseReleased"]) await call("Input.dispatchMouseEvent",{type,button:"left",clickCount:1,...bedCenter});
    await wait("inside('#pet').hidden");
    for (const type of ["mousePressed","mouseReleased"]) await call("Input.dispatchMouseEvent",{type,button:"left",clickCount:1,...bedCenter});
    await wait("!inside('#pet').hidden");
    await run("inside('#pet button:last-child').click()");
    await wait("debugRoom().ready && debugRoom().nodeId === 'bed_rest' && inside('#bubble.show')");
    assert.equal(await run("(()=>{const d=inside('#dock').getBoundingClientRect(),b=[...room().document.querySelectorAll('#quickActions button')].at(-1).getBoundingClientRect();return b.right<=d.right+1})()"),true);
    await run("inside('[data-hotspot=lamp]').click()");
    await wait("debugRoom().lamp && inside('#lamp').naturalWidth===1344 && room().getComputedStyle(inside('#lamp')).opacity==='1'");
    await run("inside('[data-hotspot=lamp]').click()");
    await wait("!debugRoom().lamp && !inside('#lamp.on')");
    await run("inside('[data-hotspot=corkboard]').click()");
    await wait("inside('#panel textarea') && inside('.stats')");
    await run("inside('#close').click();inside('[data-quick=work]').click()");
    await wait("debugRoom().ready && debugRoom().nodeId==='desk_work' && debugRoom().lamp && inside('img.front').src.includes('pose-desk-work')");
    ping();
    await wait("inside('#phonePing.ping') && !inside('#pingDot').hidden && debugRoom().nodeId==='desk_work'");
    await run("inside('#studio').click()");
    await wait("debugRoom().studioOpen && room().document.querySelectorAll('#graph .node').length===7 && inside('.node.active').dataset.id==='desk_work' && inside('#graph path.link')");
    await wait("inside('.node[data-id=bed_happy]').getBoundingClientRect().right <= inside('.viewport').getBoundingClientRect().right");
    const drag = async (selector, target) => {
      const point = q => run(`(()=>{const f=frame().getBoundingClientRect(), b=inside(${JSON.stringify(q)}).getBoundingClientRect();
        return {x:f.x+1+b.x+b.width/2,y:f.y+1+b.y+b.height/2}})()`);
      const start = await point(selector);
      const end = typeof target === "string" ? await point(target) : {x:start.x+target[0],y:start.y+target[1]};
      await call("Input.dispatchMouseEvent",{type:"mousePressed",button:"left",buttons:1,clickCount:1,...start});
      await call("Input.dispatchMouseEvent",{type:"mouseMoved",button:"left",buttons:1,...end});
      await call("Input.dispatchMouseEvent",{type:"mouseReleased",button:"left",buttons:0,clickCount:1,...end});
    };
    await drag(".node[data-id=bed_rest]",[14,10]);
    await wait("parseFloat(inside('.node[data-id=bed_rest]').style.left)>70");
    await drag(".node[data-id=desk_work] .output",".node[data-id=bed_sleep]");
    await wait("room().document.querySelectorAll('path.link').length===16 && inside('.inspector h3').textContent==='连线设置'");
    await run("inside('.inspector .danger').click()");
    await wait("room().document.querySelectorAll('path.link').length===15");
    await run("inside('#close').click();inside('#edit').click()");
    await wait("inside('.editing #spots em') && inside('#panel select')");
    await drag("[data-hotspot=bed]",[12,9]);
    await wait("parseFloat(inside('[data-hotspot=bed]').style.left)>16");
    await drag("[data-hotspot=bed] em",[15,10]);
    await wait("parseFloat(inside('[data-hotspot=bed]').style.width)>42");
    await run("inside('#panel .primary').click()");
    await wait("inside('#drawer').hidden && parseFloat(inside('[data-hotspot=bed]').style.width)>42");
    await run("pick('自定义行为（快捷按钮与规则）')");
    await wait("document.querySelectorAll('[data-room-quick]').length === 6");
    await run("pick('新增快捷按钮'); pick('新增自动规则')");
    await wait("document.querySelectorAll('[data-room-quick]').length === 7 && document.querySelectorAll('[data-room-rule]').length === 10");
    await run("pick('保存并立即生效')");
    await wait("document.body.innerText.includes('行为已保存') && room().document.querySelectorAll('#quickActions button').length === 7");
    const affection = await run("Number(inside('#affection').textContent)");
    await run("inside('#quickActions button:last-child').click()");
    await wait("Number(inside('#affection').textContent) === " + (affection + 1) + " && debugRoom().nodeId==='bed_happy'");
    await run("document.querySelectorAll('[data-room-quick]')[6].querySelector('button').click()");
    await run("document.querySelectorAll('[data-room-rule]')[9].querySelector('button').click()");
    await run("pick('保存并立即生效')");
    await wait("document.body.innerText.includes('行为已保存') && room().document.querySelectorAll('#quickActions button').length === 6");
    assert.deepEqual(await run("debugRoom().errors"), []);
    await run("pick('设置')");
    await wait("[...document.querySelectorAll('button')].some(b=>b.textContent.startsWith('Soul 对话与工具'))");
    await run("[...document.querySelectorAll('button')].find(b=>b.textContent.startsWith('Soul 对话与工具')).click()");
    await wait("document.querySelector('[name=anchor_name]') && document.querySelector('[name=consent_see]')");
    await run(`window.sel=q=>document.querySelector(q);
      window.setField=(name,value)=>{
        const field=sel('[name='+name+']');
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,value);
        field.dispatchEvent(new Event(field.tagName==='SELECT'?'change':'input',{bubbles:true}));
      };
      for(const el of document.querySelectorAll('[data-living]'))el.open=true;
      setField('memory_backend','living');setField('life_daily_token_budget','0');`);
    await run("pick('保存记忆引擎')");
    await wait("sel('[data-life-notice]')?.textContent==='记忆引擎已保存'");
    await run("pick('保存生活节律')");
    await wait("sel('[data-life-notice]')?.textContent==='生活节律已保存'");
    await run("setField('anchor_habits','想起小事就记一笔');pick('保存人格锚点')");
    await wait("sel('[data-life-notice]')?.textContent==='已保存'");
    await run("setField('consent_see','session')");
    await wait("sel('[name=consent_see]').value==='session' && sel('[data-life-notice]')?.textContent==='感知授权已更新'");
    await run("setField('consent_see','off')");
    await wait("sel('[name=consent_see]').value==='off' && !sel('[name=consent_see]').disabled");
    await run("setField('memory_text','喜欢在雨天开台灯看书');setField('tags','#主人偏好/阅读');pick('记住')");
    await wait("[...document.querySelectorAll('[data-memory-id]')].some(e=>e.textContent.includes('喜欢在雨天'))");
    // Exercise confirm, ignore, merge, and 409 conflict recovery on pending living-memory cards
    await wait("[...document.querySelectorAll('[data-pending-memory-id]')].some(e=>e.querySelector('strong')?.textContent.includes('热乌龙茶'))");
    await run("[...document.querySelectorAll('[data-pending-memory-id]')].find(e=>e.querySelector('strong')?.textContent.includes('热乌龙茶')).querySelector('button').click()");
    await wait("![...document.querySelectorAll('[data-pending-memory-id]')].some(e=>e.querySelector('strong')?.textContent.includes('热乌龙茶')) && [...document.querySelectorAll('[data-memory-id]')].some(e=>e.textContent.includes('热乌龙茶'))");
    await run("[...document.querySelectorAll('[data-pending-memory-id]')].find(e=>e.querySelector('strong')?.textContent.includes('香菜')).querySelectorAll('button')[1].click()");
    await wait("![...document.querySelectorAll('[data-pending-memory-id]')].some(e=>e.querySelector('strong')?.textContent.includes('香菜'))");
    const mergedCandId = await run("[...document.querySelectorAll('[data-pending-memory-id]')].find(e=>e.querySelector('strong')?.textContent.includes('偏爱雨天开台灯看书')).dataset.pendingMemoryId");
    await run("[...document.querySelectorAll('[data-pending-memory-id]')].find(e=>e.querySelector('strong')?.textContent.includes('偏爱雨天开台灯看书')).querySelectorAll('button')[2].click()");
    await wait("document.querySelector('[data-merge-form]') && document.querySelector('[name=merge_text]')");
    const mergedTargetId = await run("document.querySelector('[name=merge_target]').value");
    await run("document.querySelector('[data-merge-form] .dfy-btn-primary').click()");
    await wait("!document.querySelector('[data-pending-memory-id]') && [...document.querySelectorAll('[data-memory-id]')].some(e=>e.textContent.includes('偏爱雨天开台灯看书'))");
    // Conflicting re-merge with different text returns HTTP 409
    assert.equal(await run(`fetch('/api/dafeiyu/living-memory',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({action:'merge',id:${JSON.stringify(mergedCandId)},target_id:${JSON.stringify(mergedTargetId)},text:'冲突的改写结论'})}).then(r=>r.status)`), 409);
    assert.ok(errors.every(e => Array.isArray(e) && e[1] === 409 && String(e[0]).includes("/api/dafeiyu/living-memory")), JSON.stringify(errors));
    errors.length = 0;
    await run("setField('memory_tag','#主人偏好/阅读');pick('查看记忆')");
    await wait("document.querySelectorAll('[data-memory-id]').length===1");
    const activeReadingId = await run("document.querySelector('[data-memory-id]').dataset.memoryId");
    await run("pick('钉住')");
    await wait("sel('[data-memory-id]')?.textContent.includes('取消钉住')");
    // DF-039: toggle auto_harvest_memory + exercise memory health maintenance UI (expired promise retract & active duplicate merge)
    assert.equal(await run("sel('[name=auto_harvest_memory]').value"), "true");
    await run("setField('auto_harvest_memory','false');pick('保存记忆引擎')");
    await wait("sel('[data-life-notice]')?.textContent==='记忆引擎已保存'");
    assert.equal(await run("fetch('/api/dafeiyu/settings').then(r=>r.json()).then(d=>d.settings.soul.auto_harvest_memory)"), false);
    await run("setField('auto_harvest_memory','true');pick('保存记忆引擎')");
    await wait("fetch('/api/dafeiyu/settings').then(r=>r.json()).then(d=>d.settings.soul.auto_harvest_memory===true)");
    await run(`Promise.all([
      fetch('/api/dafeiyu/living-memory',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'remember',kind:'promise',text:'过期测试约定',valid_until_bj:'2020-01-01 09:00'})}),
      fetch('/api/dafeiyu/living-memory',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'remember',kind:'preference',text:'平时爱喝手冲浅烘咖啡'})}),
      fetch('/api/dafeiyu/living-memory',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'remember',kind:'preference',text:'平时最爱喝手冲浅烘咖啡'})}),
    ])`);
    await run("pick('清空筛选')");
    await wait("sel('[data-living-maintenance]') && sel('[data-expired-promise-id]') && sel('[data-dup-pair-id]')");
    await run("sel('[data-expired-promise-id] button').click()");
    await wait("!sel('[data-expired-promise-id]') && sel('[data-dup-pair-id]')");
    await run("sel('[data-dup-pair-id] button').click()");
    await wait("sel('[data-active-merge-form]') && sel('[name=active_merge_text]')");
    await run("sel('[data-active-merge-form] .dfy-btn-primary').click()");
    await wait("!sel('[data-living-maintenance]')");
    await run("setField('memory_tag','#主人偏好/阅读');pick('查看记忆')");
    await wait("document.querySelectorAll('[data-memory-id]').length===1");
    assert.deepEqual(await run(`(async()=>{
      const [a,b]=await Promise.all(['settings','living-soul'].map(url=>fetch('/api/dafeiyu/'+url).then(r=>r.json())));
      return [a.settings.soul.memory_backend,a.settings.soul.life_daily_token_budget,b.anchors.expression.habits[0],b.senses[0].consent];
    })()`),["living",0,"想起小事就记一笔","off"]);
    await call("Emulation.setDeviceMetricsOverride",{width:1260,height:1200,deviceScaleFactor:1,mobile:false});
    await run("sel('.dfy-living').scrollIntoView({block:'center',behavior:'instant'})");
    await capture("settings-living-soul");
    await run("pick('撤回')");
    await wait("!sel('[data-memory-id]')");
    assert.equal(await run(`fetch('/api/dafeiyu/living-memory?id='+encodeURIComponent(${JSON.stringify(activeReadingId)})).then(r=>r.json()).then(d=>d.item?.status)`), "retracted");
    await run("pick('模型与路由')");
    await wait("sel('[data-settings-section=models]')");
    await run("pick('Soul 对话与工具')");
    await wait("sel('[name=anchor_habits]')?.value==='想起小事就记一笔' && sel('[name=memory_backend]').value==='living' && sel('[name=life_daily_token_budget]').value==='0'");
    // Exercise DF-036A/DF-040/DF-041 read-only morning/evening preview & defaults in Settings without mutating proactive cards
    assert.equal(await run("sel('[name=tts_auto_read]').checked"), false);
    assert.equal(await run("sel('[name=tts_rate]').value"), "1");
    assert.equal(await run("sel('[name=proactive_enabled]').checked"), false);
    assert.equal(await run("sel('[name=proactive_polish_enabled]').checked"), true);
    assert.equal(await run("sel('[name=proactive_clawbot_enabled]').checked"), false);
    await run("pick('预览晨报（只读）')");
    await wait("sel('[data-proactive-preview=morning]')?.textContent.includes('零副作用')");
    await run("pick('关闭预览')");
    await wait("!sel('[data-proactive-preview]')");
    await run("pick('预览晚间复盘（只读）')");
    await wait("sel('[data-proactive-preview=evening]')?.textContent.includes('只读预览')");
    await run("pick('关闭预览')");
    await wait("!sel('[data-proactive-preview]')");
    assert.deepEqual(await run("fetch('/api/dafeiyu/proactive/cards').then(r=>r.json()).then(d=>[d.enabled,d.active.length])"), [false, 0]);
    // Enable proactive in Settings -> seed real active card -> exercise 查看冲突, 查看待办, 和她聊聊这件事, 稍后再看, 收起, and disable again!
    await run("sel('[name=proactive_enabled]').click()");
    await run("pick('保存 Soul 设置（立即生效）')");
    await wait("document.body.innerText.includes('Soul 设置已保存并立即生效')");
    if (seedProactiveCard) {
      // Pre-set an incompatible todo filter ('本人') on Board to prove '查看待办' genuinely resets filters & focuses section!
      await run("pick('活动大黑板')");
      await wait("sel('[data-section=\"board-todos\"]')");
      await run("[...sel('[data-section=\"board-todos\"]').querySelectorAll('button.dfy-pill')].find(b=>b.textContent==='本人').click()");
      await wait("[...sel('[data-section=\"board-todos\"]').querySelectorAll('button.dfy-pill')].find(b=>b.textContent==='本人').classList.contains('dfy-pill-active')");
      seedProactiveCard("pc_edge_1");
      await run("pick('大肥鱼对话')");
      await wait("sel('[data-proactive-card-id=\"pc_edge_1\"]')?.textContent.includes('LONG_UNBROKEN_TOKEN')");
      assert.equal(await run("(()=>{const el=sel('[data-proactive-card-id=\"pc_edge_1\"]');return el.scrollWidth<=el.clientWidth+1})()"), true);
      await run("sel('[data-proactive-card-id=\"pc_edge_1\"] button:nth-of-type(2)').click()"); // 查看冲突
      await wait("document.activeElement?.dataset?.section === 'board-conflicts' && document.activeElement.textContent.includes('待确认冲突')");
      await run("pick('大肥鱼对话')");
      await wait("sel('[data-proactive-card-id=\"pc_edge_1\"]')");
      await run("sel('[data-proactive-card-id=\"pc_edge_1\"] button:nth-of-type(1)').click()"); // 查看待办
      await wait("document.activeElement?.dataset?.section === 'board-todos' && [...sel('[data-section=\"board-todos\"]').querySelectorAll('button.dfy-pill')].find(b=>b.textContent==='全部').classList.contains('dfy-pill-active')");
      await run("pick('大肥鱼对话')");
      await wait("sel('[data-proactive-card-id=\"pc_edge_1\"]')");
      await run("sel('[data-proactive-discuss=\"pc_edge_1\"]').click()"); // DF-040 和她聊聊这件事
      await wait("sel('textarea[aria-label=\"给 Soul 发消息\"]')?.value.includes('我们一起理一下重点')");
      await run("(()=>{const ta=sel('textarea[aria-label=\"给 Soul 发消息\"]');const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;set.call(ta,'');ta.dispatchEvent(new Event('input',{bubbles:true}));})()");
      await run("[...sel('[data-proactive-card-id=\"pc_edge_1\"]').querySelectorAll('button')].find(b=>b.textContent==='稍后再看').click()");
      await wait("!sel('[data-proactive-card-id=\"pc_edge_1\"]') && document.body.innerText.includes('已推后 60 分钟提醒')");
      seedProactiveCard("pc_edge_2");
      await run("pick('刷新对话')");
      await wait("sel('[data-proactive-card-id=\"pc_edge_2\"]')");
      await run("[...sel('[data-proactive-card-id=\"pc_edge_2\"]').querySelectorAll('button')].find(b=>b.textContent==='收起').click()");
      await wait("!sel('[data-proactive-card-id=\"pc_edge_2\"]') && document.body.innerText.includes('已收起该主动卡片')");
      // DF-041: verify attach button + controlled outbound draft card (create -> copy -> discard)
      assert.ok(await run("Boolean(sel('[data-attach-btn=\"1\"]'))"));
      const draftId = await run(`fetch('/api/dafeiyu/drafts',{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({action:'create',platform:'qq',conversation_title:'Edge测试群',body:'收到，马上确认。',reason:'演示拟稿'})}).then(r=>r.json()).then(d=>d.draft.draft_id)`);
      await run("pick('刷新对话')");
      await wait(`sel('[data-draft-id="${draftId}"]') && sel('[data-draft-copy="${draftId}"]')`);
      // Clipboard write failure must NOT mark draft as copied.
      await run("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw new Error('denied');}}});true");
      await run(`sel('[data-draft-copy="${draftId}"]').click()`);
      await wait(`document.body.innerText.includes('denied') && sel('[data-draft-id="${draftId}"]')?.textContent.includes('草稿 · 未发送')`);
      await run("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.__dfyNativeClip=text;}}});true");
      await run(`sel('[data-draft-copy="${draftId}"]').click()`);
      await wait(`sel('[data-draft-id="${draftId}"]')?.textContent.includes('已复制 · 待主人亲发') && !sel('[data-draft-discard="${draftId}"]').disabled && window.__dfyNativeClip==='收到，马上确认。'`);
      await run(`sel('[data-draft-discard="${draftId}"]').click()`);
      await wait(`!sel('[data-draft-id="${draftId}"]')`);
      // Restore proactive_enabled=false so default-off invariant holds cleanly
      await run("pick('设置')");
      await wait("[...document.querySelectorAll('button')].some(b=>b.textContent.startsWith('Soul 对话与工具'))");
      await run("[...document.querySelectorAll('button')].find(b=>b.textContent.startsWith('Soul 对话与工具')).click()");
      await wait("sel('[name=proactive_enabled]')?.checked === true");
      await run("sel('[name=proactive_enabled]').click()");
      await run("pick('保存 Soul 设置（立即生效）')");
      await wait("sel('[name=proactive_enabled]')?.checked === false && !sel('[data-proactive-settings] .dfy-badge-ok')");
      await wait("fetch('/api/dafeiyu/proactive/cards').then(r=>r.json()).then(d=>d.enabled===false && d.active.length===0)");
    }
    await run("pick('活动大黑板')");
    await wait("!frame() && document.querySelector('[data-desktop-read]')");
    const targetDesktopId = await run("document.querySelector('[data-desktop-read]').dataset.desktopRead");
    assert.ok(targetDesktopId);
    await run("document.querySelector('[data-desktop-read]').click()");
    await wait(`!document.querySelector('[data-desktop-read="${targetDesktopId}"]')`);
    const readRow = await run(`(async()=>{
      const items = await fetch('/api/dafeiyu/desktop').then(r=>r.json());
      return items.find(i => i.event_id === ${JSON.stringify(targetDesktopId)}) ?? null;
    })()`);
    assert.ok(readRow && typeof readRow.read_at === "string" && readRow.read_at.length > 0, JSON.stringify(readRow));
    await run("pick('大肥鱼对话')");
    await wait("document.querySelector('[data-chat-presence=\"1\"]')?.textContent.includes('精力')");
    await run("pick('大肥鱼的家')");
    await wait("debugRoom()?.ready");
    await run("frame().src += '?mode=wallpaper'");
    await wait("debugRoom()?.ready && debugRoom().wallpaperMode");
    assert.equal(await run("['#dock','#edit','#journal','#spots','#status'].every(q=>!inside(q).getClientRects().length) && !!inside('#sound').getClientRects().length"),true);
    assert.deepEqual(await run("debugRoom().errors"), []);
    const metrics = (width,height)=>call("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
    await metrics(1344,756);
    await call("Page.navigate",{url:"http://127.0.0.1:"+port+"/api/dafeiyu/feiyu-room/room/index.html"});
    await wait("window.__roomDebug?.().ready && !window.__roomDebug().wallpaperMode");
    await run("document.querySelector('[data-hotspot=bed]').click();document.querySelector('#pet button:last-child').click()");
    await wait("window.__roomDebug().nodeId==='bed_sleep'");
    await run("document.querySelector('[data-hotspot=bed]').click();document.querySelector('#pet button:last-child').click()");
    await wait("window.__roomDebug().nodeId==='bed_rest' && window.__roomDebug().ready && document.querySelector('#bubble.show')");
    await capture("bed-rest");
    await run("document.querySelector('[data-quick=work]').click()");
    await wait("window.__roomDebug().ready && window.__roomDebug().nodeId==='desk_work' && window.__roomDebug().lamp");
    await capture("desk-work");
    await run("document.querySelector('[data-quick=study]').click()");
    await wait("window.__roomDebug().ready && window.__roomDebug().nodeId==='desk_study' && window.__roomDebug().lamp && document.querySelector('img.front').src.includes('desk-study')");
    if (await run("window.__roomDebug().motion?.available")) {
      await wait("window.__roomDebug().motion?.active && document.querySelector('#motion video.visible')?.readyState >= 3");
      await run("document.querySelector('#motionBtn').click()");
      await wait("!window.__roomDebug().motion?.active && !document.querySelector('#motion video')");
      await run("document.querySelector('#motionBtn').click()");
      await wait("window.__roomDebug().motion?.active && !!document.querySelector('#motion video.visible')");
    }
    await capture("desk-study");
    await run("document.querySelector('#light').click()");
    await wait("!window.__roomDebug().lamp && document.querySelector('#bubble').textContent.includes('摸黑写字')");
    await run("document.querySelector('#light').click()");
    await wait("window.__roomDebug().lamp");
    await run("document.querySelector('#journal').click()");
    await wait("document.querySelector('.journal .entry')");
    await run("document.querySelector('#close').click();document.querySelector('[data-hotspot=nightstand]').click()");
    await wait("document.querySelector('.journal .entry')");
    await run("document.querySelector('.journal .primary').click()");
    await wait("document.querySelector('.journal .entry')?.textContent.includes('待办')");
    await capture("diary-drawer");
    await run("document.querySelector('.pageNav button').click()");
    await wait("document.querySelector('.entry').textContent.includes('昨日小记') && document.querySelector('.moodMark').textContent.includes('安静')");
    await run("document.querySelector('.pageNav button:last-child').click()");
    await wait("document.querySelector('.entry').textContent.includes('待办')");
    await run("document.querySelector('#close').click();document.querySelector('[data-quick=phone]').click()");
    await wait("window.__roomDebug().nodeId==='bed_phone' && window.__roomDebug().ready");
    await run("document.querySelector('[data-hotspot=whale]').click()");
    const line=await run("document.querySelector('#bubble').textContent");
    await run("document.querySelector('[data-hotspot=whale]').click()");
    assert.notEqual(await run("document.querySelector('#bubble').textContent"),line);
    const at=await run("(()=>{const r=document.querySelector('[data-hotspot=bed]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
    await call("Input.dispatchMouseEvent",{type:"mousePressed",button:"left",buttons:1,clickCount:1,...at});
    await wait("window.__roomDebug().nodeId==='bed_happy' && document.querySelector('#particles b')");
    await call("Input.dispatchMouseEvent",{type:"mouseReleased",button:"left",buttons:0,clickCount:1,...at});
    await run("act('goto',{node_id:'desk_alert'})");
    await wait("window.__roomDebug().ready && window.__roomDebug().nodeId==='desk_alert'");
    await run("document.querySelector('#studio').click()");
    await wait("document.querySelectorAll('#graph .node').length===7");
    await capture("studio-flow");
    await metrics(390,760);
    await wait("innerWidth===390 && document.querySelector('.inspector').clientWidth<=390");
    await run("document.querySelector('#close').click()");
    await wait("document.querySelector('#studio').getBoundingClientRect().right<=390 && document.querySelector('#chat input').clientWidth>50");
    for (const mode of ["clear","snow","day"]) {
      await run("document.querySelector('#climate').click()");
      await wait("window.__roomDebug().weather==='"+mode+"'");
    }
    await wait("!!document.querySelector('#sun.on') && document.querySelector('#sun').naturalWidth===1344");
    // Generate a small, playable WebM in memory. The 30s timer cannot account for the return within 6s.
    await run(`(async()=>{
      const data_base64=await (${syntheticWebM})();
      const upload=await api("media/upload",{filename:"sample.webm",data_base64});
      const {config}=await api("flow");
      config.nodes.push({id:"clip",label:"合成片段",role:"action",src:upload.src,media_kind:"video",loop:false,duration_sec:30,x:40,y:450});
      config.edges.push({id:"clip-return",from:"clip",to:"bed_rest",label:""});
      await api("flow",config);
      await act("goto",{node_id:"clip"});
    })()`);
    await wait("window.__roomDebug().ready && window.__roomDebug().mediaKind==='video' && document.querySelector('#layers video.front')?.readyState>=3 && !document.querySelector('#motion video')");
    await wait("window.__roomDebug().nodeId==='bed_rest' && window.__roomDebug().ready");
    assert.deepEqual(await run("window.__roomDebug().errors"), []);
    assert.deepEqual(errors, []);
    console.log("Room Edge: layered WebP, lamp, weather, furniture, graph drag, hotspot resize, quick actions, remount, wallpaper, mobile, WebM ended OK");
  });
}
