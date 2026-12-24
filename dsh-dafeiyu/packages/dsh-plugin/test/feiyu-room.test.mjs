import { runInNewContext } from "node:vm";
import { crc32, inflateRawSync } from "node:zlib";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, mkdtempSync, readdirSync, existsSync, writeFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStateDb } from "@dafeiyu/contracts";
import { migrate } from "../dist/store.js";
import { registerTools, routeMemory } from "../dist/tools.js";
import { SessionBridge } from "../dist/session-bridge.js";
import { FeiyuRoomService } from "../dist/feiyu-room/feiyu-room-service.js";
import { registerRoomRoutes } from "../dist/feiyu-room/feiyu-room-routes.js";
import { RoomActivityTracker } from "../dist/feiyu-room/room-activity.js";
import { zip, unzip } from "../dist/feiyu-room/theme-zip.js";
const noon = Date.parse("2026-12-23T04:00:00Z"), base = "/api/dafeiyu/feiyu-room/";
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "dfy-room-")), dir = join(root, "feiyu-room");
  const db = openStateDb(join(root, "state.sqlite3"));
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  migrate(db);
  const live = { now: noon, busy: false, tool: null, tasks: [], quiet: {} }, sent = [];
  const deps = {
    db, clock: { now: () => new Date(live.now) },
    bridge: {
      async roomActivity() { return { busy: live.busy, tool: live.tool }; },
      async sendPanelMessage(input) { sent.push(input); return { ok: true, session_id: "main", reply: "合成答复", fast_path: true }; },
    },
    settings: () => ({ urgent_rules: live.quiet }),
    scheduler: { listBacklogAlerts: () => [{ scope_key: "private" }] },
    activities: { listTasks: () => live.tasks },
    ledger: {
      getDailyOverview: () => ({ matters: [{ status: "active", title: "私有标题" }, { status: "cancelled" }] }),
      listTodos(filter) { assert.deepEqual(filter, { ownership: "mine", status: "open" }); return [{ title: "私有待办" }]; },
      listPendingMemories: () => [{ content: "私有记忆" }],
    },
  };
  const room = new FeiyuRoomService(root, deps), routes = new Map();
  registerRoomRoutes({ connection: { fetch: { register(route) {
    assert.ok(!routes.has(route.path) && !route.path.includes("*"));
    routes.set(route.path, route);
  } } } }, room);
  function request(path, input, headers) {
    const url = new URL(base + path, "http://localhost");
    const route = routes.get(url.pathname), method = input ? "POST" : "GET";
    assert.ok(route?.methods.includes(method), path);
    return route.fetch(new Request(url, { method, headers, body: JSON.stringify(input) }));
  }
  const home = async input => (await room.home(input)).home;
  return { room, home, deps, db, dir, root, live, routes, request, sent };
}

test("DF-031 · DF-028 factory file keeps user actions, drops garden and restores study/alert rules", async t=>{
  const {dir,home,room}=fixture(t);
  mkdirSync(dir);
  const old = { auto_sync:true, custom_model_file:null,
    quick_actions:[
      {id:"work",label:"回书桌工作",room:"her_room",spot:"desk",say:"去书桌前忙一会儿。"},
      {id:"rest",label:"回卧室小憩",action:"sleep"},
      {id:"visit",label:"去菜园巡视",room:"garden",spot:"gate"},
      {id:"today",label:"今天安排播报",send_to_soul:"今天有哪些安排和我需要完成的待办？请按时间简短播报。"},
    ],
    auto_rules:[
      {id:"busy",name:"主会话工作",enabled:true,trigger:"soul_busy",room:"her_room",spot:"desk"},
      {id:"phone",name:"使用手机",enabled:true,trigger:"phone_activity",room:"living",spot:"sofa"},
      {id:"urgent",name:"查看要紧提醒",enabled:true,trigger:"urgent_notice",room:"her_room",spot:"desk"},
      {id:"quiet",name:"免打扰时休息",enabled:true,trigger:"quiet_hours",room:"her_room",spot:"bed"},
    ] };
  writeFileSync(join(dir,"custom-behaviors.json"),JSON.stringify(old));
  const config=(await home()).config;
  assert.deepEqual(config.quick_actions.map(q=>q.id),["work","rest","today","study","phone","lamp"]);
  assert.equal(config.quick_actions[2].send_to_soul,old.quick_actions[3].send_to_soul);
  assert.equal(config.quick_actions[3].node_id,"desk_study");
  assert.equal(config.auto_rules.find(r=>r.id==="urgent").node_id,"desk_alert");
  assert.deepEqual(Object.fromEntries(config.auto_rules.map(r=>[r.trigger,r.node_id])),{
    soul_busy:"desk_work",phone_activity:"bed_phone",urgent_notice:"desk_alert",quiet_hours:"bed_sleep",
    journal_settle:"desk_study",memory_write:"desk_study",device_operating:"desk_work",late_idle:"bed_sleep",idle:"bed_rest",
  });
  assert.deepEqual(room.store.read(),JSON.parse(JSON.stringify(config)));
});

test("DF-031 · wallpaper advances before the first visit, coalesces refreshes and preserves ping sequence",async t=>{
  const {room,live,deps,dir,home,db}=fixture(t);
  let calls=0,seq=25;
  deps.latestArchiveSeq=()=>seq;
  deps.bridge.roomActivity=async()=>{calls++;return {busy:live.busy,tool:live.tool};};
  live.tasks=[{status:"running",goal:"私有手机目标"}];
  const snap=()=>room.wallpaperSnapshot();
  const [first,also]=await Promise.all([snap(),snap()]);
  assert.equal(first.node_id,"bed_phone");
  assert.equal(also.phone_ping_seq,0);
  assert.equal(calls,1);
  assert.doesNotMatch(JSON.stringify(first),/私有|private/);
  live.now+=1499;seq+=3;
  assert.equal((await snap()).phone_ping_seq,0);
  live.now++;
  const ping=await snap();
  assert.equal(ping.phone_ping_seq,1);
  assert.equal(ping.phone_ping_until,live.now+5500);
  assert.equal(ping.unread,3);
  live.now+=12_000;
  live.tasks=[];live.busy=true;live.tool="写手账私有工具";
  const study=await snap();
  assert.equal(study.node_id,"desk_study");
  assert.doesNotMatch(JSON.stringify(study),/私有/);
  assert.equal(study.phone_ping_seq,1);
  live.now+=5000;seq++;
  db.runInTransaction(tx=>tx.prepare("INSERT INTO notify_desktop_items VALUES (?,?,?,?,?,?,?,?)")
    .run("item","urgent",1,"私有提醒","私有内容","urgent",null,new Date(noon).toISOString()));
  // DF-038 Tier 2 sticky: active study stays steady while urgent badge updates immediately.
  const stillStudy=await snap();
  assert.equal(stillStudy.node_id,"desk_study");
  assert.equal(stillStudy.phone_ping_seq,2);
  // Once study finishes, urgent alert gets its full posture window.
  live.busy=false;live.tool=null;live.now+=2000;
  const alert=await snap();
  assert.equal(alert.node_id,"desk_alert");
  assert.equal(alert.phone_ping_seq,2);
  assert.equal(existsSync(dir),false);
  assert.equal((await home()).phone_ping_seq,2);
  await home({action:"talk",text:"私有留言"});
  await home({action:"bubble",text:"私有气泡"});
  await room.chat({text:"私有对话"});
  assert.doesNotMatch(JSON.stringify(await snap()),/私有|合成答复/);
  assert.equal(existsSync(room.store.statePath),true);
});

test("DF-031 · wallpaper resolves local scenes, custom and theme media by basename",t=>{
  const {room}=fixture(t);
  const lookup=(...args)=>room.wallpaperMedia(...args);
  assert.equal(lookup("pose-bed-rest.webp").content_type,"image/webp");
  const upload=room.store.upload("幕.webm",Buffer.from("webm").toString("base64"));
  assert.equal(readFileSync(lookup(upload.file).path,"utf8"),"webm");
  const dir=join(room.store.themes(true),"sea","videos");
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,"clip.mp4"),"movie");
  assert.equal(lookup("clip.mp4","sea").content_type,"video/mp4");
  for (const file of ["../clip.mp4","C:\\clip.mp4","clip.txt","videos/clip.mp4"]) assert.equal(lookup(file,"sea"),null);
  assert.equal(lookup("clip.mp4",".."),null);
});

test("DF-031 · exported Web project reads back all entries, artwork and native properties",async t=>{
  const {request,dir}=fixture(t);
  const response=await request("api/wallpaper/export");
  assert.equal(response.status,200);
  assert.match(response.headers.get("content-disposition"),/dafeiyu-wallpaper-engine\.zip/);
  const bytes=Buffer.from(await response.arrayBuffer()), end=bytes.length-22;
  assert.equal(bytes.readUInt32LE(end),0x06054b50);
  let at=bytes.readUInt32LE(end+16);
  const files=new Map();
  for (let i=0;i<bytes.readUInt16LE(end+10);i++) {
    assert.equal(bytes.readUInt32LE(at),0x02014b50);
    const start=bytes.readUInt32LE(at+42),len=bytes.readUInt16LE(at+28);
    assert.equal(bytes.readUInt32LE(start),0x04034b50);
    const name=bytes.toString("utf8",at+46,at+46+len);
    const data=bytes.subarray(start+30+len,start+30+len+bytes.readUInt32LE(at+20));
    const raw=bytes.readUInt16LE(at+10)===8 ? inflateRawSync(data) : data;
    assert.equal(crc32(raw),bytes.readUInt32LE(at+16));
    assert.equal(raw.length,bytes.readUInt32LE(at+24));
    files.set(name,raw);
    at+=46+len;
  }
  assert.equal(at,end);
  const wpMotion = join(import.meta.dirname,"../../../wallpaper-engine/dafeiyu-bedroom/motion");
  const motionCount = existsSync(wpMotion) ? readdirSync(wpMotion).filter(f=>/\.(js|mp4|webm)$/i.test(f)).length : 0;
  assert.equal(files.size,20 + motionCount);
  const project=JSON.parse(files.get("project.json"));
  assert.equal(project.type,"web");
  assert.equal(Object.keys(project.general.properties).length,11);
  assert.equal(project.general.properties.motionenabled.value,true);
  assert.equal(project.workshopid,undefined);
  for (const name of [project.file,project.preview,"style.css","app.js","reactions.js","motion-player.js","motion/manifest.js"]) assert.ok(files.get(name)?.length);
  const source=join(import.meta.dirname,"../room-assets");
  for (const name of readdirSync(join(source,"scenes"))) assert.deepEqual(files.get("scenes/"+name),readFileSync(join(source,"scenes",name)));
  assert.deepEqual(files.get("reactions.js"),readFileSync(join(source,"reactions.js")));
  assert.deepEqual(files.get("motion-player.js"),readFileSync(join(source,"motion-player.js")));
  assert.equal(existsSync(dir),false);
});

test("visits, notes and affection persist, chat feedback stays ephemeral, board counts expire", async t => {
  const { home, dir, live, root, deps, sent, request } = fixture(t);
  await home({ action:"visit" });
  await home({ action:"visit" });
  await home({ action:"pet" });
  await home({ action:"talk", text:"今天记得浇花" });
  const view = (await new FeiyuRoomService(root, deps).home()).home;
  assert.equal(view.visits, 1);
  assert.equal(view.affection, 1);
  assert.equal(view.notes[0].text, "今天记得浇花");
  assert.deepEqual(view.memory, { matters:1, todos:1, pending:1, backlog:1 });
  assert.doesNotMatch(JSON.stringify(view), /私有|private/);
  assert.equal(sent.length,0);
  assert.equal((await (await request("api/room/chat",{text:"  今天的安排  "})).json()).session_id,"main");
  assert.deepEqual(sent,[{text:"今天的安排"}]);
  assert.equal((await home()).bubble.text,"合成答复");
  assert.doesNotMatch(readFileSync(join(dir,"bedroom-state.json"),"utf8"),/合成答复|今天的安排|私有/);
  deps.ledger.listTodos = ()=>[];
  live.now += 5000;
  assert.equal((await home()).node.id,"bed_rest");
  live.now += 9999;
  assert.equal((await home()).memory.todos,1);
  live.now++;
  assert.equal((await home()).memory.todos,0);
  assert.equal((await home()).bubble,null);
  for (let i=0;i<42;i++) await home({ action:"talk", text:String(i) });
  const last = await home();
  assert.equal(last.notes.length,30);
  assert.equal(last.events.length,40);
  assert.equal(last.notes[0].text,"12");
  assert.ok(!readdirSync(dir).some(name=>name.endsWith(".tmp")));
});

