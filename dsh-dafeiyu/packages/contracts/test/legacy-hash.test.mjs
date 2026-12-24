import assert from "node:assert/strict";
import vectors from "./support/legacy-vectors.json" with { type: "json" };
import test from "node:test";
import { computeLegacyQqRecordId, computeLegacyWechatRecordId, legacyIdentityBytes, pythonJsonDumps } from "@dafeiyu/contracts";

// Fixed regression vectors for the 10 identities compared at M0C-AC2.
// Python json.dumps([platform, account_id, conversation_type, conversation_id, message_id],
// ensure_ascii=False), default spaces, UTF-8, then platform + "-" + hashlib.sha256(data).hexdigest().
test("M0C-AC2: fixed QQ and WeChat UTF-8 identity and record ID vectors", () => {
  const groups = ["合成茶会", "组|乙", '双"引号', "反斜杠\\与%7C", "🫖e\u0301"];
  const messages = ["qq", "wechat"].flatMap(platform => groups.map((name, i) => ({
    platform, account_id: platform === "qq" ? "91000001" : "fixture-wx",
    conversation_type: i === 3 ? "private" : "group",
    conversation_id: platform === "qq" ? String(92000001 + i) : name,
    conversation_title: name,
    // Preserve an empty legacy identity component at the hash boundary.
    message_id: platform === "qq" ? String(1000 + i) : i === 0 ? "" : "observed-" + i.toString(16).padStart(32, "0"),
    sender_id: "fixture-" + i, sender_name: i === 0 ? "" : "同学", text: "测试原文\n" + name,
    occurred_at: "2026-12-12T00:00:00.000Z",
    ...(platform === "wechat" ? { capture_method: "rapidocr-screen", time_source: "observed" } : {}),
  })));
  const nested = { 标题: "引号\" / \\ | 茶会\n", flags: [true, false, null, [], {}, 0.00001, 2.5] };
  assert.equal(vectors.records.length, 10);
  assert.equal(messages.length, vectors.records.length);
  messages.forEach((m, i) => {
    assert.deepEqual(legacyIdentityBytes(m), Buffer.from(vectors.records[i].utf8, "utf8"), "UTF-8 bytes at " + i);
    const hash = m.platform === "qq" ? computeLegacyQqRecordId : computeLegacyWechatRecordId;
    assert.equal(hash(m), vectors.records[i].record_id, "SHA-256 at " + i);
    assert.equal(hash({ ...m, sender_id: "", text: "更正原文" }), hash(m));
  });
  assert.equal(pythonJsonDumps(nested), vectors.nested);
});
