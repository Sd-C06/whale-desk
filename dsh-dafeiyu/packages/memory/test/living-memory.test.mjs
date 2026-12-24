import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStateDb } from "@dafeiyu/contracts";
import { LivingMemory,livingTags,freshness } from "../dist/index.js";
const day=86_400_000,now=Date.UTC(2026,11,23);
function setup(t) {
  const db=openStateDb(":memory:");
  t.after(()=>db.close());
  return {db,mem:new LivingMemory(db,()=>now)};
}

test("DF-030 · idempotent schema, Chinese trigram, short words, tags and pointer-only evidence survive reopen",t=>{
  const root=mkdtempSync(join(tmpdir(),"dfy-mem-")),path=join(root,"state.sqlite3");
  let db=openStateDb(path);
  t.after(()=>{db.close();rmSync(root,{recursive:true,force:true});});
  const m=new LivingMemory(db,()=>now);
  assert.ok(["trigram","unicode61"].includes(m.tokenizer));
  assert.equal(livingTags.length,7);
  const ref={namespace:"qq",record_id:"fixture-1",revision:3};
  const item=m.remember({kind:"preference",tags:["#主人偏好/饮食","~2026-12"],text:"主人喜欢桂花乌龙茶，不加糖",
    source_refs:[{...ref,text:"原始聊天绝不能落库"}]});
  assert.deepEqual(item.source_refs,[ref]);
  assert.equal(m.recall({q:"桂花乌龙"})[0].id,item.id);
  assert.equal(m.recall({q:"乌龙"})[0].id,item.id);
  assert.equal(m.recall({q:"帮我找一下乌龙茶的偏好"})[0].id,item.id);
  assert.equal(m.recall({tag:"#主人偏好/饮食"})[0].id,item.id);
  assert.equal(m.recall({q:"数据库作业"}).length,0);
  assert.equal(m.get(item.id).recall_count,0);
  db.close();db=openStateDb(path);
  const reopened=new LivingMemory(db,()=>now);
  assert.equal(reopened.list({tag:"#主人偏好"})[0].id,item.id);
  assert.equal(reopened.recall({q:"桂花乌龙"})[0].text,item.text);
  assert.equal(reopened.pin(item.id,true).pinned,true);
  assert.equal(reopened.delete(item.id).status,"retracted");
  assert.equal(reopened.recall({q:"桂花",deep:true}).length,0);
  assert.equal(reopened.get(item.id).status,"retracted");
});

test("DF-030 · unicode61 fallback still matches Chinese substrings",t=>{
  const db=openStateDb(":memory:");
  t.after(()=>db.close());
  const memory=new LivingMemory({...db,runInTransaction:fn=>db.runInTransaction(tx=>fn({...tx,exec(sql){
    if (sql.includes("trigram")) throw Error("no such tokenizer: trigram");
    tx.exec(sql);
  }}))});
  assert.equal(memory.tokenizer,"unicode61");
  memory.remember({kind:"fact",text:"窗外的梧桐树发芽了"});
  assert.equal(memory.recall({q:"梧桐树"})[0].kind,"fact");
  assert.equal(memory.recall({q:"梧桐"})[0].kind,"fact");
});
test("DF-030 · three freshness bands, promises, exact-only hazy, dormant deep search and reinforcement cooldown",t=>{
  const {db,mem}=setup(t);
  const row=mem.remember({kind:"episode",text:"去年到西湖看落日",salience:0,tags:["#出游"]});
  assert.equal(row.half_life_ms,21*day);
  assert.equal(row.state,"awake");
  assert.equal(freshness(row,now+21*day).state,"hazy");
  assert.equal(mem.recall({now:now+21*day,q:"去西湖了吗"}).length,0);
  assert.equal(mem.recall({now:now+21*day,q:"西湖"}).length,1);
  assert.equal(mem.recall({now:now+21*day,tag:"#出游"}).length,1);
  assert.equal(mem.recall({now:now+80*day,q:"西湖"}).length,0);
  assert.equal(mem.recall({now:now+80*day,q:"西湖",deep:true})[0].state,"dormant");
  assert.equal(mem.stats(now+80*day).dormant,1);
  const at=now+80*day;
  mem.markUsed([row.id,row.id],at); mem.markUsed([row.id],at+day);
  const once=mem.get(row.id,at+day);
  assert.equal(once.recall_count,1); assert.equal(once.last_recalled_at,at);
  assert.equal(once.state,"awake");
  mem.markUsed([row.id],at+Math.ceil(.5*once.half_life_ms));
  assert.equal(mem.get(row.id).recall_count,2);
  assert.equal(db.runInTransaction(tx=>tx.prepare("SELECT sum(used) n FROM mem_living_recall_log").get().n),3);
  const promise=mem.remember({kind:"promise",text:"周五去图书馆",valid_until:now+day});
  assert.equal(promise.vivid,1);
  assert.equal(freshness(promise,now+day+1).half_life_ms,7*day*1.5);
  mem.pin(row.id,true);
  assert.equal(mem.get(row.id,at+day*999).vivid,1);
});
test("DF-030 · conclusion length, room chatter, quoted messages and pending verification",t=>{
  const {mem}=setup(t);
  for (const text of ["啊".repeat(161),"08:12 张三：吃饭\n08:13 李四：好","[房间闲聊]晚安","原话：“"+"茶".repeat(22)+"”"])
    assert.throws(()=>mem.remember({kind:"fact",text}),/结论|闲聊/);
  const guess=mem.remember({kind:"fact",status:"pending_verify",text:"可能偏爱红茶"});
  assert.ok(guess.tags.includes("#待核对"));
  assert.equal(guess.half_life_ms,5*day*1.5);
  assert.equal(mem.recall({q:"红茶"}).length,0);
  assert.equal(mem.list({tag:"#待核对",status:"pending_verify"})[0].id,guess.id);
});