test("Soul, phone, urgent, quiet hours and 90-second manual precedence across restart", async t => {
  const { home, live, db, deps, root, dir } = fixture(t);
  live.busy = true; live.tool = "翻查聊天记录";
  live.tasks = [{ status:"running",goal:"查看合成通知" }];
  const work = await home();
  assert.equal(work.node.id,"desk_work");
  assert.equal(work.lamp,true);
  assert.equal(work.live_status.statusText,"正在翻查聊天记录");
  live.busy = false; live.tool = null;
  assert.equal((await home()).node.id,"desk_work");
  live.now+=4000;
  // Cross-zone desk->bed protection holds for 12s to prevent rapid thrashing.
  assert.equal((await home()).node.id,"desk_work");
  live.now+=8000;
  assert.equal((await home()).node.id,"bed_phone");
  assert.match((await home()).live_status.statusText,/查看合成通知/);
  assert.doesNotMatch(readFileSync(join(dir,"bedroom-state.json"),"utf8"),/查看合成通知/);
  live.tasks = [];
  await home(); live.now+=4000;
  live.quiet = { quiet_hours_start:"11:00",quiet_hours_end:"13:00" };
  assert.equal((await home()).node.id,"bed_sleep");
  db.runInTransaction(tx => tx.prepare("INSERT INTO notify_desktop_items VALUES (?,?,?,?,?,?,?,?)")
    .run("itm","urgent",1,"合成","私有提醒","urgent",null,new Date(noon).toISOString()));
  live.now+=4000;
  const urgent = await home();
  assert.equal(urgent.node.id,"desk_alert");
  assert.doesNotMatch(JSON.stringify(urgent), /私有提醒/);
  live.busy = true;
  assert.equal((await home({action:"wake"})).node.id,"bed_rest");
  live.now += 89_999;
  const resumed = new FeiyuRoomService(root,deps);
  assert.equal((await resumed.home()).home.node.id,"bed_rest");
  live.now++;
  assert.equal((await resumed.home()).home.node.id,"desk_work");
  const energy = (await resumed.home()).home.energy;
  live.now += 3600_000;
  assert.equal((await resumed.home()).home.energy,energy-3);
});

test("one-shot timeout and ended follow first edge once, even during manual priority", async t => {
  const { room,home,live,request } = fixture(t);
  const happy = await home({action:"play"});
  assert.equal(happy.node.id,"bed_happy");
  assert.equal(happy.node_advance_at,live.now+5000);
  live.busy = true;
  live.now += 4999;
  assert.equal((await home()).node.id,"bed_happy");
  live.now++;
  await room.background();
  assert.equal(room.status().current_node_id,"bed_rest");
  await home({action:"play"});
  const ended = async stamp => (await (await request("api/flow/ended",{node_id:"bed_happy",node_entered_at:stamp})).json()).home;
  assert.equal((await ended(happy.node_entered_at)).node.id,"bed_happy");
  assert.equal((await ended(live.now)).node.id,"bed_rest");
  assert.equal((await home()).live_status.manual,true);
});

test("automatic shortest transition path survives restart and takes the intended branch", async t => {
  const { home,room,live,root,deps } = fixture(t);
  const flow = room.store.read();
  flow.nodes.push(...["pick","pause","long"].map(id=>({...flow.nodes[1],id,role:"transition",loop:false,duration_sec:2})));
  flow.edges = flow.edges.filter(e=>e.to!=="bed_phone");
  for (const [from,to] of [["bed_rest","long"],["long","pause"],["pause","bed_phone"],["bed_rest","pick"],["pick","desk_work"],["pick","bed_phone"]])
    flow.edges.push({id:from+"-"+to,from,to,label:""});
  room.saveFlow(flow);
  live.tasks = [{status:"running",goal:"临时任务"}];
  assert.equal((await home()).node.id,"pick");
  live.now += 1000;
  assert.equal((await home()).node.id,"pick");
  live.now += 1000;
  const next = (await new FeiyuRoomService(root,deps).home()).home;
  assert.equal(next.prev_node_id,"pick");
  assert.equal(next.node.id,"bed_phone");
});

test("DF-028 migrates old destinations and keeps visits, notes and valid rows", async t=>{
  const {home,room,dir} = fixture(t);
  mkdirSync(dir);
  const old = { auto_sync:false, quick_actions:[
    {id:"go",label:"去工作",room:"her_room",spot:"desk"},
    {id:"removed",label:"已移除",room:"garden",spot:"gate"},
    {id:"bed",label:"休息",room:"her_room",spot:"bed"}, null, {id:"chat",label:"问问",send_to_soul:"你好"}],
    auto_rules:[{id:"phone",name:"看手机",enabled:true,trigger:"phone_activity",room:"living",spot:"sofa"}]};
  writeFileSync(join(dir,"custom-behaviors.json"),JSON.stringify(old));
  writeFileSync(join(dir,"room-state.json"),JSON.stringify({visits:2,affection:7,notes:[{at:noon,text:"旧便签"}]}));
  assert.equal(room.status().auto_sync,false);
  assert.equal(existsSync(room.store.configPath),false);
  const view = await home();
  assert.equal(view.visits,2); assert.equal(view.affection,7);
  assert.equal(view.notes[0].text,"旧便签");
  assert.deepEqual(view.config.quick_actions.map(q=>q.node_id),["desk_work","bed_sleep",undefined,"desk_study","bed_phone",undefined]);
  assert.equal(view.config.auto_rules[0].node_id,"bed_phone");
  assert.ok(existsSync(room.store.configPath));
  assert.deepEqual(JSON.parse(readFileSync(join(dir,"custom-behaviors.json"))),old);
});

test("behaviors preserve the graph, overnight rules use Beijing time and a quick action calls Soul once",async t=>{
  const {home,live,request,sent} = fixture(t);
  const {config} = await (await request("api/behaviors")).json();
  config.quick_actions.push({id:"ask",label:"找她",node_id:"desk_work",send_to_soul:"待办"});
  config.auto_rules.find(r => r.trigger === "late_idle").enabled = false;
  config.auto_rules.unshift({id:"night",name:"夜间",enabled:true,trigger:"time_range",start_hhmm:"23:00",end_hhmm:"01:00",node_id:"bed_sleep"});
  assert.equal((await request("api/behaviors",config)).status,200);
  live.now = Date.parse("2026-12-23T16:20:00Z");
  assert.equal((await home()).node.id,"bed_sleep");
  live.now += 40*60_000;
  assert.equal((await home()).node.id,"bed_rest");
  assert.equal((await home({action:"quick",id:"ask"})).node.id,"desk_work");
  assert.deepEqual(sent,[{text:"待办"}]);
  const flow = (await (await request("api/flow")).json()).config;
  assert.equal(flow.hotspots.length,8);
  flow.nodes[0].loop = false;
  assert.equal((await request("api/flow",flow)).status,400);
});

test("owner-only Soul status reads without creating saves, goto, move, act and TTL bubble", async t=>{
  const {room,dir,deps,live,request} = fixture(t);
  const tools = new Map();
  registerTools({ tools:{ register(def) {tools.set(def.name,def);} } },{defineTool:def=>def},deps,()=>"main",{room});
  const execute = (args,id="main")=>tools.get("dafeiyu_room_control").execute(args,{agent:{id}});
  assert.throws(()=>execute({action:"status"},"activity"),/主会话/);
  assert.equal((await execute({action:"status"})).nodes.length,7);
  assert.equal((await (await request("api/status")).json()).edges.length,6);
  assert.equal(existsSync(dir),false);
  assert.equal((await execute({action:"move",spot:"desk_work"})).lamp,true);
  assert.equal((await execute({action:"act",home_action:"lamp",on:false})).lamp,false);
  assert.equal((await execute({action:"act",home_action:"weather",weather:"snow"})).weather,"snow");
  assert.equal((await execute({action:"goto",node_id:"bed_phone"})).role,"phone");
  assert.equal((await execute({action:"bubble",text:"晚安",ttl_seconds:3})).bubble.until,live.now+3000);
  live.now += 3000;
  assert.equal((await execute({action:"status"})).bubble,null);
});

test("static assets all have exact routes, redirect and MIME", async t=>{
  const {request,routes} = fixture(t);
  const root = join(import.meta.dirname,"../room-assets");
  const files = readdirSync(root,{recursive:true}).filter(f=>statSync(join(root,f)).isFile());
  assert.equal(files.filter(f=>f.endsWith(".webp")).length,13);
  for (const file of files) assert.ok(routes.has(base+"room/"+file.replaceAll("\\","/")),file);
  assert.ok([...routes.keys()].every(path=>!path.endsWith("/") && !path.includes("garden")));
  const short = await request("room");
  assert.equal(short.status,302);
  assert.equal(short.headers.get("location"),"http://localhost"+base+"room/index.html");
  for (const [file,type] of [["index.html","text/html"],["style.css","text/css"],["app.js","text/javascript"],["scenes/pose-bed-rest.webp","image/webp"]])
    assert.equal((await request("room/"+file)).headers.get("content-type").split(";")[0],type);
});

test("bridge reports the latest active tool label without chat contents", async () => {
  const agent = { session: { id: "main", log: [
    { type: "turn/start", data: {} },
    { type: "user/message", data: { source: { kind: "dafeiyu-panel" }, content: [] } },
    { type: "assistant/message", data: { content: [{ type: "tool-call", id: "a", name: "dafeiyu_search_archive", arguments: { q: "私有内容" } }] } },
  ] } };
  const bridge = new SessionBridge({ id: () => "main", busy: () => true, agent: async () => agent });
  assert.deepEqual(await bridge.roomActivity(), { busy: true, tool: "翻查聊天记录" });
  agent.session.log.push({ type: "tool/result", data: { toolCallId: "a" } });
  assert.equal((await bridge.roomActivity()).tool, null);
});

