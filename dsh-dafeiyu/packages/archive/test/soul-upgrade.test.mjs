import assert from "node:assert/strict";
import test from "node:test";
import { encodeScopeKey } from "@dafeiyu/contracts";
import { setup, qq } from "./support.mjs";

for (const enabled of [true, false]) test("DF-026 · stable reverse pagination, ties and sender before limit, FTS=" + enabled, t => {
  const fixture = setup(t, enabled);
  for (let i = 0; i < 7; i++) fixture.archive.ingestMessage({ ...qq, message_id: "reverse-" + i,
    text: "筹备活动 " + i, sender_id: "id-" + i, sender_name: i % 2 ? "Alice" : "张三",
    occurred_at: new Date(Date.parse(qq.occurred_at) + Math.floor(i / 3) * 1000).toISOString() });
  const archive = fixture.reopen();
  const params = { scope_keys: [encodeScopeKey(qq)], limit: 10, q: "筹备活动" };
  const forward = archive.searchRecords(params).items;
  assert.equal(forward.length, 7);
  assert.deepEqual(archive.searchRecords({ ...params, order: "asc" }).items, forward);
  let cursor;
  const seen = [];
  do {
    const page = archive.searchRecords({ ...params, order: "desc", cursor, limit: 2 });
    assert.equal(page.total_matched, 7);
    seen.push(...page.items);
    cursor = page.next_cursor;
    assert.ok(seen.length <= 7);
  } while (cursor);
  assert.deepEqual(seen, forward.reverse());
  assert.equal(archive.searchRecords({ ...params, sender: "alICe", limit: 1 }).total_matched, 3);
  assert.equal(archive.searchRecords({ ...params, sender: "ID-6" }).items[0].sender_id, "id-6");
});
