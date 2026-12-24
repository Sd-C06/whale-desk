import assert from "node:assert/strict";
import test from "node:test";
import {
  CONTRACT_VERSION, ID_PREFIX, assertCanonicalMessage, assertId, assertOutboxItem, assertOutboxOptions, assertUtcIso,
  assertUrgentOwnerEvent, decodeScopeKey, encodeScopeKey, newId, normalizeAdapterMessage, nowUtcIso, toBeijingDate,
  assertPhoneNotificationObservation, normalizePhoneNotification,
} from "@dafeiyu/contracts";
import {
  FakeClock, InMemoryArchiveReferenceFake, fixture_5001_messages as batch, fixture_collision_and_needle as needle,
  fixture_six_groups_tea_party as tea,
} from "@dafeiyu/contracts/testing";

test("phone webhook parses preview without inventing platform metadata", () => {
  const body = "图".repeat(150);
  const raw = { receiver_account_ref: "receiver-b", device_ref: "mobile", notification_key: "key",
    observed_at: "2026-12-12T00:00:00.000Z", notification_when_ms: null, notification_updated_ms: 1797033600000,
    source: "webhook-notification", title: "测试群", text: "[3条]甲: " + body + "..." };
  const parsed = normalizePhoneNotification(raw);
  assert.deepEqual(parsed, { ...raw, parsed_sender: "甲", parsed_body: body, truncated: true, unread_count: 3,
    platform_message_id: null, platform_sent_at: null });
  for (const change of [{ notification_updated_ms: null }, { receiver_account_ref: "" }, { source: "sms" },
      { observed_at: "yesterday" }, { truncated: 0 }, { platform_sent_at: raw.observed_at }])
    assert.throws(() => assertPhoneNotificationObservation({ ...parsed, ...change }), { code: "INVALID_ARGUMENT" });
});

test("public entry points, four escaped scope components and Beijing midnight", () => {
  assert.equal(CONTRACT_VERSION, "1.0.0");
  const identity = { platform: "wechat", conversation_type: "group", account_id: "fixture|账号", conversation_id: '茶|会%7C "🫖"' };
  const scope = encodeScopeKey(identity);
  assert.equal(scope.split("|").length, 4);
  assert.deepEqual(decodeScopeKey(scope), identity);
  assert.throws(() => decodeScopeKey("wechat|fixture|group|%xyz"), { code: "INVALID_ARGUMENT" });
  assert.throws(() => decodeScopeKey("wechat|fixture|group|x|y"), { code: "INVALID_ARGUMENT" });
  const clock = new FakeClock("2026-12-12T15:59:59.999Z");
  assert.equal(toBeijingDate(nowUtcIso(clock)), "2026-12-12");
  clock.advance(1);
  assert.equal(toBeijingDate(nowUtcIso(clock)), "2026-12-13");
  assert.throws(() => assertUtcIso("2026-02-30T00:00:00.000Z"), { code: "INVALID_ARGUMENT" });
  const prefixes = Object.keys(ID_PREFIX).map(kind => {
    const id = newId(kind);
    assertId(kind, id);
    return id.slice(0, 3);
  });
  assert.deepEqual(prefixes, ["mt_", "td_", "ps_", "cf_", "nt_", "dl_", "us_", "mc_", "gp_"]);
});

test("legacy HTTP adapter timestamps normalize without losing observation or original text", () => {
  const q = { ...tea.messages[0], occurred_at: "2026-12-12T01:00:00Z", text: " 原话 \n" };
  assert.equal(normalizeAdapterMessage(q).occurred_at, tea.messages[0].occurred_at);
  assert.equal(normalizeAdapterMessage(q).text, q.text);
  const wx = { ...tea.messages[2], occurred_at: "2026-12-12T01:00:00.125456+00:00", time_source: "observed",
    capture_method: "rapidocr-screen", platform_sent_at: null, platform_message_id: null, needs_review: true };
  const normalized = normalizeAdapterMessage(wx);
  assert.equal(normalized.observed_at, "2026-12-12T01:00:00.125Z");
  assert.equal(normalized.platform_sent_at, null);
  assert.equal(normalized.platform_message_id, null);
  assert.equal(normalized.needs_review, true);
  assert.throws(() => assertCanonicalMessage(q), { code: "INVALID_ARGUMENT" });
  assert.throws(() => normalizeAdapterMessage({ ...wx, occurred_at: "2026-02-30T06:00:00Z" }), { code: "INVALID_ARGUMENT" });
});