test("DF-035 · ownerContext Chinese recall handles short entities in long sentences, tail keywords, stopwords and hazy past-recall", t => {
  const { mem } = setup(t);
  const tea = mem.remember({ kind: "preference", text: "喝乌龙不加糖", tags: ["#主人偏好/饮食"] });
  const lake = mem.remember({ kind: "episode", text: "去年去西湖看落日", salience: 0, tags: ["#出游"] });
  const lake2 = mem.remember({ kind: "episode", text: "去年在西湖边吃藕粉", salience: 0, tags: ["#出游"] });
  // Long sentence with short 2-char entity at tail
  const longHits = mem.ownerContextRecall("把明天路上适合带的那种茶翻出来，是乌龙吗", { now });
  assert.equal(longHits[0]?.id, tea.id);
  // Very long sentence (>200 chars) keeping tail entity via tail-preserving sampling
  const padded = "前面先铺垫一段很长的日常背景说明，讲的是大家平时讨论活动安排和天气变化的一些琐碎想法，还有办公室里顺手整理资料的零散步骤，最后想确认一下今天带出门的是不是乌龙";
  assert.equal(mem.ownerContextRecall(padded, { now })[0]?.id, tea.id);
  // Generic stopwords & empty past recall return 0
  assert.equal(mem.ownerContextRecall("把之前那个事情查一下", { now }).length, 0);
  assert.equal(mem.ownerContextRecall("你还记得吗", { now }).length, 0);
  // Explicit tag match
  assert.equal(mem.ownerContextRecall("按 #主人偏好/饮食 挑一个", { now })[0]?.id, tea.id);
  // 21 days later, lake & lake2 are hazy
  const hazyNow = now + 21 * day;
  assert.equal(freshness(lake, hazyNow).state, "hazy");
  // Casual present query & future reminder NEVER resurface hazy
  assert.equal(mem.ownerContextRecall("记得明天去西湖交作业", { now: hazyNow }).length, 0);
  assert.equal(mem.ownerContextRecall("西湖今天下雨吗", { now: hazyNow }).length, 0);
  // Explicit past-recall resurfaces at most 1 hazy memory
  const pastHits = mem.ownerContextRecall("还记得上次在西湖的事吗", { now: hazyNow });
  assert.equal(pastHits.length, 1);
  assert.ok([lake.id, lake2.id].includes(pastHits[0].id));
  assert.equal(pastHits[0].state, "hazy");
  // Dormant NEVER resurfaces in ownerContextRecall (only explicit deep:true)
  assert.equal(mem.ownerContextRecall("还记得上次在西湖的事吗", { now: now + 80 * day }).length, 0);
  assert.equal(mem.recall({ q: "西湖", deep: true, now: now + 80 * day }).length, 2);
});

