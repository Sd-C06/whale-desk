import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DafeiyuError, openStateDb } from "@dafeiyu/contracts";
import { FakeClock, InMemoryArchiveReferenceFake, InMemoryOwnerChatBridgeReferenceFake } from "@dafeiyu/contracts/testing";
import { createGatewayServer, createOutboxService } from "../dist/index.js";
import { createArchiveService } from "@dafeiyu/archive";

const channel = { account_id: "fixture-bot", owner_id: "fixture-owner" };
const channelToken = "channel-fixture", ownerToken = "owner-fixture";
const claim = { ...channel, limit: 1 };
const input = { ...channel, event_id: "event", version: 1, route: "clawbot", binding_version: 1,
  body: "test alert", available_at: "2026-12-12T00:00:00.000Z", expires_at: "2026-12-13T00:00:00.000Z" };
const result = (job, status) => ({ delivery_id: job.delivery_id, lease_token: job.lease_token, status });

async function fixture(t, reply, onConversationMetadata, realArchive = false) {
  const root = mkdtempSync(join(tmpdir(), "gateway-"));
  const state = openStateDb(join(root, "state.sqlite3"));
  const clock = new FakeClock();
  const archive = realArchive ? createArchiveService({ archive_db_path: join(root, "archive.sqlite3"),
    search_index_db_path: join(root, "index.sqlite3"), fts5_enabled: false, clock }) : new InMemoryArchiveReferenceFake({ clock });
  const bridge = new InMemoryOwnerChatBridgeReferenceFake(reply);
  const outbox = createOutboxService({ state_db: state, clock });
  const server = createGatewayServer({ host: "127.0.0.1", port: 0, owner_bearer_token: ownerToken,
    clawbot_bearer_token: channelToken, onConversationMetadata, archive, outbox, owner_chat_bridge: bridge, clock });
  t.after(async () => {
    await server.close(); archive.close(); state.close(); rmSync(root, { recursive: true, force: true });
  });
  assert.equal(server.address(), null);
  await server.start();
  const { host, port } = server.address();
  assert.equal(host, "127.0.0.1");
  async function http(path, token, body) {
    const response = await fetch(`http://${host}:${port}/api/${path}`, {
      method: body === undefined ? "GET" : "POST", body: JSON.stringify(body),
      headers: token ? { Authorization: "Bearer " + token, "Content-Type": "application/json" } : {},
    });
    return [response.status, await response.json()];
  }
  const enqueue = overrides => state.runInTransaction(tx => outbox.enqueueInTx(tx, { ...input, ...overrides }));
  return { state, clock, archive, outbox, bridge, http, enqueue, server, root };
}

test("phone webhook and ADB share a real observation receipt without advancing the scheduler", async t => {
  const { archive, http, clock } = await fixture(t, undefined, undefined, true);
  const path = "ingest/phone-notifications";
  const request = { receiver_account_ref: "secondary", device_ref: "phone", notification_key: "slot",
    observed_at: clock.now().toISOString(), notification_updated_ms: clock.now().getTime(),
    notification_when_ms: null, title: "合成讨论", text: "[2条]甲: 报到", source: "webhook-notification" };
  const [status, first] = await http(path, ownerToken, request);
  assert.equal(status, 201);
  assert.equal(first.match_status, "unmatched");
  const adb = { ...request, source: "adb-notification", parsed_body: "报到", parsed_sender: "甲", unread_count: 2, truncated: false };
  assert.deepEqual(await http(path, ownerToken, adb), [200, { ...first, status: "duplicate" }]);
  assert.equal((await http(path, ownerToken, { ...adb, notification_updated_ms: adb.notification_updated_ms + 1 }))[0], 201);
  assert.equal(archive.listPhoneNotifications()[1].parsed_body, "报到");
  assert.equal(archive.phoneNotificationStats("secondary").total, 2);
  assert.equal(archive.pullChanges({ after_seq: 0, limit: 1 }).items.length, 0);
});

