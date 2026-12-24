import assert from "node:assert/strict";
import test from "node:test";
import { setup, sqlite } from "./support.mjs";

const at = "2026-12-12T00:00:00.000Z";
const stamp = Date.parse(at);
const phone = { receiver_account_ref: "test-a", device_ref: "usb", notification_key: "slot-1",
  observed_at: at, notification_when_ms: stamp - 500, notification_updated_ms: stamp,
  title: "样例", text: "到达", parsed_sender: null, parsed_body: "到达", unread_count: null,
  truncated: false, source: "adb-notification" };
const pc = { platform: "wechat", account_id: "test-a", conversation_type: "private", conversation_id: "peer",
  conversation_title: phone.title, message_id: "observed-1", text: phone.text, occurred_at: at,
  observed_at: at, time_source: "observed", capture_method: "wxocr-screen", sender_id: "peer",
  platform_message_id: null, platform_sent_at: null };

test("upgrade an existing archive, keep key updates and preserve all three PC tables on reopen", t => {
  const f = setup(t);
  const original = f.archive.ingestMessage(pc);
  const snapshot = () => sqlite(f.opts.archive_db_path, db =>
    ["records","record_changes","ocr_dedup_fingerprints"].map(table => db.prepare("SELECT * FROM " + table).all()));
  const before = snapshot();
  f.archive.close();
  sqlite(f.opts.archive_db_path, db => db.exec(`DROP TABLE observation_source_links;
    DROP TABLE phone_notification_observations; DROP INDEX records_wechat_observed;`));
  const a = f.reopen();
  const receipt = a.ingestPhoneNotification(phone);
  assert.equal(receipt.match_status, "linked_full");
  assert.deepEqual(a.ingestPhoneNotification({ ...phone, device_ref: "second", source: "webhook-notification",
    observed_at: "2026-12-12T00:15:00.000Z" }), { ...receipt, status: "duplicate" });
  assert.equal(a.ingestPhoneNotification({ ...phone, notification_updated_ms: stamp + 1 }).status, "created");
  assert.equal(a.ingestPhoneNotification({ ...phone, text: "新正文", parsed_body: "新正文" }).status, "created");
  assert.equal(a.ingestPhoneNotification({ ...phone, receiver_account_ref: "test-b" }).match_status, "unmatched");
  const b = f.reopen();
  assert.deepEqual(b.phoneNotificationStats(), { total: 4, linked: 2, unmatched: 2, truncated: 0, latest_updated_ms: stamp + 1 });
  assert.deepEqual(b.listPhoneNotifications({ receiver_account_ref: "test-a", limit: 1 })[0].source_ref, original.source_ref);
  assert.equal(b.listPhoneNotifications({ receiver_account_ref: "test-b" })[0].source_ref, null);
  assert.deepEqual(snapshot(), before);
});

for (const first of ["phone", "pc"]) test(first + " first: same-account 150/250 truncated link survives reopen", t => {
  const f = setup(t);
  const text = "甲".repeat(150);
  const preview = { ...phone, text: text + "...", parsed_body: text, truncated: true };
  const full = { ...pc, text: text + "乙".repeat(100), capture_method: "rapidocr-screen" };
  f.archive.ingestMessage({ ...full, account_id: "test-b" });
  if (first === "phone") {
    assert.equal(f.archive.ingestPhoneNotification(preview).match_status, "unmatched");
    assert.equal(f.archive.pullChanges({ after_seq: 1, limit: 1 }).items.length, 0);
    f.reopen();
  }
  const ref = f.archive.ingestMessage(full).source_ref;
  if (first === "pc") assert.equal(f.archive.ingestPhoneNotification(preview).match_status, "linked_full");
  const a = f.reopen();
  const [item] = a.listPhoneNotifications();
  assert.equal(item.truncated, true);
  assert.equal(item.platform_message_id, null);
  assert.equal(item.platform_sent_at, null);
  assert.deepEqual(item.source_ref, ref);
  assert.equal(a.getRecord(ref.namespace, ref.record_id).text.length, 250);
  assert.equal(a.phoneNotificationStats().truncated, 1);
  assert.equal(a.pagePhoneNotifications({ status: "linked" }).items[0].truncated, true);
  assert.equal(a.phoneNotificationAccounts()[0].truncated_pending, 0);
  assert.equal(a.pullChanges({ after_seq: 0, limit: 10 }).items.length, 2);
  assert.equal(a.ingestPhoneNotification(preview).match_status, "linked_full");
});

