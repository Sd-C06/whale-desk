import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createArchiveService } from "@dafeiyu/archive";
import { openStateDb } from "@dafeiyu/contracts";
import { InMemoryOwnerChatBridgeReferenceFake } from "@dafeiyu/contracts/testing";
import { createGatewayServer, createOutboxService } from "../dist/index.js";

const repo = fileURLToPath(new URL("../../../../", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "dafeiyu-seam2b-"));
const archive = createArchiveService({archive_db_path:join(root,"archive.sqlite3"),
  search_index_db_path:join(root,"search.sqlite3"), fts5_enabled:true});
const state = openStateDb(join(root,"state.sqlite3"));
const outbox = createOutboxService({state_db:state});
let ownerTurns = 0;
const bridge = new InMemoryOwnerChatBridgeReferenceFake(req => { ownerTurns++; return "回复：" + req.text; });
const gateway = createGatewayServer({host:"127.0.0.1",port:0,owner_bearer_token:"seam-owner",
  clawbot_bearer_token:"seam-clawbot",archive,outbox,owner_chat_bridge:bridge});
const qq = process.env.QQ_PYTHON || "python";
function interpreter(name, location) { return process.env[name] || (existsSync(location) ? location : qq); }
const wechat = interpreter("WECHAT_PYTHON",join(process.env.LOCALAPPDATA ?? "", "Dafeiyu/wechat/venv/Scripts/python.exe"));
const clawbot = interpreter("CLAWBOT_PYTHON",join(process.env.APPDATA ?? "", "uv/tools/astrbot/Scripts/python.exe"));

async function python(exe, file, ...args) {
  const { stdout, stderr } = await promisify(execFile)(exe, ["-B","-X","utf8",join(repo,file),...args], {
    cwd:root, timeout:90_000,
    env:{...process.env, ASTRBOT_ROOT:root, PYTHONIOENCODING:"utf-8", NO_PROXY:"127.0.0.1,localhost",
      M5_TEST_PORT:String(gateway.address().port)},
  });
  console.log(file, args.join(" "), stderr.match(/Ran \d+ tests?[^\n]*/)?.[0] ?? stdout.trim().split("\n").at(-1));
}

try {
  await gateway.start();
  const client = "dsh-dafeiyu/packages/gateway/test/seam_client.py";
  await python(qq,"qq-adapter/test_capture.py");
  await python(wechat,"wechat-adapter/test_group_collector.py");
  await python(wechat,"wechat-adapter/test_gateway_compat.py");
  await python(clawbot,"clawbot-adapter/test_conversation.py");
  await python(qq,client,"qq");
  await python(wechat,client,"wechat");
  const changes = archive.pullChanges({after_seq:0,limit:10}).items;
  const originals = ["合成 QQ 群原文","[回复:42]合成正文[按钮:详情][转发:fixture][JSON卡片:合成标题]",
    "合成微信群原文","合成微信私聊原文","合成同文","合成同文","旧安排 Room 305","合成后续"];
  assert.equal(changes.length, originals.length);
  assert.equal(new Set(changes.map(c => c.record_id)).size, originals.length);
  for (const [index, text] of originals.entries()) {
    const { namespace, record_id } = changes[index];
    const response = await fetch(`http://127.0.0.1:${gateway.address().port}/api/sources/${namespace}/${record_id}`,
      {headers:{ Authorization:"Bearer seam-owner" }});
    assert.equal(response.status,200);
    const record = await response.json();
    assert.equal(record.id,record_id); assert.equal(record.metadata.message_id,record.message_id);
    if (index === 1) {
      assert.equal(record.account_id, "2468");
      assert.equal(record.conversation_id, "1357");
      assert.equal(record.message_id, "88");
    }
    if (index === 2) assert.equal(record.metadata.sender_id_type,"display_name");
    if (index >= 3) {
      assert.equal(record.metadata.conversation_title, "好友备注");
      assert.equal(record.metadata.sender_name, "好友备注");
      assert.equal(record.conversation_id, "wechat-peer");
      assert.equal(changes[index].display_name, "好友备注");
    }
    assert.equal(record.text,text); assert.equal(record.conversation_type,index === 1 || index >= 3 ? "private" : "group");
    assert.equal(record.time_source,index >= 2 ? "observed" : "platform");
    if (index >= 2) {
      assert.equal(record.needs_review, true);
      assert.equal(record.capture_method, index === 3 ? "wxocr-screen" : "rapidocr-screen");
    }
  }
  const gaps = archive.listCaptureGaps({});
  assert.equal(gaps.length,2);
  assert.equal(gaps.find(g => g.reason === "no_screen_overlap").scope_key,changes[2].scope_key);
  assert.equal(gaps.find(g => g.reason === "onebot_6201_disconnected").account_id,"2468");
  state.runInTransaction(tx => outbox.enqueueInTx(tx,{event_id:"fixture-alarm",version:1,route:"clawbot",binding_version:1,
    account_id:"bot",owner_id:"owner",body:"合成主动推送",available_at:new Date().toISOString(),
    expires_at:new Date(Date.now()+300_000).toISOString()}));
  await python(clawbot,client,"clawbot");
  assert.equal(ownerTurns,1);
  const [job] = outbox.listOutboxStatus({event_id:"fixture-alarm"});
  assert.equal(job.status,"platform_accepted"); assert.equal(job.attempt,2); assert.equal(job.unknown_retry_count,0);
  console.log("Seam-2B OK: 8 original sources, 1 scoped and 1 account gap, 1 owner turn, waiting_context → platform_accepted");
} finally {
  await gateway.close(); archive.close(); state.close(); rmSync(root,{recursive:true,force:true});
}