test("M5-AC1: adapter routes, legacy health, split credentials, stable request and archive receipts", async t => {
  let calls = 0;
  const { archive, http, clock, enqueue, server } = await fixture(t, req => {
    calls++;
    if (req.text === "busy") throw new DafeiyuError("SESSION_BUSY", "busy", true);
    if (req.text === "offline") throw new Error("service offline");
    return "answer " + calls;
  });
  for (const path of ["ingest/messages","ingest/capture-gap","sources/qq-inbox/no",
    "clawbot/binding","clawbot/message","clawbot/outbox/claim","clawbot/outbox/result"]) {
    const body = path.startsWith("sources/") ? undefined : {};
    for (const token of [null, path.startsWith("clawbot/") ? ownerToken : channelToken])
      assert.equal((await http(path, token, body))[0], 401, path);
  }
  assert.equal((await http("health"))[1].service, "bf65-console");
  const msg = { platform: "wechat", account_id: "receiver", conversation_type: "group", conversation_id: "chat",
    message_id: "observed-1", text: "one", occurred_at: "2026-12-12T00:00:00+00:00",
    time_source: "observed", capture_method: "rapidocr-screen", needs_review: true };
  const [created, {source_ref: ref}] = await http("ingest/messages", ownerToken, msg);
  assert.equal(created, 201);
  assert.deepEqual(await http("ingest/messages", ownerToken, msg), [200, {status:"duplicate", source_ref:ref}]);
  assert.deepEqual(await http("ingest/messages", ownerToken, {...msg, message_id:"other"}),
    [200, {status:"ignored_ocr_duplicate", source_ref:ref}]);
  const [read, record] = await http(`sources/${ref.namespace}/${ref.record_id}`, ownerToken);
  assert.equal(read, 200); assert.equal(record.text, msg.text); assert.equal(record.needs_review, true);
  assert.equal(record.observed_at, "2026-12-12T00:00:00.000Z");
  const [posted, gap] = await http("ingest/capture-gap", ownerToken, {
    platform:"wechat",account_id:"receiver",scope_key:ref.scope_key,gap_start_at:record.observed_at,
    gap_end_at:record.observed_at,reason:"no_screen_overlap" });
  assert.equal(posted, 201); assert.equal(archive.listCaptureGaps({})[0].gap_id, gap.gap_id);
  const inbound = { account_id:channel.account_id,sender_id:channel.owner_id,chat_type:"private",message_id:"1",text:"hello" };
  assert.equal((await http("clawbot/message", channelToken, inbound))[0], 403);
  assert.equal((await http("clawbot/outbox/claim", channelToken, claim))[0], 403);
  assert.equal((await http("clawbot/binding", channelToken, channel))[1].binding_version, 1);
  assert.equal((await http("clawbot/message",channelToken,{...inbound,chat_type:"group"}))[0],403);
  assert.equal((await http("clawbot/message",channelToken,{...inbound,sender_id:"stranger"}))[0],403);
  const replies = await Promise.all([1,2].map(() => http("clawbot/message", channelToken, inbound)));
  assert.equal(replies[0][0], 200); assert.equal(calls,1); assert.deepEqual(replies[0], replies[1]);
  assert.match(replies[0][1].request_id, /^clawbot-[a-f0-9]{64}$/);
  const explicit = {...inbound, request_id:"explicit"};
  assert.deepEqual(await http("clawbot/message", channelToken, explicit), await http("clawbot/message", channelToken, explicit));
  assert.equal(calls,2);
  const unicode = await http("clawbot/message",channelToken,{...inbound, message_id:"消息😀"});
  assert.equal(unicode[1].request_id, "clawbot-fb29b6b4deb994aeff90ba5b4ef686bf8ad15abf5c56dfc13a3407a83b9806dc");
  for (const [text, code, status] of [["busy","session_busy",409],["offline","upstream_unavailable",502]]) {
    const response = await http("clawbot/message", channelToken, {...inbound, request_id:text,text});
    assert.equal(response[0],status); assert.equal(response[1].error.code,code);
  }
  const added = enqueue({});
  const [claimed, {items:[job]}] = await http("clawbot/outbox/claim",channelToken,claim);
  assert.equal(claimed,200); assert.equal(job.delivery_id,added.delivery_id);
  const reported = await http("clawbot/outbox/result",channelToken,result(job,"platform_accepted"));
  assert.equal(reported[0],200); assert.equal(reported[1].status,"platform_accepted");
  clock.set("2027-10-12T00:00:00.000Z");
  archive.runRetentionPurge({older_than_months:1,dry_run:false});
  assert.deepEqual(await http("ingest/messages",ownerToken,msg),[200,{status:"ignored_purged",source_ref:ref}]);
  assert.equal((await http("sources/wechat-inbox/" + ref.record_id, ownerToken))[0],404);
  await server.close(); assert.equal(server.address(),null);
});