test("DF-035 · fish_inferred guard, tag/status invariant, legacy pending, confirm/ignore/merge atomic tx and turn-unique markUsed", t => {
  const { db, mem } = setup(t);
  // fish_inferred cannot bypass pending_verify or pin or supersede
  assert.throws(() => mem.remember({ kind: "preference", text: "喜欢抹茶", origin: "fish_inferred", status: "active" }), /待核对/);
  assert.throws(() => mem.remember({ kind: "preference", text: "喜欢抹茶", origin: "fish_inferred", pinned: true }), /钉住/);
  const existing = mem.remember({
    kind: "preference", text: "平时爱喝乌龙茶", tags: ["#主人偏好/饮食", "#待核对"],
    source_refs: [{ namespace: "qq", record_id: "r1", revision: 1 }],
  });
  // Caller cannot forge #待核对 on an active memory
  assert.equal(existing.status, "active");
  assert.ok(!existing.tags.includes("#待核对"));
  assert.throws(() => mem.remember({ kind: "preference", text: "改喝红茶", origin: "fish_inferred", supersedes: existing.id }), /替代/);

  // Valid inferred candidate enters pending_verify with auto #待核对 and detects similar item
  const cand = mem.remember({
    kind: "preference", text: "其实更偏爱无糖桂花乌龙茶", origin: "fish_inferred", tags: ["#主人偏好/饮食"],
    source_refs: [{ namespace: "qq", record_id: "r1", revision: 1 }, { namespace: "wechat", record_id: "w2", revision: 2 }],
  });
  assert.equal(cand.status, "pending_verify");
  assert.ok(cand.tags.includes("#待核对"));
  assert.equal(mem.ownerContextRecall("乌龙茶", { now }).some(i => i.id === cand.id), false);
  const pending = mem.listPending(now);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].id, cand.id);
  assert.equal(pending[0].similar_items[0]?.id, existing.id);

  // Merge in single SQLite tx: deduplicates sources, marks both superseded, preserves supersedes
  const merged = mem.merge(cand.id, existing.id, "爱喝无糖桂花乌龙茶", now);
  assert.equal(merged.status, "active");
  assert.equal(merged.origin, "owner_confirmed");
  assert.equal(merged.supersedes, existing.id);
  assert.equal(merged.source_refs.length, 2);
  assert.ok(!merged.tags.includes("#待核对"));
  assert.equal(mem.get(cand.id).status, "superseded");
  assert.equal(mem.get(existing.id).status, "superseded");
  // Repeat same merge is idempotent; conflicting confirm/ignore returns 409 conflict (SESSION_BUSY)
  assert.equal(mem.merge(cand.id, existing.id, "爱喝无糖桂花乌龙茶", now).id, merged.id);
  assert.throws(() => mem.confirm(cand.id, now), { code: "SESSION_BUSY" });
  assert.throws(() => mem.ignore(cand.id, now), { code: "SESSION_BUSY" });

  // Curated document cannot be merged directly
  const docHit = mem.upsertDocument({
    document_id: "curated-1", content_version: 1, category: "confirmed_fact", content: "社团周三例会",
    reason: "确认", source_refs: [{ namespace: "qq", record_id: "r9", revision: 1 }],
  });
  const docMemId = db.runInTransaction(tx => tx.prepare("SELECT mem_id FROM mem_living_documents WHERE document_id=?").get(docHit.document_id).mem_id);
  const cand2 = mem.remember({ kind: "fact", text: "社团可能改周四例会", origin: "fish_inferred" });
  assert.throws(() => mem.merge(cand2.id, docMemId, "周四例会", now), /精选文档/);
  // Confirm + idempotent repeat + conflict on ignore
  const confirmed = mem.confirm(cand2.id, now);
  assert.equal(confirmed.status, "active");
  assert.equal(confirmed.origin, "owner_confirmed");
  assert.ok(!confirmed.tags.includes("#待核对"));
  assert.equal(mem.confirm(cand2.id, now).id, cand2.id);
  assert.throws(() => mem.ignore(cand2.id, now), { code: "SESSION_BUSY" });

  // Ignore + idempotent repeat + conflict on confirm
  const cand3 = mem.remember({ kind: "fact", text: "误判信息", origin: "fish_inferred" });
  assert.equal(mem.ignore(cand3.id, now).status, "retracted");
  assert.equal(mem.ignore(cand3.id, now).status, "retracted");
  assert.throws(() => mem.confirm(cand3.id, now), { code: "SESSION_BUSY" });

  // Legacy contradictory active + #待核对 row excluded from ownerContextRecall and surfaced in listPending
  const legacy = mem.remember({ kind: "fact", text: "旧库矛盾乌龙记录" });
  db.runInTransaction(tx => tx.prepare("INSERT INTO mem_living_tags VALUES(?,'#待核对')").run(legacy.id));
  assert.equal(mem.ownerContextRecall("旧库矛盾乌龙", { now }).some(i => i.id === legacy.id), false);
  assert.ok(mem.listPending(now).some(p => p.id === legacy.id && p.is_legacy_tagged));
  assert.equal(mem.stats(now).pending_verify, 1);
  mem.confirm(legacy.id, now);
  assert.equal(mem.stats(now).pending_verify, 0);

  // Turn-unique markUsed prevents replay double-reinforcement even after half-life cooldown
  const key = { session_id: "s1", channel: "dafeiyu-panel", request_id: "req-1" };
  mem.markUsed([merged.id], now, key);
  mem.markUsed([merged.id], now + 90 * day, key);
  assert.equal(mem.get(merged.id, now + 90 * day).recall_count, 1);
  mem.markUsed([merged.id], now + 90 * day, { ...key, request_id: "req-2" });
  assert.equal(mem.get(merged.id, now + 90 * day).recall_count, 2);
});

