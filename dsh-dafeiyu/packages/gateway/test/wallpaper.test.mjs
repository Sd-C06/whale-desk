import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createGatewayServer } from "../dist/index.js";

async function gateway(t, options) {
  const server = createGatewayServer({host:"127.0.0.1",port:0,owner_bearer_token:"synthetic-owner",
    clawbot_bearer_token:"synthetic-channel",...options});
  await server.start();
  t.after(()=>server.close());
  return (path,init)=>fetch("http://127.0.0.1:"+server.address().port+"/api/wallpaper/"+path,init);
}
test("DF-031 · optional wallpaper callbacks and disabled state",async t=>{
  const absent=await gateway(t,{});
  assert.equal((await absent("state")).status,404);
  const get=await gateway(t,{wallpaper_state:()=>null,wallpaper_media:async()=>null});
  for (const path of ["state","media"]) {
    const res=await get(path,{method:"OPTIONS"});
    assert.equal(res.status,204);
    assert.equal(res.headers.get("access-control-allow-origin"),"*");
    assert.equal(res.headers.get("access-control-allow-methods"),"GET, OPTIONS");
    assert.equal(res.headers.get("cache-control"),"no-store");
  }
  assert.deepEqual(await (await get("state")).json(),{ok:true,enabled:false,online:false});
  assert.equal((await get("media?file=photo.png")).status,404);
});

test("DF-031 · visual fields only, including nested counts and senses",async t=>{
  const get=await gateway(t,{wallpaper_state:async()=>({
    node_id:"desk_study",phone_ping_seq:3,diary_preview:"鱼".repeat(128),
    counts:{matters:4,todos:1,title:"私有标题"},senses:[{sense:"see",state:"active",summary:"私有画面"}],
    sender:"私有姓名",token:"私有凭据",chat:"私有聊天",notes:"私有便签",bubble:{text:"私有回复"},
  })});
  const res=await get("state");
  assert.equal(res.headers.get("access-control-allow-origin"),"*");
  const view=await res.json();
  assert.equal(view.service,"dafeiyu-wallpaper");
  assert.equal(view.node_id,"desk_study");
  assert.equal(view.phone_ping_seq,3);
  assert.equal(view.diary_preview.length,120);
  assert.deepEqual(view.counts,{matters:4,todos:1,pending:0,backlog:0});
  assert.deepEqual(view.senses,[{sense:"see",state:"active"}]);
  assert.doesNotMatch(JSON.stringify(view),/私有/);
});

test("DF-031 · streaming video, single ranges, suffixes and unavailable assets",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"dfy-wallpaper-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,"loop.webm");
  writeFileSync(path,"0123456789");
  const get=await gateway(t,{wallpaper_media:({file,theme})=>{
    assert.equal(file,"loop.webm");
    return theme==="sea" ? {path,content_type:"video/webm"} : null;
  }});
  const url="media?file=loop.webm&theme=sea";
  assert.equal(await (await get(url)).text(),"0123456789");
  for(const [range,body,span] of [["bytes=3-5","345","3-5"],["bytes=7-","789","7-9"],["bytes=-2","89","8-9"]]) {
    const res=await get(url,{headers:{range}});
    assert.equal(res.status,206);
    assert.equal(res.headers.get("accept-ranges"),"bytes");
    assert.equal(res.headers.get("content-range"),"bytes "+span+"/10");
    assert.equal(res.headers.get("content-type"),"video/webm");
    assert.equal(await res.text(),body);
  }
  assert.equal((await get(url,{headers:{range:"bytes=15-"}})).status,416);
  assert.equal((await get("media?file=notes.json")).status,404);
  assert.equal((await get("media?file=..%2Floop.webm")).status,404);
});