test("M5-AC1: reopened gateway replays its SQLite reply before invoking the bridge", async t => {
  const { root, http, server, archive, bridge } = await fixture(t);
  await http("clawbot/binding",channelToken,channel);
  const req = {account_id:channel.account_id,sender_id:channel.owner_id,chat_type:"private",message_id:"1",request_id:"r",text:"hello"};
  const [code, expected] = await http("clawbot/message",channelToken,req);
  assert.equal(code,200);
  await server.close();
  const db = openStateDb(join(root,"state.sqlite3"));
  const restarted = createGatewayServer({host:"127.0.0.1",port:0,archive,owner_bearer_token:ownerToken,
    clawbot_bearer_token:channelToken, outbox:createOutboxService({state_db:db}),
    owner_chat_bridge:{ getBinding:() => bridge.getBinding(), sendOwnerMessage:() => assert.fail("duplicate turn") } });
  try {
    await restarted.start();
    const response = await fetch(`http://127.0.0.1:${restarted.address().port}/api/clawbot/message`,{
      method:"POST",headers:{Authorization:"Bearer "+channelToken},body:JSON.stringify(req)});
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),expected);
  } finally { await restarted.close(); db.close(); }
});

test("M5-AC2: leases, crash recovery, duplicate receipts, bounded unknown retry across connections", async t => {
  const { state, clock, root, outbox, enqueue } = await fixture(t);
  const secondDb = openStateDb(join(root, "state.sqlite3"));
  t.after(() => secondDb.close());
  const second = createOutboxService({state_db:secondDb, clock});
  assert.throws(() => createOutboxService({ state_db:state, max_unknown_retries:2 }));
  assert.throws(() => state.runInTransaction(tx => {
    outbox.enqueueInTx(tx,input); throw new Error("rollback");
  }));
  assert.deepEqual(outbox.listOutboxStatus({}), []);
  const pending = enqueue({});
  assert.equal(pending.status,"pending"); assert.deepEqual(enqueue({}), pending);
  const [first] = outbox.claimOutbox(claim);
  assert.equal(first.status,"sending"); assert.deepEqual(second.claimOutbox(claim),[]);
  const unknown = result(first,"unknown");
  assert.equal(second.reportOutboxResult(unknown).status,"unknown");
  const [retry] = second.claimOutbox(claim);
  assert.equal(retry.unknown_retry_count,1); assert.equal(retry.attempt,2); assert.notEqual(retry.lease_token,first.lease_token);
  assert.equal(outbox.reportOutboxResult(unknown).lease_token,retry.lease_token);
  assert.throws(() => outbox.reportOutboxResult(result(first,"platform_accepted")), {code:"SESSION_BUSY"});
  const stopped = outbox.reportOutboxResult({ ...result(retry,"unknown"),
    error_code:"segment_rejected", error_message:"消息段发送失败" });
  const [diagnostic] = second.listOutboxStatus({ status:"unknown" });
  assert.equal(diagnostic.last_error_code, "unknown_retry_exhausted");
  assert.match(diagnostic.last_error_msg, /segment_rejected.*消息段发送失败/);
  assert.equal(stopped.status,"unknown"); assert.deepEqual(second.reportOutboxResult(result(retry,"unknown")), stopped);
  assert.deepEqual(second.claimOutbox(claim),[]); assert.equal(second.listOutboxStatus({status:"unknown"})[0].attempt,2);
  assert.equal(state.runInTransaction(tx => tx.prepare("SELECT last_error_code FROM notify_clawbot_outbox WHERE delivery_id=?")
    .get(retry.delivery_id).last_error_code),"unknown_retry_exhausted");
  enqueue({event_id:"lost"});
  const [lost] = outbox.claimOutbox(claim);
  clock.set(lost.lease_until);
  const [replacement] = second.claimOutbox(claim);
  assert.equal(replacement.unknown_retry_count,1);
  clock.set(replacement.lease_until);
  assert.deepEqual(outbox.claimOutbox(claim),[]);
  // If the adapter recovers its receipt before another lease starts, accept it.
  assert.equal(outbox.reportOutboxResult(result(replacement,"platform_accepted")).status,"platform_accepted");
  enqueue({event_id:"rejected"});
  const [bad] = outbox.claimOutbox(claim);
  assert.equal(outbox.reportOutboxResult(result(bad,"failed")).status,"failed");
  assert.deepEqual(outbox.claimOutbox(claim),[]);
  outbox.markOwnerRead("lost",1,"clawbot"); outbox.markOwnerRead("lost",1,"clawbot");
  assert.equal(state.runInTransaction(tx => tx.prepare("SELECT count(*) AS n FROM notify_owner_read_receipts").get().n),1);
  clock.advance(2 * 24 * 3600_000);
  assert.equal(second.listOutboxStatus({event_id:"event"})[0].status,"unknown");
  secondDb.close();
});