test("require a unique scope and a unique matching bubble even when the collision arrives later", t => {
  const { archive: a } = setup(t);
  a.ingestPhoneNotification(phone);
  a.ingestMessage({ ...pc, text: " 到达 " });
  assert.equal(a.phoneNotificationStats().linked, 1);
  a.ingestMessage({ ...pc, message_id: "observed-2", conversation_id: "peer-2", text: "其他" });
  assert.equal(a.listPhoneNotifications()[0].match_status, "unmatched");
  const { archive: b } = setup(t);
  b.ingestMessage(pc);
  b.ingestMessage({ ...pc, message_id: "observed-2", ocr_occurrence: 2 });
  assert.equal(b.ingestPhoneNotification(phone).match_status, "unmatched");
});

test("do not infer a match from weak prefixes, stale updates, other titles, directions or senders", t => {
  const { archive: a } = setup(t);
  a.ingestMessage(pc);
  const group = { ...pc, conversation_type: "group", conversation_id: "room", sender_name: "乙" };
  a.ingestMessage(group);
  for (const change of [{ title: "同文他处" }, { truncated: true, text: "到...", parsed_body: "到" },
    { notification_updated_ms: stamp - 300001 }, { text: "甲: 到达", parsed_sender: "甲" }]) {
    assert.equal(a.ingestPhoneNotification({ ...phone, ...change }).match_status, "unmatched");
  }
  assert.equal(a.ingestPhoneNotification({ ...phone, text: "乙: 到达", parsed_sender: "乙" }).match_status, "linked_full");
  const { archive: b } = setup(t);
  b.ingestMessage({ ...pc, sender_id: pc.account_id });
  assert.equal(b.ingestPhoneNotification(phone).match_status, "unmatched");
});

test("retention expires notification content and links without extra scheduler changes", t => {
  const { archive: a, clock } = setup(t);
  a.ingestMessage(pc);
  a.ingestPhoneNotification(phone);
  clock.set("2027-06-12T00:00:00.000Z");
  a.runRetentionPurge({ older_than_months: 6, dry_run: true });
  assert.equal(a.phoneNotificationStats().linked, 1);
  a.runRetentionPurge({ older_than_months: 6, dry_run: false });
  assert.equal(a.phoneNotificationStats().total, 0);
  assert.deepEqual(a.pullChanges({ after_seq: 0, limit: 10 }).items.map(i => i.op), ["created", "purged"]);
});

test("workbench partitions by receiver and association, keeps stable pages and hides content", t => {
  const { archive: a } = setup(t);
  assert.deepEqual(a.phoneNotificationAccounts(), []);
  assert.equal(a.lastPhoneNotificationAt(), null);
  assert.equal(a.lastWechatObservation("test-a"), null);
  const ids = [];
  for (const row of [phone, { ...phone, receiver_account_ref: "test-b" },
    { ...phone, notification_key: "two", text: "乙...", parsed_body: "乙", truncated: true },
    { ...phone, notification_key: "three", text: "丙", parsed_body: "丙", source: "webhook-notification" }])
    ids.push(a.ingestPhoneNotification(row).observation_id);
  const ref = a.ingestMessage(pc).source_ref;
  assert.equal(a.lastWechatObservation("test-a"), at);
  assert.equal(a.lastWechatObservation("test-b"), null);
  assert.deepEqual(a.phoneNotificationAccounts().map(({last_archived_at, ...row}) => {
    assert.equal(last_archived_at, a.lastPhoneNotificationAt());
    return row;
  }), [
    { receiver_account_ref: "test-a", total: 3, linked: 1, truncated_pending: 1, unmatched: 1 },
    { receiver_account_ref: "test-b", total: 1, linked: 0, truncated_pending: 0, unmatched: 1 },
  ]);
  const page = opts => a.pagePhoneNotifications({ receiver_account_ref: "test-a", ...opts });
  assert.deepEqual(page({ limit: 2 }).items.map(x => x.observation_id), [ids[3], ids[2]]);
  const end = page({ offset: 2, limit: 2 });
  assert.equal(end.total, 3);
  assert.deepEqual(end.items.map(x => x.pc), [{ record_id: ref.record_id, revision: 1 }]);
  assert.deepEqual(page({ offset: 3 }).items, []);
  for (const [status, id] of [["linked", ids[0]], ["truncated_pending", ids[2]], ["unmatched", ids[3]]]) {
    const result = page({ status });
    assert.equal(result.total, 1);
    assert.deepEqual(result.items.map(x => x.observation_id), [id]);
    assert.equal(result.items[0].status, status);
  }
  assert.equal(a.pagePhoneNotifications({ status: "unmatched" }).total, 2);
  assert.equal(page({ receiver_account_ref: "test-b", status: "linked" }).total, 0);
  assert.doesNotMatch(JSON.stringify(a.pagePhoneNotifications()), /device_ref|title|text|parsed_body|parsed_sender|notification_key|content_hash|scope_key/);
  for (const opts of [{ status: "any" }, { limit: 0 }, { limit: 51 }, { offset: -1 }, { offset: 1.5 }])
    assert.throws(() => page(opts), { code: "INVALID_ARGUMENT" });
});