test("DF-035 · GPT Ultra P1/P2 edge audit: short city entities, >400-char tail, future vs past hazy, diary/subject/kind/text merge guards, legacy fish_inferred migration, log turn attribution", t => {
  const { db, mem } = setup(t);
  // Short entities containing 上/都/地 must not be split away
  const sh = mem.remember({ kind: "fact", text: "上海书展周末开放" }, now);
  const cd = mem.remember({ kind: "fact", text: "成都小吃爱吃冰粉" }, now);
  const sub = mem.remember({ kind: "fact", text: "地铁最早六点发车" }, now);
  const tea = mem.remember({ kind: "preference", text: "乌龙不加糖" }, now);
  assert.equal(mem.ownerContextRecall("上海", { now })[0]?.id, sh.id);
  assert.equal(mem.ownerContextRecall("成都", { now })[0]?.id, cd.id);
  assert.equal(mem.ownerContextRecall("地铁", { now })[0]?.id, sub.id);
  // True >400-char query keeping tail entity
  const long420 = "甲乙丙丁戊己庚辛壬癸".repeat(42) + "想确认是不是乌龙";
  assert.ok([...long420].length > 420);
  assert.equal(mem.ownerContextRecall(long420, { now })[0]?.id, tea.id);

  // Hazy past vs future reminder + exact/hierarchy tag check
  const lake = mem.remember({ kind: "episode", text: "去年在西湖看落日", salience: 0, tags: ["#西湖/旅行"] }, now);
  const hazyNow = now + 21 * day;
  assert.equal(mem.ownerContextRecall("你还记得明天在西湖的集合吗", { now: hazyNow }).length, 0);
  assert.equal(mem.ownerContextRecall("明天到西湖之前提醒我带伞", { now: hazyNow }).length, 0);
  assert.equal(mem.ownerContextRecall("看看 #西", { now: hazyNow }).length, 0);
  assert.equal(mem.ownerContextRecall("还记得上次 #西 吗", { now: hazyNow }).length, 0);
  assert.equal(mem.ownerContextRecall("还记得上次去西湖吗", { now: hazyNow })[0]?.id, lake.id);
  assert.equal(mem.ownerContextRecall("你记得去西湖的事吗", { now: hazyNow })[0]?.id, lake.id);
  assert.equal(mem.ownerContextRecall("看看 #西湖", { now: hazyNow })[0]?.id, lake.id);

  // Pending-verify with owner_said still forbids pinned/supersedes & invalid valid_until rejected
  assert.throws(() => mem.remember({ kind: "fact", origin: "owner_said", status: "pending_verify", pinned: true, text: "不能钉住" }), /钉住/);
  assert.throws(() => mem.remember({ kind: "promise", text: "溢出时间", valid_until: 9007199254740991 }), /有效期/);

  // Different-text repeat merge returns 409; cross-subject, cross-kind & diary merge rejected
  const c1 = mem.remember({ kind: "preference", origin: "fish_inferred", text: "喜欢无糖乌龙" }, now);
  const m1 = mem.merge(c1.id, tea.id, "第一版乌龙结论", now);
  assert.equal(mem.merge(c1.id, tea.id, "第一版乌龙结论", now).id, m1.id);
  assert.throws(() => mem.merge(c1.id, tea.id, "第二版乌龙结论", now), { code: "SESSION_BUSY" });
  const cContact = mem.remember({ kind: "preference", subject: "contact:123", origin: "fish_inferred", text: "对方喜欢乌龙" }, now);
  assert.throws(() => mem.merge(cContact.id, m1.id, "串人合并", now), /相同对象/);
  const cPromise = mem.remember({ kind: "promise", origin: "fish_inferred", text: "明天喝乌龙" }, now);
  assert.throws(() => mem.merge(cPromise.id, m1.id, "跨类型合并", now), /相同类型/);
  const diaryRow = mem.writeDiary("2026-12-24", "今日雨落窗台。", now);
  const cDiary = mem.remember({ kind: "diary", subject: "self", origin: "fish_inferred", text: "手账推断" }, now);
  assert.throws(() => mem.merge(cDiary.id, diaryRow.id, "覆盖手账", now), /手账日记/);

  // Legacy active+#待核对 excluded from normal recall() too
  const badLegacy = mem.remember({ kind: "fact", text: "旧库待核对锚点", tags: ["#人格锚点"] }, now);
  db.runInTransaction(tx => tx.prepare("INSERT INTO mem_living_tags VALUES(?,'#待核对')").run(badLegacy.id));
  assert.equal(mem.recall({ q: "旧库待核对锚点", now }).length, 0);

  // Log turn attribution: concurrent search log must not be stolen by owner turn markUsed
  const tk = { session_id: "s1", channel: "dafeiyu-panel", request_id: "req-attr" };
  mem.logInjected([m1.id], now, "owner", JSON.stringify([tk.session_id, tk.channel, tk.request_id]));
  mem.recall({ q: "乌龙", now }); // creates a newer search log row
  mem.markUsed([m1.id], now, tk);
  const logs = db.runInTransaction(tx => tx.prepare("SELECT ctx, used FROM mem_living_recall_log WHERE mem_id=? ORDER BY id").all(m1.id));
  assert.equal(logs.some(r => r.ctx === "owner" && r.used === 1), true);
  assert.equal(logs.some(r => r.ctx === "search" && r.used === 0), true);

  // Migration v1 -> v2 moves legacy active fish_inferred into pending_verify
  const dbOld = openStateDb(":memory:");
  t.after(() => dbOld.close());
  dbOld.applyModuleMigrations("living_memory", [{ version: 1, sql: `
    CREATE TABLE mem_living_items (id TEXT PRIMARY KEY, kind TEXT NOT NULL, subject TEXT NOT NULL, text TEXT NOT NULL,
      origin TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', salience REAL NOT NULL DEFAULT 0.5,
      confidence REAL NOT NULL DEFAULT 0.6, recall_count INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
      last_recalled_at INTEGER, valid_until INTEGER, pinned INTEGER NOT NULL DEFAULT 0, supersedes TEXT);
    CREATE TABLE mem_living_documents (document_id TEXT PRIMARY KEY, mem_id TEXT NOT NULL, content_version INTEGER NOT NULL, category TEXT NOT NULL);
    CREATE TABLE mem_living_tags (mem_id TEXT, tag TEXT, PRIMARY KEY(mem_id,tag));
    CREATE TABLE mem_living_sources (mem_id TEXT, source_ref_json TEXT NOT NULL, source_version INTEGER, observed_at INTEGER);
    CREATE TABLE mem_living_recall_log (id INTEGER PRIMARY KEY AUTOINCREMENT, mem_id TEXT NOT NULL, at INTEGER NOT NULL, ctx TEXT, used INTEGER NOT NULL DEFAULT 0);
  ` }]);
  dbOld.runInTransaction(tx => tx.prepare(`INSERT INTO mem_living_items(id,kind,subject,text,origin,status,created_at,pinned)
    VALUES('lm_legacy_inf','fact','owner','旧版推断条目','fish_inferred','active',?,1)`).run(now));
  const upgraded = new LivingMemory(dbOld, () => now);
  assert.equal(upgraded.get("lm_legacy_inf").status, "pending_verify");
  assert.equal(upgraded.get("lm_legacy_inf").pinned, false);
  assert.ok(upgraded.listPending(now).some(p => p.id === "lm_legacy_inf"));

  // Mid-transaction merge failure rolls back atomically (neither candidate nor target changes)
  const rollTarget = mem.remember({ kind: "preference", text: "喜欢红茶加柠檬" }, now);
  const rollCand = mem.remember({ kind: "preference", origin: "fish_inferred", text: "平时更偏爱红茶加柠檬" }, now);
  db.runInTransaction(tx => tx.prepare("INSERT INTO mem_living_sources VALUES(?,?,1,?)").run(rollCand.id, JSON.stringify({ namespace: "qq", record_id: "rollback_boom", revision: 1 }), now));
  db.runInTransaction(tx => tx.exec(`CREATE TEMP TRIGGER fail_merge_src BEFORE INSERT ON mem_living_sources
    WHEN NEW.source_ref_json LIKE '%rollback_boom%' BEGIN SELECT RAISE(ABORT, 'simulated merge failure'); END;`));
  assert.throws(() => mem.merge(rollCand.id, rollTarget.id, "红茶加柠檬合并", now), /simulated merge failure/);
  db.runInTransaction(tx => tx.exec("DROP TRIGGER temp.fail_merge_src"));
  assert.equal(mem.get(rollCand.id).status, "pending_verify");
  assert.equal(mem.get(rollTarget.id).status, "active");

  // Large pool (>205 noisy items): exact recall match & exact duplicate beyond top-160 window are never dropped
  const exactNeedle = mem.remember({ kind: "preference", text: "有氧训练穿紫色跑鞋", pinned: true }, now - 300_000);
  for (let i = 0; i < 210; i++) {
    mem.remember({ kind: "fact", text: "日常训练计划记录编号" + i }, now - 200_000 + i * 100);
  }
  assert.equal(mem.ownerContextRecall("有氧训练穿紫色跑鞋", { now })[0]?.id, exactNeedle.id);
  const dupCand = mem.remember({ kind: "preference", origin: "fish_inferred", text: "有氧训练穿紫色跑鞋" }, now);
  const dupEntry = mem.listPending(now).find(p => p.id === dupCand.id);
  assert.equal(dupEntry?.duplicate_of, exactNeedle.id);
});