test("upload, byte ranges, in-use media, exported ZIP import, theme switching and deletion",async t=>{
  const {request,room} = fixture(t);
  const bytes = Buffer.from("0123456789");
  const media = await (await request("api/media/upload",{filename:"片段.mp4",data_base64:bytes.toString("base64")})).json();
  assert.equal(media.media_kind,"video");
  const res = await request("api/custom-asset?file="+encodeURIComponent(media.file),undefined,{range:"bytes=3-6"});
  assert.equal(res.status,206); assert.equal(res.headers.get("content-range"),"bytes 3-6/10");
  assert.equal(await res.text(),"3456");
  const flow = room.store.read();
  const icon = await (await request("api/media/upload",{filename:"icon.png",data_base64:bytes.toString("base64")})).json();
  flow.quick_actions[0].icon = icon.file;
  Object.assign(flow.nodes[0],{media_kind:"video",src:media.src});
  assert.equal((await request("api/flow",flow)).status,200);
  const warning = await (await request("api/media/delete",{file:media.file})).json();
  assert.match(warning.error,/躺床发呆/);
  const exported = Buffer.from(await (await request("api/themes/export")).arrayBuffer());
  assert.ok(unzip(exported).has("cover.webp"));
  const {theme_id} = await (await request("api/themes/import",{filename:"test.zip",data_base64:exported.toString("base64")})).json();
  assert.equal((await request("api/themes/apply",{theme_id})).status,200);
  assert.equal((await request("api/media/delete",{file:media.file})).status,200);
  const src = room.store.read().nodes[0].src;
  const png = room.store.read().quick_actions[0].icon;
  assert.match(png,/^videos\//);
  assert.equal(await (await request("api/theme-asset?theme="+theme_id+"&file="+encodeURIComponent(png))).text(),"0123456789");
  const part = await request("api/theme-asset?theme="+theme_id+"&file="+encodeURIComponent(src),undefined,{range:"bytes=-3"});
  assert.equal(await part.text(),"789");
  assert.equal((await request("api/themes/apply",{theme_id:"builtin-bedroom"})).status,200);
  assert.equal((await request("api/themes/delete",{theme_id})).status,200);
  assert.equal((await (await request("api/themes")).json()).themes.length,1);
});

test("fish-house theme.json library binding, role mapping, stored and deflated round trip",async t=>{
  const {request,room,live,home} = fixture(t);
  const roles = ["wait","phone","both","work","both_done","work_done","action","transition"];
  const theme = {schema:1,meta:{name:"示例小屋"},config:{settings:{crossfade_ms:640},
    library:[{id:"m",video:"videos/demo.mp4",duration:2}],
    flow:{nodes:roles.map(role=>({id:role,label:role,role,media_id:"m",video:"videos/old.mp4",loop:true})),
      edges:[{from:"wait",to:"phone",label:"拿起手机"}]}}};
  const files = new Map([["theme.json",Buffer.from(JSON.stringify(theme))],["videos/demo.mp4",Buffer.from("synthetic content")]]);
  for (const compress of [false,true]) {
    const archive = zip(files,compress);
    const imported = await (await request("api/themes/import",{filename:"小屋.fishtheme",data_base64:archive.toString("base64")})).json();
    assert.equal(imported.theme_name,"示例小屋");
    const config = room.themes.get(imported.theme_id);
    assert.equal(config.crossfade_ms,640);
    assert.deepEqual(config.nodes.map(n=>n.role),["wait","phone","work","work","work","work","action","transition"]);
    assert.equal(config.nodes[4].loop,false);
    assert.equal(config.nodes[0].src,"videos/demo.mp4");
    assert.equal(config.edges[0].label,"拿起手机");
    assert.equal((await request("api/themes/apply",{theme_id:imported.theme_id})).status,200);
    live.busy = true;
    assert.equal((await home()).node.id,"both");
    const exported = unzip(room.themes.export(config));
    assert.equal([...exported.keys()].filter(k=>k.startsWith("videos/")).length,1);
    assert.equal(JSON.parse(exported.get("theme.json")).config.theme_name,"示例小屋");
  }
});

test("DF-030 · hot upgrade is stable and preserves custom furniture, actions and edges",async t=>{
  const {room,dir}=fixture(t);
  const config=room.store.read();
  config.nodes=config.nodes.filter(n=>n.id!=="desk_study");
  config.nodes.push({...config.nodes[0],id:"custom"});
  config.edges=config.edges.filter(e=>![e.from,e.to].includes("desk_study"));
  config.edges.push({id:"edge_11",from:"bed_rest",to:"custom",label:"原有连线"});
  config.quick_actions=config.quick_actions.filter(q=>q.id!=="study");
  config.auto_rules=config.auto_rules.slice(4);
  Object.assign(config.hotspots.find(h=>h.id==="nightstand"),{action_type:"interact",interact_action:"feed"});
  config.hotspots.push({...config.hotspots[0],id:"extra"});
  mkdirSync(dir);
  writeFileSync(room.store.configPath,JSON.stringify(config));
  const upgraded=room.store.read();
  assert.deepEqual(upgraded,room.store.read());
  assert.equal(upgraded.nodes.length,8);
  assert.equal(upgraded.hotspots.length,9);
  assert.equal(upgraded.hotspots.find(h=>h.id==="nightstand").action_type,"diary");
  assert.equal(upgraded.edges.filter(e=>[e.from,e.to].includes("desk_study")).length,4);
  assert.equal(upgraded.edges.find(e=>e.id==="edge_11").label,"原有连线");
  assert.equal(upgraded.auto_rules.length,9);
  assert.equal(upgraded.quick_actions.length,6);
  Object.assign(config.hotspots.find(h=>h.id==="nightstand"),{action_type:"bubble",bubble:"自定义水杯"});
  writeFileSync(room.store.configPath,JSON.stringify(config));
  assert.equal(room.store.read().hotspots.find(h=>h.id==="nightstand").bubble,"自定义水杯");
});

test("DF-030 · memory read/write split, ping, staged desk dwell, sleep debounce and lamp",async t=>{
  const {deps,home,live,dir}=fixture(t);
  let seq=3;
  deps.latestArchiveSeq=()=>seq;
  await home();
  // Read-only memory recall stays at desk_work, never hijacks desk_study.
  live.now+=12_000; live.busy=true; live.tool="记忆检索";
  assert.equal((await home()).node.id,"desk_work");
  // Actual diary / memory write enters desk_study after 6s desk-mode cooldown.
  live.now+=6000; live.tool="写手账";
  assert.equal((await home()).node.id,"desk_study");
  seq+=2;
  const ping=await home();
  assert.equal(ping.unread,2);
  assert.equal(ping.phone_ping_until,live.now+5500);
  assert.equal(ping.phone_ping_seq,1);
  assert.equal(ping.node.id,"desk_study");
  // Desk wrap-up linger (Scheme A): 0-12s stays warm-lit desk_study (no dark desk_neutral sit), >=12s returns directly to bed_rest.
  live.now+=5000; live.busy=false; live.tool=null;
  assert.equal((await home()).node.id,"desk_study");
  live.now+=11_999;
  const linger=await home();
  assert.equal(linger.node.id,"desk_study");
  assert.equal(linger.visual_pose,undefined);
  assert.equal(linger.lamp,true);
  assert.equal(JSON.parse(readFileSync(join(dir,"bedroom-state.json"),"utf8")).current_node_id,"desk_study");
  live.now++;
  const rested=await home();
  assert.equal(rested.node.id,"bed_rest");
  assert.equal(rested.visual_pose,undefined);
  live.now=Date.parse("2026-12-23T16:10:00Z");
  assert.equal((await home()).node.id,"bed_rest");
  live.now+=5000;
  assert.equal((await home()).node.id,"bed_sleep");
  // Automatic sleep entry must never refresh lastActive and wake her up.
  live.now+=5000;
  assert.equal((await home()).node.id,"bed_sleep");
  seq++;
  assert.equal((await home()).node.id,"bed_sleep");
  await home({action:"quick",id:"study"});
  const lamp=await home({action:"lamp"});
  assert.equal(lamp.lamp,false);
  assert.match(lamp.bubble.text,/摸黑写字/);
});

test("DF-030 · progressive lines remember the most recent five and reset the tap count",()=>{
  const say=runInNewContext(readFileSync(join(import.meta.dirname,"../room-assets/reactions.js"),"utf8")+";createReactions()");
  const lines=Array.from({length:20},(_,i)=>say("bed",i*100));
  assert.equal(lines[0],"嗯？");
  assert.match(lines[2],/收费/);
  assert.match(lines[5],/钻被窝/);
  lines.forEach((line,i)=>assert.ok(!lines.slice(Math.max(0,i-5),i).includes(line)));
  assert.equal(say("bed",40000),"嗯？");
  assert.notEqual(say("plant",40100),say("plant",40200));
});

test("DF-030 · greeting after two hours, morning rhythm, and awake idle murmurs use room counts",async t=>{
  const {home,live,deps}=fixture(t);
  deps.living={life:{energy:53,mood_label:"高兴"},observe(){},recentSignal:()=>null,senses:{status:()=>[]},
    settings:()=>({life_rhythm_room_bubbles:true})};
  live.now=Date.parse("2026-12-24T00:00:00Z");
  const first=await home({action:"visit"});
  assert.match(first.bubble.text,/早呀.*1 项安排/);
  live.now+=2*3600_000+1;
  const back=await home({action:"visit"});
  assert.equal(back.node.id,"desk_alert");
  assert.equal(back.bubble.text,"你回来啦～");
  live.now+=5000;
  assert.equal((await home()).node.id,"bed_rest");
  live.now+=16*60_000;
  assert.match((await home()).bubble.text,/1 (件|条)/);
});

test("DF-032 · living energy sync precedes mood_label and non-study pose clears 在灯下写手账", async t => {
  const { home, room, dir, live, deps } = fixture(t);
  let sig = "memory_write";
  deps.living = {
    life: { energy: 86, mood: 78, mood_label: "心里冒泡" },
    observe() {}, recentSignal: () => sig,
    senses: { status: () => [] },
    settings: () => ({ life_rhythm_room_bubbles: true }),
    wallpaperDiary: () => "",
  };
  await home({ action: "goto", node_id: "bed_phone" });
  const saved = JSON.parse(readFileSync(join(dir, "bedroom-state.json"), "utf8"));
  saved.energy = 15;
  saved.manual_until = live.now + 60_000;
  writeFileSync(join(dir, "bedroom-state.json"), JSON.stringify(saved));
  const resumed = new FeiyuRoomService(rootDir(dir), deps);
  const snap = await resumed.wallpaperSnapshot();
  assert.equal(snap.energy, 86);
  assert.notEqual(snap.mood_label, "有点累");
  const happy = (await resumed.home({ action: "pet" })).home;
  assert.equal(happy.node.id, "bed_happy");
  assert.notEqual(happy.live_status.statusText, "在灯下写手账");
  sig = null;
});

function rootDir(feiyuDir) {
  return join(feiyuDir, "..");
}

test("DF-032 · legacy nightstand hotspot migrates clear of dock while custom coords stay intact", async t => {
  const { home, room, dir } = fixture(t);
  const baseFlow = (await home()).config;
  const legacyFlow = JSON.parse(JSON.stringify(baseFlow));
  const night = legacyFlow.hotspots.find(h => h.id === "nightstand");
  Object.assign(night, { x: .13, y: .85, w: .16, h: .15 });
  writeFileSync(join(dir, "flow-config.json"), JSON.stringify(legacyFlow));
  const migrated = room.store.read(true).hotspots.find(h => h.id === "nightstand");
  assert.deepEqual([migrated.x, migrated.y, migrated.w, migrated.h], [.10, .78, .17, .20]);
  const customFlow = JSON.parse(JSON.stringify(baseFlow));
  Object.assign(customFlow.hotspots.find(h => h.id === "nightstand"), { x: .2, y: .7, w: .15, h: .15 });
  writeFileSync(join(dir, "flow-config.json"), JSON.stringify(customFlow));
  const preserved = room.store.read(true).hotspots.find(h => h.id === "nightstand");
  assert.deepEqual([preserved.x, preserved.y, preserved.w, preserved.h], [.2, .7, .15, .15]);
});

test("DF-032 · sleepy tap reactions exist and stay identical across room and wallpaper", () => {
  const roomSrc = readFileSync(join(import.meta.dirname, "../room-assets/reactions.js"), "utf8");
  const wpSrc = readFileSync(join(import.meta.dirname, "../../../wallpaper-engine/dafeiyu-bedroom/reactions.js"), "utf8");
  assert.equal(roomSrc, wpSrc);
  const say = runInNewContext(roomSrc + ";createReactions()");
  assert.match(say("sleep", 0), /睡|被子|梦|ZZZ|整理/);
});

test("DF-034 · motion-player stays identical across room and wallpaper and handles transitions, choreography and cleanup", async () => {
  const roomSrc = readFileSync(join(import.meta.dirname, "../room-assets/motion-player.js"), "utf8");
  const wpSrc = readFileSync(join(import.meta.dirname, "../../../wallpaper-engine/dafeiyu-bedroom/motion-player.js"), "utf8");
  assert.equal(roomSrc, wpSrc);
  const videos = [];
  const container = {
    style: { props: {}, setProperty(k, v) { this.props[k] = v; } },
    append(v) { if (!videos.includes(v)) videos.push(v); },
    querySelectorAll() { return [...videos]; },
  };
  const fakeDoc = {
    createElement(tag) {
      assert.equal(tag, "video");
      const v = {
        tagName: "VIDEO", muted: false, playsInline: false, preload: "", loop: false,
        paused: true, currentTime: 0, duration: 1, readyState: 0, error: null,
        className: "", dataset: {}, src: "", attrs: {},
        setAttribute(k, val) { this.attrs[k] = val; },
        removeAttribute(k) { if (k === "src") this.src = ""; },
        load() {},
        play() { this.paused = false; return Promise.resolve(); },
        pause() { this.paused = true; },
        remove() { const i = videos.indexOf(this); if (i >= 0) videos.splice(i, 1); },
        get offsetWidth() { return 1; },
      };
      return v;
    },
  };
  const manifest = {
    idles: {
      bed_rest: { id: "idle-bed-rest", src: "motion/idle-bed-rest.mp4", duration_sec: 1 },
      bed_phone: { id: "idle-bed-phone", src: "motion/idle-bed-phone.mp4", duration_sec: 1 },
      bed_phone_supine: { id: "idle-bed-phone-supine", src: "motion/idle-bed-phone-supine.mp4", duration_sec: 1 },
      desk_work: { id: "idle-desk-work", src: "motion/idle-desk-work.mp4", duration_sec: 1 },
    },
    transitions: {
      "bed_rest->desk_work": { id: "trans-bed-rest-to-desk-work", src: "motion/trans-bed-rest-to-desk-work.mp4", duration_sec: 1 },
      "bed_phone->bed_phone_supine": { id: "trans-bed-phone-to-supine", src: "motion/trans-bed-phone-to-supine.mp4", duration_sec: 1 },
      "bed_phone_supine->bed_phone": { id: "trans-bed-phone-supine-to-prone", src: "motion/trans-bed-phone-supine-to-prone.mp4", duration_sec: 1 },
    },
    choreography: {
      bed_phone: [
        { pose: "bed_phone", loops: 1 },
        { transition: "bed_phone->bed_phone_supine" },
        { pose: "bed_phone_supine", loops: 1 },
        { transition: "bed_phone_supine->bed_phone" },
      ],
    },
  };
  let running = true;
  const states = [];
  const create = runInNewContext(roomSrc + ";createMotionPlayer", {
    document: fakeDoc, setTimeout, clearTimeout,
  });
  const player = create({
    container, getManifest: () => manifest, isActive: () => running,
    onState: s => states.push(s),
  });
  // 1. Initial idle load
  player.setTarget("bed_rest", true);
  assert.equal(videos.length, 1);
  videos[0].readyState = 4; videos[0].oncanplay();
  assert.equal(player.status().phase, "idle");
  assert.equal(player.status().clipId, "idle-bed-rest");
  // Repeat same target must be a no-op
  player.setTarget("bed_rest", true);
  assert.equal(videos.length, 1);
  // 2. Direct transition bed_rest -> desk_work with preloaded standby idle
  player.setTarget("desk_work", true);
  const transV = videos.find(v => v.dataset.motionId === "trans-bed-rest-to-desk-work");
  const idleDeskV = videos.find(v => v.dataset.motionId === "idle-desk-work");
  assert.ok(transV && idleDeskV);
  transV.readyState = 4; transV.oncanplay();
  assert.equal(player.status().phase, "transition");
  assert.equal(transV.loop, false);
  idleDeskV.readyState = 4;
  transV.onended();
  assert.equal(player.status().phase, "idle");
  assert.equal(player.status().clipId, "idle-desk-work");
  assert.equal(idleDeskV.loop, true);
  await new Promise(r => setTimeout(r, 200));
  assert.equal(videos.length, 1);
  // 3. Pause/resume & living choreography bed_phone -> bed_phone_supine
  player.setTarget("bed_phone", true);
  const phoneV = videos.find(v => v.dataset.motionId === "idle-bed-phone");
  phoneV.readyState = 4; phoneV.oncanplay();
  assert.equal(player.status().poseId, "bed_phone");
  await new Promise(r => setTimeout(r, 980));
  assert.equal(phoneV.loop, false);
  const rollV = videos.find(v => v.dataset.motionId === "trans-bed-phone-to-supine");
  assert.ok(rollV);
  rollV.readyState = 4;
  phoneV.onended();
  assert.equal(player.status().phase, "transition");
  const supV = videos.find(v => v.dataset.motionId === "idle-bed-phone-supine");
  assert.ok(supV);
  supV.readyState = 4;
  rollV.onended();
  assert.equal(player.status().poseId, "bed_phone_supine");
  assert.equal(player.status().phase, "idle");
  // 4. Pause & stop cleanup leaves zero DOM videos
  running = false;
  player.setActive(false);
  assert.equal(supV.paused, true);
  player.setTarget("bed_phone", false);
  assert.equal(player.status().phase, "off");
  assert.equal(videos.length, 0);

  // 5. Duplicate canplay must not reset currentTime or replay; scene mismatch falls back to static
  running = true;
  player.setTarget("bed_rest", true, "scenes/pose-bed-rest.webp");
  const vRest = videos[0];
  vRest.readyState = 4; vRest.oncanplay();
  vRest.currentTime = 0.6;
  assert.equal(vRest.oncanplay, null);
  assert.equal(vRest.currentTime, 0.6);
  player.setTarget("desk_work", true, "scenes/pose-bed-happy.webp");
  assert.equal(player.status().phase, "off");
  assert.equal(videos.length, 0);

  // 6. Rapid A -> B -> C mid-load skips B->C transition and goes directly to C
  player.setTarget("bed_rest", true, "scenes/pose-bed-rest.webp");
  videos[0].readyState = 4; videos[0].oncanplay();
  player.setTarget("desk_work", true, "scenes/pose-desk-work.webp");
  assert.equal(player.status().phase, "transition");
  player.setTarget("bed_phone", true, "scenes/pose-bed-phone.webp");
  assert.equal(player.status().phase, "idle");
  assert.equal(player.status().nodeId, "bed_phone");
  const phone2 = videos.find(v => v.dataset.motionId === "idle-bed-phone");
  assert.ok(phone2);
  phone2.readyState = 4; phone2.oncanplay();
  assert.equal(player.status().poseId, "bed_phone");

  // 7. Choreography transition error still advances into supine and keeps choreography alive
  await new Promise(r => setTimeout(r, 980));
  const rollErr = videos.find(v => v.dataset.motionId === "trans-bed-phone-to-supine");
  assert.ok(rollErr);
  phone2.onended();
  rollErr.onerror();
  const sup2 = videos.find(v => v.dataset.motionId === "idle-bed-phone-supine");
  assert.ok(sup2);
  sup2.readyState = 4; sup2.oncanplay();
  assert.equal(player.status().poseId, "bed_phone_supine");
  assert.equal(player.status().phase, "idle");

  // 8. Play rejection marks asset failed and stops infinite poll retry until user toggles motion
  player.setTarget("bed_rest", false);
  player.setTarget("bed_rest", true, "scenes/pose-bed-rest.webp");
  const vFail = videos[0];
  vFail.play = () => Promise.reject(new Error("NotSupportedError"));
  vFail.readyState = 4; vFail.oncanplay();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(player.status().phase, "off");
  assert.equal(videos.length, 0);
  // Subsequent poll for same failing node must not retry
  player.setTarget("bed_rest", true, "scenes/pose-bed-rest.webp");
  assert.equal(videos.length, 0);
  // Explicit toggle off -> on clears failed cache
  player.setTarget("bed_rest", false);
  player.setTarget("bed_rest", true, "scenes/pose-bed-rest.webp");
  assert.equal(videos.length, 1);
  player.stop();

  // 9. Three-category v2: BFS multi-hop transition (bed_phone -> bed_rest -> desk_work) + complete one-shot actions (never chopped mid-play)
  manifest.transitions["bed_phone->bed_rest"] = { id: "trans-bed-phone-to-rest", src: "motion/trans-bed-phone-to-rest.mp4", duration_sec: 1 };
  manifest.actions = {
    bed_happy: { id: "act-bed-rest-happy", src: "motion/act-bed-rest-happy.mp4", hostPose: "bed_rest", scene: "scenes/pose-bed-happy.webp", duration_sec: 1 },
    bed_rest_stretch: { id: "act-bed-rest-stretch", src: "motion/act-bed-rest-stretch.mp4", hostPose: "bed_rest", ambient: true, duration_sec: 1 },
  };
  manifest.choreography.bed_rest = [
    { pose: "bed_rest", loops: 1 },
    { action: "bed_rest_stretch" },
  ];
  player.setTarget("bed_phone", true, "scenes/pose-bed-phone.webp");
  videos[0].readyState = 4; videos[0].oncanplay();
  assert.equal(player.status().poseId, "bed_phone");
  // Jump directly from bed_phone -> desk_work: must chain hop1 (phone->rest) -> hop2 (rest->desk_work) -> idle-desk-work
  player.setTarget("desk_work", true, "scenes/pose-desk-work.webp");
  const hop1 = videos.find(v => v.dataset.motionId === "trans-bed-phone-to-rest");
  const hop2Pre = videos.find(v => v.dataset.motionId === "trans-bed-rest-to-desk-work");
  assert.ok(hop1 && hop2Pre, "BFS must queue hop1 and preload hop2");
  hop1.readyState = 4; hop1.oncanplay();
  assert.equal(player.status().phase, "transition");
  hop2Pre.readyState = 4;
  hop1.onended();
  assert.equal(player.status().clipId, "trans-bed-rest-to-desk-work");
  const destDesk = videos.find(v => v.dataset.motionId === "idle-desk-work");
  assert.ok(destDesk, "hop2 must preload final destination idle");
  destDesk.readyState = 4;
  hop2Pre.onended();
  assert.equal(player.status().phase, "idle");
  assert.equal(player.status().poseId, "desk_work");

  // 10. One-shot action node (bed_happy) completes fully even if backend returns to bed_rest mid-play, then hands off seamlessly
  player.setTarget("bed_rest", false);
  player.setTarget("bed_rest", true, "scenes/pose-bed-rest.webp");
  videos[0].readyState = 4; videos[0].oncanplay();
  player.setTarget("bed_happy", true, "scenes/pose-bed-happy.webp");
  const happyV = videos.find(v => v.dataset.motionId === "act-bed-rest-happy");
  assert.ok(happyV);
  happyV.readyState = 4; happyV.oncanplay();
  assert.equal(player.status().phase, "action");
  assert.equal(happyV.loop, false);
  // Early return to bed_rest MUST NOT chop the running one-shot action!
  player.setTarget("bed_rest", true, "scenes/pose-bed-rest.webp");
  assert.equal(player.status().phase, "action");
  assert.equal(player.status().clipId, "act-bed-rest-happy");
  const restAfter = videos.findLast(v => v.dataset.motionId === "idle-bed-rest");
  assert.ok(restAfter);
  restAfter.readyState = 4;
  happyV.onended();
  assert.equal(player.status().phase, "idle");
  assert.equal(player.status().poseId, "bed_rest");
  assert.equal(player.status().clipId, "idle-bed-rest");

  // 11. Interactive playAction("bed_happy") works directly from idle bed_rest
  assert.equal(player.playAction("bed_happy"), true);
  assert.equal(player.status().phase, "action");
  assert.equal(player.playAction("bed_happy"), false, "ignored while action already playing");
  player.stop();
});

test("DF-034 · room routes expose single-source motion manifest including dist bundle path", async t => {
  const { request } = fixture(t);
  const res = await request("room/motion/manifest.js");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/javascript/);
  const body = await res.text();
  assert.match(body, /DAFEIYU_MOTION/);
  // Also confirm bundle-wallpaper.mjs placed dist/wallpaper-engine/dafeiyu-bedroom/motion/manifest.js
  assert.equal(existsSync(join(import.meta.dirname, "../dist/wallpaper-engine/dafeiyu-bedroom/motion/manifest.js")), true);
});

