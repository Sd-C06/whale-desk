import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createArchiveService } from "@dafeiyu/archive";
import { qq } from "../packages/archive/test/support.mjs";

test("archive-only backfill preserves existing work and queues only messages received after explicit enable", async t => {
  const { backfillConversations } = await import("../scripts/backfill-conversations.mjs");
  const { openStateDb, encodeScopeKey } = await import("@dafeiyu/contracts");
  const { createSchedulerService, patchPoliciesInTx } = await import("@dafeiyu/scheduler");
  const root = mkdtempSync(join(tmpdir(), "dafeiyu-backfill-"));
  const archive = createArchiveService({archive_db_path:join(root,"archive.sqlite3"),search_index_db_path:join(root,"search.sqlite3"),fts5_enabled:true});
  const db = openStateDb(join(root,"state.sqlite3")), scheduler = createSchedulerService({state_db:db});
  t.after(() => { archive.close(); db.close(); rmSync(root,{recursive:true,force:true}); });
  const sync = () => db.runInTransaction(tx => scheduler.syncWatermarksInTx(tx,
    archive.pullChanges({after_seq:schedulerCursor,limit:100}).items));
  let schedulerCursor = 0;
  const enable = key => db.runInTransaction(tx => patchPoliciesInTx(tx,[key],{monitoring:"enable"},new Date().toISOString()));
  scheduler.syncConversationMetadata([{...qq,display_name:"已有群"}]);
  enable(encodeScopeKey(qq));
  archive.ingestMessage(qq);
  schedulerCursor = sync().archive_cursor_seq;
  const peer = {...qq,conversation_type:"private",conversation_id:"peer",sender_id:"peer",sender_name:"同学",message_id:"history-1"};
  const key = encodeScopeKey(peer);
  archive.ingestMessage(peer);
  archive.ingestMessage({...peer,sender_id:"self",sender_name:"自己",message_id:"history-2"});
  archive.ingestMessage({...qq,message_id:"other"});
  assert.deepEqual(backfillConversations(root),{inserted:1,renamed:0});
  const p = scheduler.getPolicy(key);
  assert.deepEqual([p.display_name,p.last_processed_seq,p.last_received_seq,p.discovery_acknowledged],["同学",1,1,1]);
  assert.deepEqual([p.tier,p.allow_extract],["archive_only",false]);
  assert.deepEqual(backfillConversations(root),{inserted:0,renamed:0});
  schedulerCursor = sync().archive_cursor_seq;
  assert.equal(scheduler.getPolicy(key).backlog_count,0);
  assert.equal(scheduler.getPolicy(encodeScopeKey(qq)).backlog_count,2);
  archive.ingestMessage({...peer,message_id:"still-archiving"});
  schedulerCursor = sync().archive_cursor_seq;
  assert.deepEqual([scheduler.getPolicy(key).last_processed_seq,scheduler.getPolicy(key).backlog_count],[5,0]);
  enable(key);
  archive.ingestMessage({...peer,message_id:"live"});
  sync();
  assert.deepEqual([scheduler.getPolicy(key).last_processed_seq,scheduler.getPolicy(key).backlog_count],[5,1]);
  assert.deepEqual(scheduler.listPendingSequences(key,0,6),[6]);
});

test("merging a backfilled alias into a live window sends only pending originals to extraction", async t => {
  const { backfillConversations } = await import("../scripts/backfill-conversations.mjs");
  const { openStack, temp, cleanup, fixtureModel } = await import("../packages/brain/test/support.mjs");
  const { encodeScopeKey } = await import("@dafeiyu/contracts");
  const root = temp(), model = fixtureModel(), s = openStack(root,model,"http://127.0.0.1:1");
  t.after(() => { s.close(); cleanup(root); });
  const active = {...qq, conversation_id:"live",text:"周末闲聊"}, old = {...qq,conversation_id:"old",message_id:"old"};
  s.scheduler.upsertPolicy({...active,scope_key:encodeScopeKey(active),display_name:"live",group_id:null,alias_of_scope_key:null,
    tier:"5m",delay_s:0,allow_extract:true,allow_urgent_check:false,allow_memory_write:false,daily_token_limit:15000});
  s.archive.ingestMessage(active);
  s.archive.ingestMessage(old);
  backfillConversations(root);
  const changes = s.archive.pullChanges({after_seq:0,limit:10}).items;
  s.state_db.runInTransaction(tx => s.scheduler.syncWatermarksInTx(tx,changes));
  s.scheduler.upsertPolicy({...s.scheduler.getPolicy(encodeScopeKey(old)),alias_of_scope_key:encodeScopeKey(active)});
  assert.equal((await s.tick()).processed_count,1);
  assert.deepEqual(model.calls.filter(c => c.slot === "group_notes").map(c => c.count),[1]);
  assert.equal(s.scheduler.getPolicy(encodeScopeKey(active)).last_processed_seq,2);
});