test("DF-035 · GPT Ultra re-audit fixes: punctuation merge idempotency, retracted result 409, 和田/去西湖 vs 去西安, 509-char mixed tail, future reminder block, tag DF & exact-text pool", t => {
  const { db, mem } = setup(t);
  // P1-A: "1.5升" vs "15升" must NOT collide in merge idempotency; retracted merged result must return 409
  const baseAmt = mem.remember({ kind: "fact", text: "水壶容量说明" }, now);
  const candAmt = mem.remember({ kind: "fact", origin: "fish_inferred", text: "水壶容量估算" }, now);
  const mergedAmt = mem.merge(candAmt.id, baseAmt.id, "用量1.5升", now);
  assert.equal(mem.merge(candAmt.id, baseAmt.id, "用量1.5升", now).id, mergedAmt.id);
  assert.throws(() => mem.merge(candAmt.id, baseAmt.id, "用量15升", now), { code: "SESSION_BUSY" });
  mem.retract(mergedAmt.id);
  assert.throws(() => mem.merge(candAmt.id, baseAmt.id, "用量1.5升", now), { code: "SESSION_BUSY" });

  // P1-C & P1-D: 和田 survives particle split; 去西湖 never wakes 去西安; 509-char mixed query keeps tail; future reminders block hazy even with 上次 or #西湖
  const hotan = mem.remember({ kind: "fact", text: "和田玉石展览在博物馆" }, now);
  const xian = mem.remember({ kind: "episode", text: "去年去西安看兵马俑", salience: 0 }, now);
  const westLake = mem.remember({ kind: "episode", text: "去年在西湖看落日", salience: 0, tags: ["#西湖/旅行"] }, now);
  const oolong = mem.remember({ kind: "preference", text: "乌龙不加糖" }, now);
  assert.equal(mem.ownerContextRecall("还记得上次去和田吗", { now })[0]?.id, hotan.id);
  const hazyNow = now + 21 * day;
  const lakeHits = mem.ownerContextRecall("还记得上次去西湖吗", { now: hazyNow });
  assert.equal(lakeHits.length, 1);
  assert.equal(lakeHits[0].id, westLake.id);
  assert.notEqual(lakeHits[0].id, xian.id);
  // With ONLY hazy Xi'an in memory, "我去西湖" / "一起去西湖" must NEVER wake Xi'an via "我去"/"去西"
  const dbIso = openStateDb(":memory:");
  t.after(() => dbIso.close());
  const isoMem = new LivingMemory(dbIso, () => now);
  isoMem.remember({ kind: "episode", text: "去年去西安看兵马俑", salience: 0 }, now);
  assert.equal(isoMem.ownerContextRecall("还记得上次我去西湖吗", { now: hazyNow }).length, 0);
  assert.equal(isoMem.ownerContextRecall("还记得上次一起去西湖吗", { now: hazyNow }).length, 0);
  assert.equal(mem.ownerContextRecall("明天提醒我带上次买的西湖龙井", { now: hazyNow }).length, 0);
  assert.equal(mem.ownerContextRecall("明天提醒一下，带上次买的西湖龙井", { now: hazyNow }).length, 0);
  assert.equal(mem.ownerContextRecall("明天帮我设个提醒，去上次的 #西湖", { now: hazyNow }).length, 0);
  assert.equal(mem.ownerContextRecall("明天提醒我去 #西湖", { now: hazyNow }).length, 0);
  assert.equal(mem.recall({ q: "#西", now }).length, 0);
  assert.equal(mem.recall({ q: "#西湖", now }).some(r => r.id === westLake.id), true);
  // >500-char query with >40 distinct candidate terms keeping tail entity past 36-term SQL cap
  const mixedDistinct = Array.from({ length: 20 }, (_, i) => `tok${i}x`).join(" ") + " " +
    "青松翠柏碧水蓝天红梅白雪紫藤金秋银杏丹枫玉兰海棠丁香茉莉杜鹃牡丹芍药蔷薇芙蓉梧桐杨柳".repeat(1) +
    "甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥".repeat(12) + "最后常喝乌龙";
  assert.ok([...mixedDistinct].length >= 420);
  assert.equal(mem.ownerContextRecall(mixedDistinct, { now })[0]?.id, oolong.id);

  // P2-01: v1 legacy pending_verify + pinned=1 is unpinned on migration
  const dbOld = openStateDb(":memory:");
  t.after(() => dbOld.close());
  dbOld.applyModuleMigrations("living_memory", [{ version: 1, sql: `
    CREATE TABLE mem_living_items (id TEXT PRIMARY KEY, kind TEXT NOT NULL, subject TEXT NOT NULL, text TEXT NOT NULL,
      origin TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', salience REAL NOT NULL DEFAULT 0.5,
      confidence REAL NOT NULL DEFAULT 0.6, recall_count INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
      last_recalled_at INTEGER, valid_until INTEGER, pinned INTEGER NOT NULL DEFAULT 0, supersedes TEXT);
    CREATE TABLE mem_living_documents (document_id TEXT PRIMARY KEY, mem_id TEXT NOT NULL, content_version INTEGER NOT NULL, category TEXT NOT NULL);
    CREATE TABLE mem_living_tags (mem_id TEXT, tag TEXT, PRIMARY KEY(mem_id,tag));
    CREATE TABLE mem_living_sources (mem_id TEXT, source_ref_json TEXT NOT NULL, source_version INTEGER, observed_at INTEGER);
    CREATE TABLE mem_living_recall_log (id INTEGER PRIMARY KEY AUTOINCREMENT, mem_id TEXT NOT NULL, at INTEGER NOT NULL, ctx TEXT, used INTEGER NOT NULL DEFAULT 0);
  ` }]);
  dbOld.runInTransaction(tx => tx.prepare(`INSERT INTO mem_living_items(id,kind,subject,text,origin,status,created_at,pinned)
    VALUES('lm_pin_pend','fact','owner','旧版已钉待核对','owner_said','pending_verify',?,1)`).run(now));
  const up = new LivingMemory(dbOld, () => now);
  assert.equal(up.get("lm_pin_pend").pinned, false);
  assert.equal(up.confirm("lm_pin_pend", now).pinned, false);

  // P2-02: exact full-text match survives >300 noisy sub-phrase records
  const exactTea = mem.remember({ kind: "preference", text: "我喜欢乌龙茶" }, now - 500_000);
  for (let i = 0; i < 305; i++) {
    mem.remember({ kind: "fact", text: "乌龙茶品鉴记录编号" + i }, now - 400_000 + i * 100);
  }
  assert.equal(mem.ownerContextRecall("我喜欢乌龙茶", { now })[0]?.id, exactTea.id);

  // P2-03: tag-only document frequency prevents 600 tag-matching items from masquerading as distinctive
  const dbTag = openStateDb(":memory:");
  t.after(() => dbTag.close());
  const tagMem = new LivingMemory(dbTag, () => now);
  for (let i = 0; i < 40; i++) {
    tagMem.remember({ kind: "fact", text: "日程记录条目编号" + i, tags: ["#日常/训练"] }, now + i);
  }
  assert.equal(tagMem.ownerContextRecall("请问训练怎么入门", { now: now + 1000 }).length, 0);

  // Beijing year boundary: 2000-01-01 00:00 +08:00 allowed, 2100-01-01 00:00 +08:00 rejected
  assert.ok(mem.remember({ kind: "promise", text: "千禧边界", valid_until: Date.UTC(1999, 11, 31, 16, 0, 0) }, now));
  assert.throws(() => mem.remember({ kind: "promise", text: "百年边界", valid_until: Date.UTC(2099, 11, 31, 16, 0, 0) }, now), /有效期/);
});