test("DF-038 · 3-tier concurrent arbitration: sticky background, foreground preemption, delayed urgent window and desk_neutral resume", async t => {
  const { deps, home, room, live, db } = fixture(t);
  const tracker = new RoomActivityTracker(() => live.now);
  deps.activity = tracker;
  let detail = { busy: false, tool: null, foreground: false, channel: null };
  deps.bridge.roomActivityDetail = async () => ({ ...detail });
  const observedRoles = [];
  deps.living = {
    life: { energy: 80, mood: 75, mood_label: "平静" },
    observe(role) { observedRoles.push(role); },
    recentSignal: () => null,
    senses: { status: () => [] },
    settings: () => ({ life_rhythm_room_bubbles: false }),
    wallpaperDiary: () => "",
  };

  // 1. Background phone task starts -> bed_phone immediately on initial wait.
  const endPhone = tracker.begin("phone", { trigger: "phone_activity", label: "整理群聊速记" });
  assert.equal((await home()).node.id, "bed_phone");

  // 2. Concurrent background work arrives -> Tier 2 sticky keeps bed_phone (no thrashing).
  live.now += 15_000;
  detail = { busy: true, tool: "查看今日概览", foreground: false, channel: "unknown" };
  assert.equal((await home()).node.id, "bed_phone");

  // 3. Foreground panel chat starts -> Tier 1 breaks cooldown immediately (0s) -> desk_work!
  detail = { busy: true, tool: "翻查聊天记录", foreground: true, channel: "panel" };
  const fg = await home();
  assert.equal(fg.node.id, "desk_work");
  assert.equal(fg.switch_priority, "foreground");

  // 4. Urgent notice arrives while foreground busy -> badge shows immediately, does NOT preempt or burn its 8s window.
  live.now += 10_000;
  db.runInTransaction(tx => tx.prepare("INSERT INTO notify_desktop_items VALUES (?,?,?,?,?,?,?,?)")
    .run("u1", "urgent", 1, "要紧", "私有内容", "urgent", null, new Date(live.now).toISOString()));
  const duringFg = await home();
  assert.equal(duringFg.node.id, "desk_work");
  assert.equal(duringFg.live_status.urgent, 1);

  // 5. Foreground ends after 15s (exceeding 12s cross-zone protection); background phone still running -> resumes bed_phone!
  live.now += 5_000;
  detail = { busy: false, tool: null, foreground: false, channel: null };
  assert.equal((await home()).node.id, "bed_phone");

  // 6. Phone task ends -> urgent alert STILL gets its full 8s window (was not burned while busy!).
  endPhone();
  live.now += 4_000;
  assert.equal((await home()).node.id, "desk_alert");
  live.now += 7_999;
  assert.equal((await home()).node.id, "desk_alert");
  live.now += 1;
  assert.equal((await home()).node.id, "bed_rest");

  // 7. Desk work ends -> warm 12s linger (no dark desk_neutral pause); follow-up work at 8s resumes smoothly, >=12s returns directly to bed_rest!
  detail = { busy: true, tool: null, foreground: true, channel: "panel" };
  assert.equal((await home()).node.id, "desk_work");
  detail = { busy: false, tool: null, foreground: false, channel: null };
  await home();
  live.now += 8_000;
  observedRoles.length = 0;
  const lingerSnap = await home();
  assert.equal(lingerSnap.node.id, "desk_work");
  assert.equal(lingerSnap.visual_pose, undefined);
  assert.equal(lingerSnap.lamp, true);
  assert.equal(observedRoles.at(-1), "work");
  const wpSnap = await room.wallpaperSnapshot();
  assert.equal(wpSnap.visual_pose, undefined);
  assert.equal(wpSnap.node_id, "desk_work");
  assert.equal(wpSnap.lamp, true);
  detail = { busy: true, tool: null, foreground: false, channel: "unknown" };
  const resumed = await home();
  assert.equal(resumed.node.id, "desk_work");
  assert.equal(resumed.visual_pose, undefined);
  assert.equal(resumed.lamp, true);

  // 8. Phone task arriving during warm 12s linger preempts immediately once >=12s at desk; otherwise >=12s idle returns directly to bed_rest!
  detail = { busy: false, tool: null, foreground: false, channel: null };
  await home();
  live.now += 6_000; // still within 12s linger, and >= 12s since desk entry
  assert.equal((await home()).node.id, "desk_work");
  const endPhone2 = tracker.begin("phone", { trigger: "phone_activity", label: "手机任务" });
  const toPhone = await home();
  assert.equal(toPhone.node.id, "bed_phone");
  assert.equal(toPhone.visual_pose, undefined);
  endPhone2();
});

