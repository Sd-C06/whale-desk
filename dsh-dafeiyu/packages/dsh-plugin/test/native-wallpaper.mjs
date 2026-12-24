import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { withEdge, syntheticWebM } from "./native-room.mjs";
import { zip } from "../dist/feiyu-room/theme-zip.js";
import { todo } from "./support.mjs";

export async function checkWallpaper(port,roomFetch,state) {
  const base = "http://127.0.0.1:"+port;
  const url = base+"/api/wallpaper/state";
  const get = async ()=> (await fetch(url)).json();
  const post = async (route,data)=>{
    const res = await roomFetch(route,{method:"POST",body:JSON.stringify(data)});
    assert.equal(res.status,200,await res.clone().text());
    return res.json();
  };
  const output = process.env.DFY_ROOM_SCREENSHOT;
  const initial = (await (await roomFetch("settings")).json()).settings.soul;
  assert.equal(initial.wallpaper_bridge_enabled,true);
  const original = state.ledger.listTodos.bind(state.ledger);
  state.ledger.listTodos = filter=>filter?.ownership === "mine" ? [todo("wallpaper",null)] : original(filter);
  try {
    const exported = await roomFetch("feiyu-room/api/wallpaper/export");
    assert.equal(exported.status,200);
    assert.ok((await exported.arrayBuffer()).byteLength>1000000);
    const first = await get();
    assert.equal(first.service,"dafeiyu-wallpaper");
    assert.equal(first.phone_ping_seq,0);
    assert.equal(first.counts.todos,1);
    await post("settings",{soul:{wallpaper_bridge_enabled:false,life_daily_token_budget:0}});
    assert.deepEqual(await get(),{ok:true,enabled:false,online:false});
    assert.equal((await fetch(base+first.media_url)).status,404);
    await withEdge("wallpaper",async ({call,run,wait,errors})=>{
      const capture = async name=>{
        if (!output) return;
        const dir = output.endsWith(".png") ? dirname(output) : output;
        mkdirSync(dir,{recursive:true});
        const image = Buffer.from((await call("Page.captureScreenshot",{format:"png"})).data,"base64");
        assert.deepEqual([image.readUInt32BE(16),image.readUInt32BE(20)],[1920,1080]);
        writeFileSync(join(dir,name+".png"),image);
      };
      const apply = props => run("wallpaperPropertyListener.applyUserProperties("+JSON.stringify(
        Object.fromEntries(Object.entries(props).map(([k,value])=>[k,{value}])))+")");
      const click = async (x,y)=>{
        for (const type of ["mousePressed","mouseReleased"])
          await call("Input.dispatchMouseEvent",{type,x,y,button:"left",clickCount:1});
      };
      await call("Page.enable");
      await call("Network.setBlockedURLs",{urls:["http://127.0.0.1:47321/*","http://localhost:47321/*"]});
      await call("Emulation.setDeviceMetricsOverride",{width:1920,height:1080,deviceScaleFactor:1,mobile:false});
      // Set the temporary gateway BEFORE the first poll. Never contact the daily listener.
      await call("Page.addScriptToEvaluateOnNewDocument",{source:
        "window.addEventListener('DOMContentLoaded',()=>wallpaperPropertyListener.applyUserProperties({syncurl:{value:'"+base+"'},syncenabled:{value:false}}),true)"});
      const project = join(import.meta.dirname,"../../../wallpaper-engine/dafeiyu-bedroom/index.html");
      await call("Page.navigate",{url:pathToFileURL(project).href});
      await wait("window.__wallpaperDebug?.().ready && !__wallpaperDebug().online && document.querySelector('#connection').textContent==='待连接'");
      assert.equal(await run("location.protocol"),"file:");
      assert.deepEqual(await run("[localBase(),prefs.syncenabled]"),[base,false]);
      assert.match(await run("document.title"),/深夜卧室/);
      await apply({weatheroverride:"rain"});
      // Measure steady rendering after the first scene decode, fade and shader compilation.
      await delay(1600);
      const fps = await run(`new Promise(resolve=>{
        const start=performance.now(), frames=__wallpaperDebug().frames;
        setTimeout(()=>resolve(1000*(__wallpaperDebug().frames-frames)/(performance.now()-start)),3000);
      })`);
      assert.ok(fps>0);
      await run("wallpaperPropertyListener.setPaused(true)");
      const frozen = await run("__wallpaperDebug().frames");
      await delay(160);
      assert.equal(await run("__wallpaperDebug().frames"),frozen);
      await run("wallpaperPropertyListener.setPaused(false)");
      await apply({syncenabled:true,showclock:false,weatheroverride:"snow"});
      await wait("!__wallpaperDebug().showClock && __wallpaperDebug().weather==='snow' && !__wallpaperDebug().online");
      await post("settings",{soul:{wallpaper_bridge_enabled:true}});
      await post("living-soul",{action:"diary"});
      assert.equal((await get()).online,true);
      await apply({showclock:true,weatheroverride:"rain"});
      await wait("__wallpaperDebug().online",4500);
      await wait("__wallpaperDebug().online && __wallpaperDebug().ready && __wallpaperDebug().nodeId==='desk_study'",16000);
      assert.equal(await run("__wallpaperDebug().pingCount"),0);
      await wait("document.querySelector('#glow.amber:not([hidden])') && document.querySelector('#bubble.show') && !document.querySelector('#counts').hidden");
      await delay(850);
      await capture("wallpaper-live-1080p");
      await click(406,1001);
      await wait("__wallpaperDebug().diaryOpen && document.querySelector('#entry').textContent.includes('待办')");
      await delay(550);
      await capture("wallpaper-diary-interact-1080p");
      await call("Input.dispatchKeyEvent",{type:"keyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
      await call("Input.dispatchKeyEvent",{type:"keyUp",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
      await wait("!__wallpaperDebug().diaryOpen");
      await click(406,1001);
      await wait("__wallpaperDebug().diaryOpen");
      await click(1530,836);
      await wait("!__wallpaperDebug().diaryOpen");
      state.archiveSeq=1;
      await wait("__wallpaperDebug().pingCount===1 && document.querySelector('#phonePing.ping')");
      await click(1325,140);
      await wait("!__wallpaperDebug().lamp");
      await click(560,155);
      await wait("__wallpaperDebug().weather==='clear'");
      // Wait for real 2-hop v3 motion transition (bed_rest -> desk_neutral -> desk_study) to settle into idle before petting #fishSpot.
      await wait("!__wallpaperDebug().motion?.available || __wallpaperDebug().motion?.phase==='idle'",12000);
      await click(1350,420);
      await wait("document.querySelector('#particles b') && document.querySelector('#bubble').textContent.includes('嗯')");
      assert.equal(existsSync(join(process.cwd(),"feiyu-room","bedroom-state.json")),false);
      assert.equal(existsSync(join(process.cwd(),"feiyu-room","flow-config.json")),false);
      const clip = await run("("+syntheticWebM+")()");
      const theme = zip(new Map([
        ["theme.json",Buffer.from(JSON.stringify({config:{flow:{nodes:[{
          id:"loop",label:"水波",role:"wait",video:"videos/loop.webm",loop:true,
        }]}}}))],
        ["videos/loop.webm",Buffer.from(clip,"base64")],
      ]));
      const {theme_id} = await post("feiyu-room/api/themes/import",{filename:"test.fishtheme",data_base64:theme.toString("base64")});
      await post("feiyu-room/api/themes/apply",{theme_id});
      const mediaView = await get();
      assert.equal(mediaView.media_kind,"video");
      const rawClip = Buffer.from(clip,"base64");
      assert.equal(rawClip.readUInt32BE(0),0x1a45dfa3);
      assert.ok(rawClip.includes("V_VP8") || rawClip.includes("V_VP9"),
        "unexpected WebM len="+rawClip.length+" head="+rawClip.subarray(0,240).toString("latin1").replace(/[^\x20-\x7e]+/g," "));
      const range = await fetch(base+mediaView.media_url,{headers:{Range:"bytes=0-"}});
      assert.equal(range.status,206);
      assert.deepEqual(Buffer.from(await range.arrayBuffer()),Buffer.from(clip,"base64"));
      await run("document.addEventListener('error',e=>{if(e.target instanceof HTMLVideoElement) console.error(e.target.error?.message)},true)");
      await wait("__wallpaperDebug().mediaKind==='video' && !!document.querySelector('video.visible')?.currentTime");
      assert.equal(await run("Array.from(document.querySelectorAll('video.visible')).some(v=>v.loop && v.muted && !v.paused && v.readyState>=3)"),true);
      await post("feiyu-room/api/themes/apply",{theme_id:"builtin-bedroom"});
      await wait("__wallpaperDebug().mediaKind==='builtin' && __wallpaperDebug().ready && !document.querySelector('#layers video')");
      if (await run("__wallpaperDebug().motion?.available")) {
        await wait("__wallpaperDebug().motion?.active && document.querySelector('#motion video.visible')?.readyState >= 3");
        await apply({motionenabled:false});
        await wait("!__wallpaperDebug().motion?.active && !document.querySelector('#motion video')");
        await apply({motionenabled:true});
        await wait("__wallpaperDebug().motion?.active && !!document.querySelector('#motion video.visible')");
      }
      await post("feiyu-room/api/themes/delete",{theme_id});
      assert.deepEqual(errors,[]);
      console.log("Wallpaper Edge 1920x1080 file offline FPS",fps.toFixed(2),"live port",port,"study, diary, ping, pause, clock, weather, lamp, pet, fish-house WebM OK; errors",errors.length);
    });
  } finally {
    state.ledger.listTodos=original;
    await post("settings",{soul:{wallpaper_bridge_enabled:true,life_daily_token_budget:initial.life_daily_token_budget}});
  }
}