test("M5-AC2: inbound wakes current unexpired version, rebinding invalidates old attempts and A-B-A", async t => {
  const { clock, outbox, http, enqueue } = await fixture(t);
  await http("clawbot/binding",channelToken,channel);
  const waiting = extra => {
    enqueue(extra); const [job] = outbox.claimOutbox(claim);
    assert.equal(outbox.reportOutboxResult(result(job,"waiting_context")).status,"waiting_context");
  };
  waiting({event_id:"old", expires_at:"2026-12-12T00:00:01.000Z"});
  waiting({}); waiting({version:2});
  assert.deepEqual(outbox.claimOutbox(claim),[]);
  clock.advance(2000);
  const inbound = {account_id:channel.account_id,sender_id:channel.owner_id,chat_type:"private",message_id:"x",text:"hi"};
  assert.equal((await http("clawbot/message",channelToken,inbound))[0],200);
  const [valid] = outbox.claimOutbox(claim);
  assert.equal(valid.version,2); assert.equal(outbox.listOutboxStatus({status:"expired"}).length,2);
  const other = { ...channel, owner_id:"fixture-other" };
  assert.equal((await http("clawbot/binding",channelToken,other))[1].binding_version,2);
  assert.equal((await http("clawbot/outbox/result",channelToken,result(valid,"failed")))[0],409);
  assert.equal((await http("clawbot/outbox/claim",channelToken,claim))[0],403);
  assert.equal((await http("clawbot/binding",channelToken,channel))[1].binding_version,3);
  assert.equal(enqueue({version:7}).status,"expired");
  assert.deepEqual(outbox.claimOutbox(claim),[]);
  enqueue({binding_version:3});
  assert.equal(outbox.claimOutbox(claim)[0].binding_version,3);
});

test("M5-AC2: migrate with an existing notification, respect available_at and max_unknown_retries=0", t => {
  const db = openStateDb(":memory:");
  t.after(() => db.close());
  db.runInTransaction(tx => tx.exec(`
    CREATE TABLE notify_owner_notifications (
      notification_id TEXT PRIMARY KEY, event_id TEXT NOT NULL, version INTEGER NOT NULL, urgency TEXT NOT NULL,
      matter_id TEXT, reason TEXT NOT NULL, summary_json TEXT NOT NULL, fallback_body TEXT NOT NULL, rendered_body TEXT,
      dispatch_status TEXT NOT NULL DEFAULT 'pending', expires_at TEXT NOT NULL, created_at TEXT NOT NULL, dispatched_at TEXT,
      UNIQUE(event_id,version));
    INSERT INTO notify_owner_notifications(notification_id,event_id,version,urgency,reason,summary_json,
      fallback_body,expires_at,created_at) VALUES('nt_fixture','event',1,'urgent','todo_due','{}','due',
      '2026-12-13T00:00:00.000Z','2026-12-12T00:00:00.000Z');
  `));
  const clock = new FakeClock();
  const outbox = createOutboxService({state_db:db,clock,max_unknown_retries:0});
  assert.equal(db.runInTransaction(tx => tx.prepare("SELECT dispatch_status FROM notify_owner_notifications").get().dispatch_status), "pending");
  const at = "2026-12-12T09:15:00.000Z";
  db.runInTransaction(tx => outbox.enqueueInTx(tx,{...input,available_at:at}));
  assert.deepEqual(outbox.claimOutbox(claim),[]);
  clock.set(at);
  const [job] = outbox.claimOutbox(claim);
  assert.equal(outbox.reportOutboxResult(result(job,"unknown")).status,"unknown");
  assert.deepEqual(outbox.claimOutbox(claim),[]);
});

test("directory ingest checks owner bearer and validates entire metadata batch before delivery", async t => {
  const calls = [], {http} = await fixture(t, undefined, items => calls.push(items));
  const route = "ingest/conversation-metadata";
  const item = {platform:"qq",account_id:"a",conversation_type:"private",conversation_id:"b",display_name:"小林"};
  for (const token of [null,channelToken]) assert.equal((await http(route,token,{items:[item]}))[0],401);
  for (const bad of [{...item,display_name:" "},{...item,platform:"clawbot"},{...item,conversation_type:"channel"}])
    assert.equal((await http(route,ownerToken,{items:[item,bad]}))[0],400);
  assert.deepEqual(calls,[]);
  assert.deepEqual(await http(route,ownerToken,{items:[item]}),[200,{count:1}]);
  assert.deepEqual(calls,[[item]]);
});