test("DF-038 · SessionBridge.roomActivityDetail distinguishes panel/room/user-rpc/clawbot/internal and memory read vs write", async () => {
  const makeBridge = log => new SessionBridge({ id: () => "main", busy: () => true, agent: async () => ({ session: { id: "main", log } }) });

  // Panel + memory recall -> foreground work, NOT study!
  const bRecall = makeBridge([
    { type: "turn/start", data: {} },
    { type: "user/message", data: { source: { kind: "dafeiyu-panel" }, content: [] } },
    { type: "assistant/message", data: { content: [{ type: "tool-call", id: "t1", name: "dafeiyu_memory", arguments: { action: "recall", q: "茶" } }] } },
  ]);
  const dRecall = await bRecall.roomActivityDetail();
  assert.equal(dRecall.foreground, true);
  assert.equal(dRecall.channel, "panel");
  assert.equal(dRecall.pose, undefined);

  // Panel + memory propose -> NOT study!
  const bPropose = makeBridge([
    { type: "turn/start", data: {} },
    { type: "user/message", data: { source: { kind: "dafeiyu-panel", origin: "room" }, content: [] } },
    { type: "assistant/message", data: { content: [{ type: "tool-call", id: "t2", name: "dafeiyu_memory", arguments: { action: "propose", text: "候选" } }] } },
  ]);
  const dPropose = await bPropose.roomActivityDetail();
  assert.equal(dPropose.foreground, true);
  assert.equal(dPropose.channel, "room");
  assert.equal(dPropose.pose, undefined);

  // Panel + memory remember -> study!
  const bWrite = makeBridge([
    { type: "turn/start", data: {} },
    { type: "user/message", data: { source: { kind: "user-rpc" }, content: [] } },
    { type: "assistant/message", data: { content: [{ type: "tool-call", id: "t3", name: "dafeiyu_memory", arguments: { action: "remember", text: "记住" } }] } },
  ]);
  const dWrite = await bWrite.roomActivityDetail();
  assert.equal(dWrite.foreground, true);
  assert.equal(dWrite.channel, "user-rpc");
  assert.equal(dWrite.pose, "study");

  // ClawBot turn -> phone, NOT foreground!
  const bClaw = makeBridge([
    { type: "turn/start", data: {} },
    { type: "user/message", data: { source: { kind: "dafeiyu-owner" }, content: [] } },
    { type: "user/message", data: { source: { kind: "dafeiyu-presence" }, content: [] } },
  ]);
  const dClaw = await bClaw.roomActivityDetail();
  assert.equal(dClaw.foreground, false);
  assert.equal(dClaw.channel, "clawbot");
  assert.equal(dClaw.pose, "phone");

  // Internal activity report -> internal, NOT foreground!
  const bInternal = makeBridge([
    { type: "turn/start", data: {} },
    { type: "user/message", data: { source: { kind: "dafeiyu-activity-report" }, content: [] } },
  ]);
  const dInternal = await bInternal.roomActivityDetail();
  assert.equal(dInternal.foreground, false);
  assert.equal(dInternal.channel, "internal");
});

test("DF-038 · remote curated memory upsert emits study signal and concurrent phone/study pulses never overwrite each other", async () => {
  let now = noon;
  const tracker = new RoomActivityTracker(() => now);
  let notified = null;
  const soulStub = {
    activity: tracker,
    settings: () => ({ memory_backend: "hindsight" }),
    notify(kind) {
      notified = kind;
      tracker.pulse("study", 6_000, { trigger: kind });
    },
    memory: {},
  };
  let remoteCalled = false;
  const remoteStub = {
    getBankStatus: () => ({}),
    markSourcesExpiredInTx: () => {},
    async upsertCuratedDocument(doc) {
      assert.equal(tracker.hasRunning("study"), true, "study must be running during remote upsert");
      remoteCalled = true;
      return { bank_id: "b", document_id: doc.document_id, content_version: 1, status: "upserted" };
    },
    deleteCuratedDocument: async () => ({}),
    getCuratedDocumentById: async () => null,
    recallCurated: async () => [],
    recallReadOnlyForExternalBot: async () => [],
  };
  const routed = routeMemory(remoteStub, soulStub);
  tracker.pulse("phone", 4_000, { trigger: "phone_activity", label: "整理群聊速记" });
  await routed.upsertCuratedDocument({ document_id: "d1", category: "confirmed_fact", content_version: 1, content: "结论", reason: "确认", source_refs: [] });
  assert.equal(remoteCalled, true);
  assert.equal(notified, "memory_write");
  assert.equal(tracker.hasRunning("study"), false);
  const snap = tracker.snapshot(now);
  assert.deepEqual(snap.pulses.map(p => p.kind).sort(), ["phone", "study"]);
  now += 4_000;
  assert.deepEqual(tracker.snapshot(now).pulses.map(p => p.kind), ["study"]);
  now += 2_000;
  assert.equal(tracker.snapshot(now).pulses.length, 0);
});

test("DF-038 · motion-player v3: 4-hop BFS via desk_neutral, single pendingTarget protects active hop & action, random_sec choreography", async () => {
  const roomSrc = readFileSync(join(import.meta.dirname, "../room-assets/motion-player.js"), "utf8");
  const videos = [];
  const container = {
    style: { props: {}, setProperty(k, v) { this.props[k] = v; } },
    append(v) { if (!videos.includes(v)) videos.push(v); },
    querySelectorAll() { return [...videos]; },
  };
  const fakeDoc = {
    createElement() {
      const v = {
        tagName: "VIDEO", muted: false, playsInline: false, preload: "", loop: false,
        paused: true, currentTime: 0, duration: 4, readyState: 0, error: null,
        className: "", dataset: {}, src: "", attrs: {},
        setAttribute(k, val) { this.attrs[k] = val; },
        removeAttribute(k) { if (k === "src") this.src = ""; },
        load() {}, play() { this.paused = false; return Promise.resolve(); },
        pause() { this.paused = true; },
        remove() { const i = videos.indexOf(this); if (i >= 0) videos.splice(i, 1); },
        get offsetWidth() { return 1; },
      };
      return v;
    },
  };
  const manifest = {
    idles: {
      bed_rest: { id: "idle-bed-rest", src: "motion/idle-bed-rest.webm", duration_sec: 4 },
      bed_phone: { id: "idle-bed-phone", src: "motion/idle-bed-phone.webm", duration_sec: 4 },
      bed_phone_supine: { id: "idle-bed-phone-supine", src: "motion/idle-bed-phone-supine.webm", duration_sec: 4 },
      desk_neutral: { id: "idle-desk-neutral", src: "motion/idle-desk-neutral.webm", duration_sec: 4 },
      desk_work: { id: "idle-desk-work", src: "motion/idle-desk-work.webm", duration_sec: 4 },
      desk_study: { id: "idle-desk-study", src: "motion/idle-desk-study.webm", duration_sec: 4 },
    },
    actions: {
      bed_happy: { id: "act-bed-rest-happy", src: "motion/act-bed-rest-happy.webm", hostPose: "bed_rest", scene: "scenes/pose-bed-happy.webp", duration_sec: 3.5 },
      bed_rest_stretch: { id: "act-bed-rest-stretch", src: "motion/act-bed-rest-stretch.webm", hostPose: "bed_rest", ambient: true, duration_sec: 4.5 },
    },
    transitions: {
      "bed_phone_supine->bed_phone": { id: "t-sup-prone", src: "motion/t1.webm", duration_sec: 4 },
      "bed_phone->bed_rest": { id: "t-phone-rest", src: "motion/t2.webm", duration_sec: 4 },
      "bed_rest->desk_neutral": { id: "t-rest-neut", src: "motion/t3.webm", duration_sec: 4.5 },
      "desk_neutral->bed_rest": { id: "t-neut-rest", src: "motion/t4.webm", duration_sec: 4.5 },
      "desk_neutral->desk_work": { id: "t-neut-work", src: "motion/t5.webm", duration_sec: 2.5 },
      "desk_neutral->desk_study": { id: "t-neut-study", src: "motion/t6.webm", duration_sec: 2.5 },
    },
    choreography: {
      bed_rest: [
        { pose: "bed_rest", random_sec: [120, 240] },
        { action: "bed_rest_stretch" },
      ],
    },
  };
  const timers = [];
  const fakeSetTimeout = (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; };
  const fakeClearTimeout = t => { if (t) t.cleared = true; };
  const create = runInNewContext(roomSrc + ";createMotionPlayer", {
    document: fakeDoc, setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout,
  });
  const player = create({ container, getManifest: () => manifest, isActive: () => true });

  // 1. 4-hop BFS: bed_phone_supine -> bed_phone -> bed_rest -> desk_neutral -> desk_study
  player.setTarget("bed_phone_supine", true);
  videos[0].readyState = 4; videos[0].oncanplay();
  player.setTarget("desk_study", true);
  for (const id of ["t-sup-prone", "t-phone-rest", "t-rest-neut", "t-neut-study"]) {
    const hopV = videos.find(v => v.dataset.motionId === id);
    assert.ok(hopV, "expected hop " + id);
    hopV.readyState = 4;
    if (hopV.oncanplay) hopV.oncanplay();
    hopV.onended();
  }
  const studyV = videos.find(v => v.dataset.motionId === "idle-desk-study");
  assert.ok(studyV);
  studyV.readyState = 4;
  if (studyV.oncanplay) studyV.oncanplay();
  assert.equal(player.status().phase, "idle");
  assert.equal(player.status().poseId, "desk_study");

  // 2. Active hop protection with single pendingTarget: bed_rest -> desk_work mid-walk redirected to desk_study!
  player.stop();
  player.setTarget("bed_rest", true);
  const restV = videos[0];
  restV.readyState = 4; restV.oncanplay();
  // Verify random_sec [120, 240] scheduled inside valid range and repeat setTarget does not re-roll timer
  const choreoTimers = timers.filter(t => !t.cleared && t.ms >= 100_000);
  assert.equal(choreoTimers.length, 1);
  assert.ok(choreoTimers[0].ms >= 118_000 && choreoTimers[0].ms <= 242_000, "unexpected random_sec ms: " + choreoTimers[0].ms);
  const firstTimer = choreoTimers[0];
  player.setTarget("bed_rest", true);
  assert.equal(firstTimer.cleared, false, "repeat poll must not reset random choreography");

  player.setTarget("desk_work", true);
  const walkV = videos.find(v => v.dataset.motionId === "t-rest-neut");
  walkV.readyState = 4; walkV.oncanplay(); // Now actively playing hop 1!
  assert.equal(player.status().phase, "transition");
  // Mid-walk: redirect to bed_phone then overwrite with desk_study -> single pendingTarget keeps latest only!
  player.setTarget("bed_phone", true);
  player.setTarget("desk_study", true);
  assert.equal(player.status().clipId, "t-rest-neut", "must NOT chop actively playing hop");
  assert.equal(player.status().pendingNodeId, "desk_study");
  walkV.onended(); // Arrives at desk_neutral -> immediately re-routes to desk_neutral->desk_study!
  assert.equal(player.status().pendingNodeId, null);
  const toStudyV = videos.find(v => v.dataset.motionId === "t-neut-study");
  assert.ok(toStudyV, "must re-route directly from desk_neutral to desk_study");
  toStudyV.readyState = 4;
  if (toStudyV.oncanplay) toStudyV.oncanplay();
  toStudyV.onended();
  const study2 = videos.find(v => v.dataset.motionId === "idle-desk-study");
  assert.ok(study2);
  study2.readyState = 4;
  if (study2.oncanplay) study2.oncanplay();
  assert.equal(player.status().poseId, "desk_study");

  // 3. Running one-shot action queues different pendingTarget instead of chopping action!
  player.stop();
  player.setTarget("bed_rest", true);
  videos[0].readyState = 4; videos[0].oncanplay();
  assert.equal(player.playAction("bed_happy"), true);
  const happyV = videos.find(v => v.dataset.motionId === "act-bed-rest-happy");
  happyV.readyState = 4; happyV.oncanplay();
  player.setTarget("desk_neutral", true);
  assert.equal(player.status().phase, "action", "must finish one-shot action before leaving");
  assert.equal(player.status().pendingNodeId, "desk_neutral");
  happyV.onended();
  const walkAfterAction = videos.find(v => v.dataset.motionId === "t-rest-neut");
  assert.ok(walkAfterAction, "must start queued transition after one-shot completes");
  player.stop();
});