test("DF-039 · proposeIfNovel dedup & queue cap, maintenanceReport (expired promises + active duplicates), and mergeActive tx guards", t => {
  const db = openStateDb(":memory:");
  t.after(() => db.close());
  const now = Date.parse("2026-12-24T12:00:00Z");
  const mem = new LivingMemory(db, () => now);

  // 1. proposeIfNovel creates pending_verify + #待核对, deduplicates exact & similar against active + pending, and caps queue
  const activeTea = mem.remember({ kind: "preference", text: "主人平时最喜欢喝乌龙茶不加糖", tags: ["#主人偏好/饮品"] }, now);
  const dupActive = mem.proposeIfNovel({ kind: "preference", text: "主人平时最喜欢喝乌龙茶不加糖！" }, now);
  assert.equal(dupActive.created, false);
  assert.equal(dupActive.reason, "duplicate");
  assert.equal(dupActive.existing_id, activeTea.id);

  const simActive = mem.proposeIfNovel({ kind: "preference", text: "主人平时最喜欢喝乌龙茶不加糖热的" }, now);
  assert.equal(simActive.created, false);
  assert.equal(simActive.reason, "duplicate");

  const novel1 = mem.proposeIfNovel({ kind: "preference", text: "主人习惯晚上十一点前关灯睡觉", tags: ["#主人偏好/作息"] }, now);
  assert.equal(novel1.created, true);
  assert.equal(novel1.item.status, "pending_verify");
  assert.equal(novel1.item.origin, "fish_inferred");
  assert.equal(novel1.item.pinned, false);
  assert.equal(novel1.item.tags.includes("#待核对"), true);

  // Deduplicates against existing pending item too
  const dupPend = mem.proposeIfNovel({ kind: "preference", text: "主人习惯晚上十一点前关灯睡觉" }, now);
  assert.equal(dupPend.created, false);
  assert.equal(dupPend.existing_id, novel1.item.id);

  // Queue cap respected
  const capped = mem.proposeIfNovel({ kind: "fact", text: "完全不同的新结论条目" }, now, { maxPending: 1 });
  assert.equal(capped.created, false);
  assert.equal(capped.reason, "queue_full");

  // 2. maintenanceReport detects expired promises, expiring-soon promises, and duplicate active pairs (excluding diary & curated)
  const expPromise = mem.remember({ kind: "promise", text: "周三前交材料", valid_until: now - 3600_000 }, now - day);
  const soonPromise = mem.remember({ kind: "promise", text: "明天下午两点开组会", valid_until: now + 18 * 3600_000 }, now);
  const farPromise = mem.remember({ kind: "promise", text: "下个月体检", valid_until: now + 10 * day }, now);
  const dupA = mem.remember({ kind: "preference", text: "开会前十分钟提前提醒我", tags: ["#主人偏好/提醒"], pinned: true }, now - 2000);
  const dupB = mem.remember({ kind: "preference", text: "开会前十分钟提前提醒我一下", tags: ["#主人偏好/效率"] }, now - 1000);
  mem.writeDiary("2026-12-23", "今天下小雨，喝了热茶。", now - day);
  mem.writeDiary("2026-12-24", "今天下小雨，喝了热茶。", now);
  mem.upsertDocument({ document_id: "doc_1", category: "owner_preference", content_version: 1, content: "开会前十分钟提前提醒我", reason: "确认", source_refs: [] });

  const report = mem.maintenanceReport(now);
  assert.deepEqual(report.expired_promises.map(p => p.id), [expPromise.id]);
  assert.deepEqual(report.expiring_soon_promises.map(p => p.id), [soonPromise.id]);
  assert.equal(report.expired_promises.some(p => p.id === farPromise.id), false);
  assert.equal(report.duplicate_pairs.length, 1, "diaries and curated docs must be excluded from duplicate pairs");
  assert.equal(report.duplicate_pairs[0].primary.id, dupA.id, "pinned item ranks as primary");
  assert.equal(report.duplicate_pairs[0].duplicate.id, dupB.id);
  assert.equal(report.summary.expired_promises, 1);
  assert.equal(report.summary.duplicate_pairs, 1);
  assert.equal(report.summary.pending_verify, 1);

  // 3. mergeActive merges two active same-kind items atomically, preserves pin/tags/recall_count, enforces idempotency & 409
  mem.markUsed([dupB.id], now);
  const merged = mem.mergeActive(dupB.id, dupA.id, "开会前十分钟准时提醒主人", now + 1000);
  assert.equal(merged.status, "active");
  assert.equal(merged.pinned, true);
  assert.equal(merged.recall_count, 1);
  assert.equal(merged.tags.includes("#主人偏好/提醒"), true);
  assert.equal(merged.tags.includes("#主人偏好/效率"), true);
  assert.equal(mem.get(dupA.id).status, "superseded");
  assert.equal(mem.get(dupB.id).status, "superseded");
  assert.equal(mem.maintenanceReport(now + 1000).duplicate_pairs.length, 0);

  // Same-text idempotent retry returns existing merged item; different text throws 409 SESSION_BUSY
  assert.equal(mem.mergeActive(dupB.id, dupA.id, "开会前十分钟准时提醒主人", now + 1000).id, merged.id);
  assert.throws(() => mem.mergeActive(dupB.id, dupA.id, "另一份冲突文本", now + 1000), { code: "SESSION_BUSY" });
  // Cannot merge curated doc or diary
  const docMemId = db.runInTransaction(tx => String(tx.prepare("SELECT mem_id FROM mem_living_documents WHERE document_id='doc_1'").get().mem_id));
  assert.throws(() => mem.mergeActive(docMemId, merged.id, "非法合并精选", now + 1000), /精选文档/);
  assert.throws(() => mem.mergeActive("diary_2026-12-23", "diary_2026-12-24", "非法合并日记", now + 1000), /手账日记/);
});