test("old-notice event carries fallback text and unknown deliveries have one retry", () => {
  const event = { event_id: "event-poster", version: 1, matter_id: "mt_tea", reason: "old_notice_conflict", urgency: "attention",
    summary: "旧海报与主人确认值冲突", fallback_body: "宣传群仍在发 14:00，已确认 15:00。", expires_at: "2026-12-14T00:00:00.000Z", source_refs: [] };
  assertUrgentOwnerEvent(event);
  assert.throws(() => assertUrgentOwnerEvent({ ...event, fallback_body: "" }), { code: "INVALID_ARGUMENT" });
  const item = { event_id: event.event_id, version: 1, route: "clawbot", owner_id: "fixture-owner", account_id: "fixture-bot",
    delivery_id: "dl_test", binding_version: 1, body: event.fallback_body, available_at: "2026-12-12T00:00:00.000Z",
    expires_at: event.expires_at, status: "unknown", unknown_retry_count: 1, attempt: 2, lease_token: null, lease_until: null };
  for (const status of ["pending", "waiting_context", "platform_accepted", "failed", "unknown", "expired"]) assertOutboxItem({ ...item, status });
  assertOutboxItem({ ...item, status: "sending", lease_token: "lease-test", lease_until: event.expires_at });
  assert.throws(() => assertOutboxItem({ ...item, unknown_retry_count: 2 }), { code: "INVALID_ARGUMENT" });
  assert.throws(() => assertOutboxOptions({ max_unknown_retries: 2 }), { code: "INVALID_ARGUMENT" });
});

test("six groups and collision fixtures retain distinct owners, phases, platforms and groups", () => {
  assert.deepEqual(tea.policies.map(p => p.platform).sort(), ["qq", "qq", "qq", "wechat", "wechat", "wechat"]);
  assert.equal(tea.policies.filter(p => p.group_id === "gp_tea").length, 5);
  assert.equal(tea.policies.find(p => p.conversation_id === "G5").group_id, "gp_survey");
  assert.equal(tea.messages.some(m => encodeScopeKey(m) === tea.empty_scope_key), false);
  const body = tea.messages.map(m => m.text).join("\n");
  for (const fact of ["14:00", "14:30", "预算", "海报"]) assert.ok(body.includes(fact));
  assert.equal(tea.resolved_owner_decision.group_id, "gp_tea");
  assert.equal(tea.owner_decision.value, "15:00");
  assert.ok(tea.after_decision[0].occurred_at > tea.owner_decision.source_ref.occurred_at);
  assert.match(tea.after_decision[0].text, /14:00/);
  const namesakes = needle.roster.filter(p => p.display_name === "小林");
  assert.equal(new Set(namesakes.map(p => p.identities[0].external_sender_id)).size, 2);
  assert.equal(needle.messages.filter(m => m.conversation_id === "G6").length, 500);
  assert.equal(needle.messages.filter(m => m.text.includes("周末茶会")).length, 2);
  [...tea.messages, ...tea.after_decision, ...needle.messages, ...needle.after_decision].forEach(assertCanonicalMessage);
});

test("5001-message fixture replays through the archive public change feed in pages of 200", () => {
  assert.equal(batch.length, 5001);
  const archive = new InMemoryArchiveReferenceFake({ clock: new FakeClock() });
  try {
    let last;
    for (const input of batch) {
      last = archive.ingestMessage(input);
      assert.equal(last.status, "created");
    }
    const ids = [];
    let after_seq = 0;
    for (;;) {
      const page = archive.pullChanges({ after_seq, limit: 200 });
      ids.push(...page.items.map(c => c.record_id));
      if (!page.has_more) break;
      assert.ok(page.next_after_seq > after_seq);
      after_seq = page.next_after_seq;
    }
    assert.equal(ids.length, 5001);
    assert.equal(new Set(ids).size, 5001);
    assert.equal(ids.at(-1), last.source_ref.record_id);
    assert.match(archive.getRecord(last.source_ref.namespace, ids.at(-1)).text, /最终改期.*15:00/);
  } finally { archive.close(); }
});

test("custom scheduling and nullable daily limit contract", async () => {
  const { assertPolicy, encodeScopeKey } = await import("@dafeiyu/contracts");
  const p = { platform:"qq",account_id:"a",conversation_type:"private",conversation_id:"b",
    group_id:null,alias_of_scope_key:null,display_name:"b",tier:"custom",delay_s:60,
    allow_extract:true,allow_memory_write:false,allow_urgent_check:false,daily_token_limit:null };
  p.scope_key=encodeScopeKey(p);
  assert.doesNotThrow(() => assertPolicy({ ...p, group_id: "gp_a", group_ids: ["gp_a", "gp_b"] }));
  for (const group_ids of [["gp_b"], ["gp_a","bad"], "gp_a", []]) {
    assert.throws(() => assertPolicy({ ...p, group_id: "gp_a", group_ids }), { code: "INVALID_ARGUMENT" });
  }
  assert.doesNotThrow(() => assertPolicy(p));
  for (const bad of [{delay_s:59},{delay_s:60.5},{daily_token_limit:-1},{daily_token_limit:undefined}])
    assert.throws(() => assertPolicy({...p,...bad}), {code:"INVALID_ARGUMENT"});
});