test("DF-038 · wallpaper-engine app.js 4-state offline machine holds pose on 1-2 fails, enters daytime bed_sleep on 3rd fail >=5s, resets ping baseline on reconnect", async () => {
  const wpApp = readFileSync(join(import.meta.dirname, "../../../wallpaper-engine/dafeiyu-bedroom/app.js"), "utf8");
  const wpReact = readFileSync(join(import.meta.dirname, "../../../wallpaper-engine/dafeiyu-bedroom/reactions.js"), "utf8");
  const makeEl = (id = "") => {
    const classes = new Set();
    const children = [];
    const el = {
      id, textContent: "", hidden: false, className: "", dataset: {}, src: "",
      style: { setProperty() {}, cssText: "" },
      classList: { toggle(k, v) { v === undefined ? (classes.has(k) ? classes.delete(k) : classes.add(k)) : (v ? classes.add(k) : classes.delete(k)); }, add(k) { classes.add(k); }, remove(k) { classes.delete(k); }, contains(k) { return classes.has(k); } },
      append(c) { children.push(c); }, remove() {},
      getContext() { return { translate() {}, clearRect() {}, save() {}, restore() {}, clip() {}, beginPath() {}, arc() {}, fill() {}, stroke() {}, moveTo() {}, lineTo() {}, createRadialGradient() { return { addColorStop() {} }; } }; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100 }; },
      get offsetWidth() { return 1; },
      animate() { return { onfinish: null }; },
      closest() { return null; },
    };
    return el;
  };
  const dom = new Map();
  const q = sel => {
    if (!dom.has(sel)) dom.set(sel, makeEl(sel.replace(/^#/, "")));
    return dom.get(sel);
  };
  const listeners = new Map();
  let fakeNow = Date.parse("2026-12-24T06:00:00Z"); // 14:00 Beijing daytime!
  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [fakeNow])); }
    static now() { return fakeNow; }
    getHours() { return 14; }
    getMinutes() { return 0; }
  }
  const scheduled = [];
  const intervals = [];
  const fakeFetchQueue = [];
  const ctx = {
    Date: FakeDate,
    URL,
    AbortController,
    Path2D: class { moveTo() {} lineTo() {} closePath() {} },
    HTMLVideoElement: class {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    setTimeout: (fn, ms) => { const t = { fn, ms, cleared: false }; scheduled.push(t); return t; },
    clearTimeout: t => { if (t) t.cleared = true; },
    setInterval: (fn, ms) => { const t = { fn, ms, cleared: false }; intervals.push(t); return t; },
    clearInterval: t => { if (t) t.cleared = true; },
    fetch: async () => {
      const next = fakeFetchQueue.shift();
      if (!next) throw new Error("ECONNREFUSED");
      if (next instanceof Error) throw next;
      return { ok: true, json: async () => next };
    },
    document: {
      hidden: false,
      body: makeEl("body"),
      querySelector: q,
      querySelectorAll: () => [],
      createElement: tag => makeEl(tag),
      addEventListener(ev, fn) { listeners.set("doc:" + ev, fn); },
    },
    window: {
      addEventListener(ev, fn) { listeners.set("win:" + ev, fn); },
    },
  };
  ctx.window.document = ctx.document;
  runInNewContext(wpReact + "\n" + wpApp, ctx);

  // 1. Initial online snapshot (desk_work, ping_seq=3)
  fakeFetchQueue.push({
    ok: true, enabled: true, online: true, service: "dafeiyu-wallpaper",
    node_id: "desk_work", role: "work", media_kind: "builtin", src: "scenes/pose-desk-work.webp",
    lamp: true, weather: "day", status_text: "书桌办公", bubble: "", phone_ping_seq: 3, counts: { matters: 1, todos: 2 },
  });
  listeners.get("win:DOMContentLoaded")();
  await new Promise(r => setImmediate(r));
  let dbg = ctx.window.__wallpaperDebug();
  assert.equal(dbg.connState, "online");
  assert.equal(dbg.nodeId, "desk_work");

  const runNextPoll = async dt => {
    fakeNow += dt;
    const pollTask = scheduled.findLast(t => !t.cleared && t.ms >= 1800);
    assert.ok(pollTask, "expected next poll timer");
    pollTask.cleared = true;
    await pollTask.fn();
    await new Promise(r => setImmediate(r));
  };

  // 2. 1st failure (+1.8s) -> suspect, STILL holds desk_work!
  fakeFetchQueue.push(new Error("ECONNREFUSED"));
  await runNextPoll(1800);
  dbg = ctx.window.__wallpaperDebug();
  assert.equal(dbg.connState, "suspect");
  assert.equal(dbg.nodeId, "desk_work");

  // 3. 2nd failure (+1.8s) -> suspect, STILL holds desk_work!
  fakeFetchQueue.push(new Error("ECONNREFUSED"));
  await runNextPoll(1800);
  dbg = ctx.window.__wallpaperDebug();
  assert.equal(dbg.connState, "suspect");
  assert.equal(dbg.nodeId, "desk_work");

  // 4. 3rd failure (+1.8s -> 5.4s since last online) -> offline -> all-day bed_sleep even at 14:00!
  fakeFetchQueue.push(new Error("ECONNREFUSED"));
  await runNextPoll(1800);
  dbg = ctx.window.__wallpaperDebug();
  assert.equal(dbg.connState, "offline");
  assert.equal(dbg.nodeId, "bed_sleep");

  // 5. Clock tick during daytime (14:00) MUST NOT override offline bed_sleep!
  const clockTask = intervals.find(t => !t.cleared && t.ms === 1000);
  assert.ok(clockTask);
  clockTask.fn();
  assert.equal(ctx.window.__wallpaperDebug().nodeId, "bed_sleep");

  // 6. Reconnect with higher phone_ping_seq=9 resets baseline without false ping flash!
  fakeFetchQueue.push({
    ok: true, enabled: true, online: true, service: "dafeiyu-wallpaper",
    node_id: "bed_rest", role: "wait", media_kind: "builtin", src: "scenes/pose-bed-rest.webp",
    lamp: false, weather: "day", status_text: "躺床发呆", bubble: "", phone_ping_seq: 9, counts: { matters: 1, todos: 2 },
  });
  await runNextPoll(3600);
  dbg = ctx.window.__wallpaperDebug();
  assert.equal(dbg.connState, "online");
  assert.equal(dbg.nodeId, "bed_rest");
  assert.equal(dbg.pingCount, 0, "reconnect must reset ping baseline without false flash");
  assert.equal(dbg.phonePingSeq, 9);

  // 7. P2-7: Gateway disabled -> re-enabled with higher seq must also reset ping baseline without false flash!
  fakeFetchQueue.push({ ok: true, enabled: false, online: false });
  await runNextPoll(1800);
  assert.equal(ctx.window.__wallpaperDebug().connState, "disabled");
  fakeFetchQueue.push({
    ok: true, enabled: true, online: true, service: "dafeiyu-wallpaper",
    node_id: "bed_rest", role: "wait", media_kind: "builtin", src: "scenes/pose-bed-rest.webp",
    lamp: false, weather: "day", status_text: "躺床发呆", bubble: "", phone_ping_seq: 15, counts: { matters: 1, todos: 2 },
  });
  await runNextPoll(1800);
  dbg = ctx.window.__wallpaperDebug();
  assert.equal(dbg.connState, "online");
  assert.equal(dbg.pingCount, 0, "re-enabling after gateway disabled must reset ping baseline");
  assert.equal(dbg.phonePingSeq, 15);
});

test("DF-038 · GPT Ultra P1/P2 audit fixes: manual lamp vs urgent, late restart stays asleep, protected pulse keeps neutral, lamp toggle from neutral, 2->1->2 urgent, route say, activity_diary read-only, mid-walk bed_happy preserved, unstarted action cancel", async t => {
  // P1-1: Manual lamp click in same tick as new urgent notice must NOT consume urgent's 8s window / 10m cooldown!
  {
    const { home, live, db } = fixture(t);
    await home();
    live.now += 5_000;
    db.runInTransaction(tx => tx.prepare("INSERT INTO notify_desktop_items VALUES (?,?,?,?,?,?,?,?)")
      .run("u-lamp", "urgent", 1, "要紧", "私有", "urgent", null, new Date(live.now).toISOString()));
    const clicked = await home({ action: "lamp" });
    assert.equal(clicked.node.id, "bed_rest");
    // After 90s manual expires, the unread urgent notice MUST still trigger desk_alert!
    live.now += 90_000;
    assert.equal((await home()).node.id, "desk_alert");
  }

  // P1-3: Late-night restart while already asleep MUST keep bed_sleep instead of waking to bed_rest!
  {
    const { home, live, root, deps } = fixture(t);
    await home();
    live.now = Date.parse("2026-12-23T16:10:00Z"); // 00:10 Beijing (>40m idle since noon)
    await home();
    live.now += 5_000;
    assert.equal((await home()).node.id, "bed_sleep");
    // Restart service at 00:25 Beijing -> must stay bed_sleep immediately!
    live.now += 15 * 60_000;
    const restarted = new FeiyuRoomService(root, deps);
    assert.equal((await restarted.home()).home.node.id, "bed_sleep");
    // Morning (07:05 Beijing) wakes cleanly back to bed_rest!
    live.now = Date.parse("2026-12-23T23:05:00Z");
    assert.equal((await restarted.home()).home.node.id, "bed_rest");
  }

  // P2-1: Protected short phone pulse during 12s desk linger must NOT reset deskIdleSince; at 12s returns directly to bed_rest!
  {
    const { home, live, deps } = fixture(t);
    const tracker = new RoomActivityTracker(() => live.now);
    deps.activity = tracker;
    live.busy = true;
    assert.equal((await home()).node.id, "desk_work");
    live.busy = false;
    await home(); // deskIdleSince = T (entered desk_work at T)
    live.now += 8_000; // T+8s -> warm linger (still < 12s cross-zone protection!)
    assert.equal((await home()).node.id, "desk_work");
    assert.equal((await home()).visual_pose, undefined);
    assert.equal((await home()).lamp, true);
    // Phone pulse arrives at T+8s, blocked by 12s cross-zone hold, expires at T+11.5s -> preserves deskIdleSince = T!
    tracker.pulse("phone", 3_000, { trigger: "phone_activity" });
    assert.equal((await home()).node.id, "desk_work");
    live.now += 3_500; // T+11.5s -> pulse expired; still in 12s warm linger!
    assert.equal((await home()).node.id, "desk_work");
    live.now += 500; // T+12.0s -> linger expired -> returns directly to bed_rest (no dark desk_neutral sit)!
    assert.equal((await home()).node.id, "bed_rest");
    assert.equal((await home()).visual_pose, undefined);
  }

  // P2-3: Unread urgent 2 -> 1 -> 2 (new rowid!) triggers desk_alert again without waiting 10m cooldown!
  {
    const { home, live, db } = fixture(t);
    await home();
    live.now += 5_000;
    db.runInTransaction(tx => {
      tx.prepare("INSERT INTO notify_desktop_items VALUES (?,?,?,?,?,?,?,?)").run("a1", "ev1", 1, "u1", "x", "urgent", null, new Date(live.now).toISOString());
      tx.prepare("INSERT INTO notify_desktop_items VALUES (?,?,?,?,?,?,?,?)").run("a2", "ev2", 1, "u2", "x", "urgent", null, new Date(live.now).toISOString());
    });
    assert.equal((await home()).node.id, "desk_alert");
    live.now += 8_000;
    assert.equal((await home()).node.id, "bed_rest");
    // Mark one read (2 -> 1), then insert a brand-new urgent item (1 -> 2)!
    db.runInTransaction(tx => {
      tx.prepare("UPDATE notify_desktop_items SET read_at=? WHERE event_id='ev1'").run(new Date(live.now).toISOString());
      tx.prepare("INSERT INTO notify_desktop_items VALUES (?,?,?,?,?,?,?,?)").run("a3", "ev3", 1, "u3", "x", "urgent", null, new Date(live.now).toISOString());
    });
    live.now += 4_000;
    assert.equal((await home()).node.id, "desk_alert");
  }

  // P2-4: Custom Flow multi-hop transition preserves auto_rule.say on destination arrival!
  {
    const { home, room, live } = fixture(t);
    const flow = room.store.read();
    flow.nodes.push({ ...flow.nodes[1], id: "pick_phone", role: "transition", loop: false, duration_sec: 2 });
    flow.edges = flow.edges.filter(e => !(e.from === "bed_rest" && e.to === "bed_phone"));
    flow.edges.push({ id: "e-rp", from: "bed_rest", to: "pick_phone", label: "" }, { id: "e-pp", from: "pick_phone", to: "bed_phone", label: "" });
    flow.auto_rules.find(r => r.trigger === "phone_activity").say = "自定义拿起手机台词";
    room.saveFlow(flow);
    live.tasks = [{ status: "running", goal: "合成" }];
    assert.equal((await home()).node.id, "pick_phone");
    live.now += 2_000;
    const arrived = await home();
    assert.equal(arrived.node.id, "bed_phone");
    assert.equal(arrived.bubble.text, "自定义拿起手机台词");
  }

  // P2-5: Read-only dafeiyu_activity_diary MUST NOT trigger pose="study"!
  {
    const bActDiary = new SessionBridge({
      id: () => "main", busy: () => true,
      agent: async () => ({ session: { id: "main", log: [
        { type: "turn/start", data: {} },
        { type: "user/message", data: { source: { kind: "dafeiyu-panel" }, content: [] } },
        { type: "assistant/message", data: { content: [{ type: "tool-call", id: "ad1", name: "dafeiyu_activity_diary", arguments: {} }] } },
      ] } }),
    });
    const d = await bActDiary.roomActivityDetail();
    assert.equal(d.pose, undefined);
    assert.equal(d.foreground, true);
  }

  // P1-2 + P2-6: Mid-walk backend timeout (bed_happy -> bed_rest) MUST still play act-bed-rest-happy; unstarted action cancels cleanly!
  {
    const roomSrc = readFileSync(join(import.meta.dirname, "../room-assets/motion-player.js"), "utf8");
    const videos = [];
    const container = {
      style: { props: {}, setProperty(k, v) { this.props[k] = v; } },
      append(v) { if (!videos.includes(v)) videos.push(v); },
      querySelectorAll() { return [...videos]; },
    };
    const fakeDoc = {
      createElement() {
        return {
          tagName: "VIDEO", muted: false, playsInline: false, preload: "", loop: false,
          paused: true, currentTime: 0, duration: 4, readyState: 0, error: null,
          className: "", dataset: {}, src: "", attrs: {},
          setAttribute(k, val) { this.attrs[k] = val; },
          removeAttribute(k) { if (k === "src") this.src = ""; },
          load() {}, play() { this.paused = false; return Promise.resolve(); },
          pause() { this.paused = true; },
          remove() { const i = videos.indexOf(this); if (i >= 0) videos.splice(i, 1); },
          get offsetWidth() { return 1; },
        };
      },
    };
    const manifest = {
      idles: {
        bed_rest: { id: "idle-bed-rest", src: "motion/idle-bed-rest.webm", duration_sec: 4 },
        desk_neutral: { id: "idle-desk-neutral", src: "motion/idle-desk-neutral.webm", duration_sec: 4 },
        desk_study: { id: "idle-desk-study", src: "motion/idle-desk-study.webm", duration_sec: 4 },
        desk_work: { id: "idle-desk-work", src: "motion/idle-desk-work.webm", duration_sec: 4 },
      },
      actions: {
        bed_happy: { id: "act-bed-rest-happy", src: "motion/act-bed-rest-happy.webm", hostPose: "bed_rest", scene: "scenes/pose-bed-happy.webp", duration_sec: 3.5 },
      },
      transitions: {
        "desk_study->desk_neutral": { id: "t-study-neut", src: "motion/t1.webm", duration_sec: 2.5 },
        "desk_neutral->bed_rest": { id: "t-neut-rest", src: "motion/t2.webm", duration_sec: 5 },
      },
    };
    const create = runInNewContext(roomSrc + ";createMotionPlayer", { document: fakeDoc, setTimeout, clearTimeout });
    const player = create({ container, getManifest: () => manifest, isActive: () => true });

    // P1-2: From desk_study -> bed_happy (2-hop walk), backend times out to bed_rest mid-walk -> act-bed-rest-happy MUST still play!
    player.setTarget("desk_study", true);
    videos[0].readyState = 4; videos[0].oncanplay();
    player.setTarget("bed_happy", true);
    const hop1 = videos.find(v => v.dataset.motionId === "t-study-neut");
    hop1.readyState = 4; hop1.oncanplay();
    hop1.onended();
    const hop2 = videos.find(v => v.dataset.motionId === "t-neut-rest");
    hop2.readyState = 4; if (hop2.oncanplay) hop2.oncanplay();
    // Backend times out bed_happy back to bed_rest mid-walk!
    player.setTarget("bed_rest", true);
    assert.equal(player.status().pendingNodeId, null, "hostPose timeout must preserve finalActionClip instead of setting pendingTarget");
    hop2.onended();
    assert.equal(player.status().phase, "action", "must still play full act-bed-rest-happy upon arrival");
    const happyV = videos.find(v => v.dataset.motionId === "act-bed-rest-happy");
    assert.ok(happyV);
    happyV.readyState = 4; if (happyV.oncanplay) happyV.oncanplay();
    happyV.onended();
    const restEnd = videos.find(v => v.dataset.motionId === "idle-bed-rest");
    assert.ok(restEnd);
    restEnd.readyState = 4; if (restEnd.oncanplay) restEnd.oncanplay();
    assert.equal(player.status().phase, "idle");
    assert.equal(player.status().poseId, "bed_rest");

    // P2-6: Unstarted loading action (before canplay) cancels cleanly when redirected, and does NOT double-play on rollback!
    player.setTarget("bed_happy", true);
    assert.equal(player.status().phase, "action");
    // Before happy video calls oncanplay -> switch to desk_work immediately!
    player.setTarget("desk_work", true);
    assert.equal(player.status().phase, "idle", "unstarted action must cancel directly to desk_work");
    assert.equal(player.status().nodeId, "desk_work");
    player.stop();
  }
});

test("DF-038 · GPT Ultra Round 2 fixes: between-hop loading preserves bed_happy, paused action cancels cleanly, quick lamp from neutral, legacy alert_seen backfill, custom one-shot alert cooldown, short pulse persists last_active_at, returning welcome lamp matches node, stale custom video error never cancels offline sleep", async t => {
  // 1. P1 (Round 2): Between-hop loading gap (after hop1 ended, before hop2 oncanplay) + hostPose timeout preserves act-bed-rest-happy!
  // 2. P2-6 (Round 2): Paused during action load (isActive()=false) -> redirecting cancels immediately instead of getting stuck in action!
  {
    const roomSrc = readFileSync(join(import.meta.dirname, "../room-assets/motion-player.js"), "utf8");
    const videos = [];
    const container = {
      style: { props: {}, setProperty(k, v) { this.props[k] = v; } },
      append(v) { if (!videos.includes(v)) videos.push(v); },
      querySelectorAll() { return [...videos]; },
    };
    const fakeDoc = {
      createElement() {
        return {
          tagName: "VIDEO", muted: false, playsInline: false, preload: "", loop: false,
          paused: true, currentTime: 0, duration: 4, readyState: 0, error: null,
          className: "", dataset: {}, src: "", attrs: {},
          setAttribute(k, val) { this.attrs[k] = val; },
          removeAttribute(k) { if (k === "src") this.src = ""; },
          load() {}, play() { this.paused = false; return Promise.resolve(); },
          pause() { this.paused = true; },
          remove() { const i = videos.indexOf(this); if (i >= 0) videos.splice(i, 1); },
          get offsetWidth() { return 1; },
        };
      },
    };
    const manifest = {
      idles: {
        bed_rest: { id: "idle-bed-rest", src: "motion/idle-bed-rest.webm", duration_sec: 4 },
        desk_neutral: { id: "idle-desk-neutral", src: "motion/idle-desk-neutral.webm", duration_sec: 4 },
        desk_study: { id: "idle-desk-study", src: "motion/idle-desk-study.webm", duration_sec: 4 },
        desk_work: { id: "idle-desk-work", src: "motion/idle-desk-work.webm", duration_sec: 4 },
      },
      actions: {
        bed_happy: { id: "act-bed-rest-happy", src: "motion/act-bed-rest-happy.webm", hostPose: "bed_rest", scene: "scenes/pose-bed-happy.webp", duration_sec: 3.5 },
      },
      transitions: {
        "desk_study->desk_neutral": { id: "t-study-neut", src: "motion/t1.webm", duration_sec: 2.5 },
        "desk_neutral->bed_rest": { id: "t-neut-rest", src: "motion/t2.webm", duration_sec: 5 },
      },
    };
    let activeFlag = true;
    const create = runInNewContext(roomSrc + ";createMotionPlayer", { document: fakeDoc, setTimeout, clearTimeout });
    const player = create({ container, getManifest: () => manifest, isActive: () => activeFlag });

    player.setTarget("desk_study", true);
    videos[0].readyState = 4; videos[0].oncanplay();
    player.setTarget("bed_happy", true);
    const hop1 = videos.find(v => v.dataset.motionId === "t-study-neut");
    hop1.readyState = 4; hop1.oncanplay();
    hop1.onended();
    // Exact between-hop gap: hop2 is STILL loading (readyState = 0, oncanplay NOT fired yet)!
    const hop2 = videos.find(v => v.dataset.motionId === "t-neut-rest");
    assert.ok(hop2);
    player.setTarget("bed_rest", true);
    assert.equal(player.status().phase, "transition", "must keep hop2 and finalActionClip during between-hop loading gap");
    hop2.readyState = 4; if (hop2.oncanplay) hop2.oncanplay();
    hop2.onended();
    assert.equal(player.status().phase, "action", "must still play act-bed-rest-happy after hop2 finishes");
    const happyV = videos.find(v => v.dataset.motionId === "act-bed-rest-happy");
    happyV.readyState = 4; if (happyV.oncanplay) happyV.oncanplay();
    happyV.onended();
    const restV = videos.find(v => v.dataset.motionId === "idle-bed-rest");
    restV.readyState = 4; if (restV.oncanplay) restV.oncanplay();
    assert.equal(player.status().poseId, "bed_rest");

    // P2-6: Pause before loading bed_happy -> ready fires while paused -> redirecting to desk_work cancels cleanly!
    activeFlag = false;
    player.setActive(false);
    player.setTarget("bed_happy", true);
    const pausedHappy = videos.findLast(v => v.dataset.motionId === "act-bed-rest-happy");
    pausedHappy.readyState = 4; if (pausedHappy.oncanplay) pausedHappy.oncanplay();
    assert.equal(pausedHappy.paused, true);
    // P2-6 (Round 3): Pause + resume BEFORE new action's oncanplay fires MUST NOT mark unstarted action as playing!
    activeFlag = true;
    player.setTarget("bed_rest", true);
    const restBeforePause = videos.findLast(v => v.dataset.motionId === "idle-bed-rest");
    restBeforePause.readyState = 4; if (restBeforePause.oncanplay) restBeforePause.oncanplay();
    player.setTarget("bed_happy", true); // loadingSlot = happy (readyState=0, not yet revealed)
    activeFlag = false; player.setActive(false);
    activeFlag = true; player.setActive(true); // resumes old bed_rest slot, NOT unstarted happy!
    player.setTarget("desk_work", true);
    assert.equal(player.status().phase, "idle", "resume before oncanplay must not protect unstarted action");
    assert.equal(player.status().pendingNodeId, null);
    assert.equal(player.status().nodeId, "desk_work");

    // P2-6 (Round 4): Between-hop gap (hop1 ended, hop2 still loading) -> pause + resume MUST NOT mark unstarted hop2 as playing!
    player.stop();
    player.setTarget("desk_study", true);
    const study3 = videos.findLast(v => v.dataset.motionId === "idle-desk-study");
    study3.readyState = 4; if (study3.oncanplay) study3.oncanplay();
    player.setTarget("bed_rest", true);
    const h1 = videos.findLast(v => v.dataset.motionId === "t-study-neut");
    h1.readyState = 4; if (h1.oncanplay) h1.oncanplay();
    h1.onended(); // hop2 (t-neut-rest) is now in loadingSlot (readyState=0)!
    activeFlag = false; player.setActive(false);
    activeFlag = true; player.setActive(true);
    player.setTarget("desk_work", true);
    assert.equal(player.status().pendingNodeId, null, "resume during between-hop load must not protect unstarted hop2");
    assert.equal(player.status().nodeId, "desk_work");
    player.stop();
  }

  // 3. P2-4 (Round 2): Bottom-bar quick action { action: "quick", id: "lamp" } during warm desk linger toggles lamp cleanly!
  {
    const { home, live } = fixture(t);
    live.busy = true;
    assert.equal((await home()).node.id, "desk_work");
    live.busy = false;
    await home();
    live.now += 8_000;
    const lingering = await home();
    assert.equal(lingering.node.id, "desk_work");
    assert.equal(lingering.lamp, true);
    const dimmed = await home({ action: "quick", id: "lamp" });
    assert.equal(dimmed.lamp, false);
    assert.equal(dimmed.visual_pose, undefined);
  }

  // 4. P2-2 (Round 2): Custom transition -> non-looping desk_alert stamps alert_seen cooldown and does NOT repeat after 11s!
  {
    const { home, room, live, db } = fixture(t);
    const flow = room.store.read();
    flow.nodes.push({ ...flow.nodes[4], id: "walk_alert", role: "transition", loop: false, duration_sec: 2 });
    const alertNode = flow.nodes.find(n => n.id === "desk_alert");
    alertNode.loop = false;
    alertNode.duration_sec = 3;
    flow.edges = flow.edges.filter(e => !(e.from === "bed_rest" && e.to === "desk_alert") && !(e.from === "desk_alert"));
    flow.edges.push(
      { id: "e-ra", from: "bed_rest", to: "walk_alert", label: "" },
      { id: "e-wa", from: "walk_alert", to: "desk_alert", label: "" },
      { id: "e-ar", from: "desk_alert", to: "bed_rest", label: "" },
    );
    room.saveFlow(flow);
    db.runInTransaction(tx => tx.prepare("INSERT INTO notify_desktop_items VALUES (?,?,?,?,?,?,?,?)")
      .run("oa1", "oev1", 1, "u", "x", "urgent", null, new Date(live.now).toISOString()));
    assert.equal((await home()).node.id, "walk_alert");
    live.now += 2_000;
    assert.equal((await home()).node.id, "desk_alert");
    live.now += 3_000;
    assert.equal((await home()).node.id, "bed_rest");
    // Poll continuously every 1.5s for 15s (exact Round 3 repro: must NEVER re-trigger walk_alert / desk_alert!).
    for (let i = 0; i < 10; i++) {
      live.now += 1_500;
      assert.equal((await home()).node.id, "bed_rest", "one-shot alert must not replay during remaining 8s window or 10m cooldown (step " + i + ")");
    }
  }

  // 5. P2-3 (Round 2): Protected short pulse during late-night sleep persists last_active_at so restart does NOT bypass 40m idle!
  {
    const { home, live, root, deps } = fixture(t);
    const tracker = new RoomActivityTracker(() => live.now);
    deps.activity = tracker;
    await home();
    live.now = Date.parse("2026-12-23T16:10:00Z"); // 00:10 Beijing
    await home();
    live.now += 5_000;
    assert.equal((await home()).node.id, "bed_sleep");
    // 1s later (<4s hold): brief phone pulse updates real activity time -> must persist!
    live.now += 1_000;
    tracker.pulse("phone", 2_000, { trigger: "phone_activity" });
    await home();
    // Restart 5m later at 00:15 Beijing -> only 5m since real activity (<40m), must NOT immediately re-sleep!
    live.now += 5 * 60_000;
    const restarted = new FeiyuRoomService(root, deps);
    assert.equal((await restarted.home()).home.node.id, "bed_rest");
  }

  // 6. P2-5 (Round 2): Legacy alert_seen without last_id backfills rowid baseline so subsequent 2->1->2 triggers desk_alert!
  {
    const { home, live, db, dir, root, deps } = fixture(t);
    await home();
    live.now += 5_000;
    db.runInTransaction(tx => {
      tx.prepare("INSERT INTO notify_desktop_items VALUES (?,?,?,?,?,?,?,?)").run("la1", "lev1", 1, "u1", "x", "urgent", null, new Date(live.now).toISOString());
      tx.prepare("INSERT INTO notify_desktop_items VALUES (?,?,?,?,?,?,?,?)").run("la2", "lev2", 1, "u2", "x", "urgent", null, new Date(live.now).toISOString());
    });
    const saved = JSON.parse(readFileSync(join(dir, "bedroom-state.json"), "utf8"));
    saved.alert_seen = { count: 2, until: live.now - 1000, again: live.now + 600_000 }; // legacy save without last_id!
    writeFileSync(join(dir, "bedroom-state.json"), JSON.stringify(saved));
    const upgraded = new FeiyuRoomService(root, deps);
    assert.equal((await upgraded.home()).home.node.id, "bed_rest"); // backfills last_id = 2!
    db.runInTransaction(tx => {
      tx.prepare("UPDATE notify_desktop_items SET read_at=? WHERE event_id='lev1'").run(new Date(live.now).toISOString());
      tx.prepare("INSERT INTO notify_desktop_items VALUES (?,?,?,?,?,?,?,?)").run("la3", "lev3", 1, "u3", "x", "urgent", null, new Date(live.now).toISOString());
    });
    live.now += 4_000;
    assert.equal((await upgraded.home()).home.node.id, "desk_alert");
  }

  // 7. P2-7 (Round 2): Returning after >2 hours switches to desk_alert WITH matching lamp=true on the very first response!
  {
    const { home, live, deps } = fixture(t);
    deps.living = { life: { energy: 70, mood_label: "平静" }, observe() {}, recentSignal: () => null, senses: { status: () => [] }, settings: () => ({ life_rhythm_room_bubbles: true }) };
    await home({ action: "visit" });
    live.now += 2 * 3600_000 + 1;
    const back = await home({ action: "visit" });
    assert.equal(back.node.id, "desk_alert");
    assert.equal(back.lamp, true, "welcome desk_alert must report lamp=true immediately");
  }

  // 8. P2-8 (Round 2): Stale custom video error firing while offline bed_sleep is loading MUST NOT cancel offline sleep!
  {
    const wpApp = readFileSync(join(import.meta.dirname, "../../../wallpaper-engine/dafeiyu-bedroom/app.js"), "utf8");
    const wpReact = readFileSync(join(import.meta.dirname, "../../../wallpaper-engine/dafeiyu-bedroom/reactions.js"), "utf8");
    const createdLayers = [];
    const makeEl = (tag = "") => {
      const classes = new Set();
      return {
        tagName: tag.toUpperCase(), id: tag, textContent: "", hidden: false, className: "", dataset: {}, src: "",
        style: { setProperty() {}, cssText: "" },
        classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
        append(c) { createdLayers.push(c); }, remove() {}, pause() {}, load() {}, removeAttribute() {}, play() { return Promise.resolve(); },
        getContext() { return { translate() {}, clearRect() {}, save() {}, restore() {}, clip() {}, beginPath() {}, arc() {}, fill() {}, stroke() {}, moveTo() {}, lineTo() {}, createRadialGradient() { return { addColorStop() {} }; } }; },
        getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100 }; },
        get offsetWidth() { return 1; },
        animate() { return { onfinish: null }; },
      };
    };
    const dom = new Map();
    const q = sel => { if (!dom.has(sel)) dom.set(sel, makeEl(sel)); return dom.get(sel); };
    const listeners = new Map();
    let fakeNow = Date.parse("2026-12-24T06:00:00Z");
    class FakeDate extends Date {
      constructor(...a) { super(...(a.length ? a : [fakeNow])); }
      static now() { return fakeNow; }
      getHours() { return 14; }
      getMinutes() { return 0; }
    }
    const scheduled = [];
    const fetchQueue = [
      { ok: true, enabled: true, online: true, service: "dafeiyu-wallpaper", node_id: "custom1", role: "wait", media_kind: "video", src: "videos/c.webm", media_url: "/api/wallpaper/media?file=c.webm&theme=t1", lamp: false, weather: "day", status_text: "", bubble: "", phone_ping_seq: 1, counts: { matters: 0, todos: 0 } },
      new Error("ECONNREFUSED"), new Error("ECONNREFUSED"), new Error("ECONNREFUSED"),
    ];
    const ctx = {
      Date: FakeDate, URL, AbortController, Path2D: class { moveTo() {} lineTo() {} closePath() {} },
      HTMLVideoElement: class {}, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
      setTimeout: (fn, ms) => { const t = { fn, ms, cleared: false }; scheduled.push(t); return t; },
      clearTimeout: t => { if (t) t.cleared = true; }, setInterval: () => 1, clearInterval: () => {},
      fetch: async () => { const n = fetchQueue.shift(); if (n instanceof Error) throw n; return { ok: true, json: async () => n }; },
      document: { hidden: false, body: makeEl("body"), querySelector: q, querySelectorAll: () => [], createElement: tag => makeEl(tag), addEventListener(ev, fn) { listeners.set("doc:" + ev, fn); } },
      window: { addEventListener(ev, fn) { listeners.set("win:" + ev, fn); } },
    };
    ctx.window.document = ctx.document;
    runInNewContext(wpReact + "\n" + wpApp, ctx);
    listeners.get("win:DOMContentLoaded")();
    await new Promise(r => setImmediate(r));
    const customVideo = createdLayers.find(l => l.dataset.src?.includes("c.webm"));
    assert.ok(customVideo);
    customVideo.oncanplay(); // shown = customVideo!
    // Trigger 3 consecutive failures -> enters offline bed_sleep (loading = pose-bed-sleep.webp)!
    for (let i = 0; i < 3; i++) {
      fakeNow += 1800;
      const pollTask = scheduled.findLast(t => !t.cleared && t.ms >= 1800);
      pollTask.cleared = true;
      await pollTask.fn();
      await new Promise(r => setImmediate(r));
    }
    const sleepImg = createdLayers.findLast(l => l.dataset.src === "scenes/pose-bed-sleep.webp");
    assert.ok(sleepImg);
    // Stale customVideo fires onerror while sleepImg is still loading!
    customVideo.onerror();
    // sleepImg must STILL be the active loading layer (NOT replaced by pose-bed-rest.webp)!
    assert.equal(createdLayers.at(-1), sleepImg);
    sleepImg.onload();
    assert.equal(ctx.window.__wallpaperDebug().nodeId, "bed_sleep");
    assert.equal(ctx.window.__wallpaperDebug().ready, true);
  }
});
