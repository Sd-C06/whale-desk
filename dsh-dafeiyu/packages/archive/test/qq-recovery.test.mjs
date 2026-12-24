import assert from "node:assert/strict";
import test from "node:test";
import { previewQqRecovery } from "../../../scripts/preview-qq-recovery.mjs";
import { setup } from "./support.mjs";

test("6201 preview keeps boundary-second neighbours and stable source identity across interrupted imports", t => {
  const f = setup(t);
  const gap = f.archive.recordCaptureGap({ platform: "qq", account_id: "1234", reason: "onebot_6201_disconnected",
    gap_start_at: "2026-12-21T03:10:00.800Z", gap_end_at: "2026-12-21T03:12:00.300Z" });
  const first = { platform: "qq", account_id: "1234", sender_id: "5678", conversation_type: "private",
    conversation_id: "5678", message_id: "100", text: "逐字原文", occurred_at: "2026-12-21T03:10:00.000Z" };
  const next = { ...first, message_id: "99", text: "[图片]" };
  const group = { ...first, conversation_type: "group", conversation_id: "7788",
    occurred_at: "2026-12-21T03:12:00.000Z", text: "[回复:42]群文字" };
  const events = [first, next, group, next, { ...first, account_id: "2222" }, { ...first, sender_id: "1234" },
    { ...first, occurred_at: "2026-12-21T03:09:59.000Z" }, { ...first, occurred_at: "2026-12-21T03:12:01.000Z" }];
  const ref = f.archive.ingestMessage(first).source_ref;
  const preview = () => previewQqRecovery(f.archive, f.archive.listCaptureGaps({})[0], events);
  const before = preview();
  assert.deepEqual([before.missing.length, before.archived.length, before.repeated, before.excluded], [2, 1, 1, 4]);
  assert.equal(before.archived[0].record_id, ref.record_id);
  assert.equal(f.archive.pullChanges({ after_seq: 0, limit: 10 }).items.length, 1);
  f.archive.ingestMessage(next);
  f.reopen();
  assert.deepEqual(preview().missing, [before.missing[1]]);
  const added = f.archive.ingestMessage(group);
  f.reopen();
  const after = preview();
  assert.deepEqual(after.missing, []);
  assert.deepEqual(after.unresolved, []);
  assert.equal(after.archived.length, 3);
  assert.equal(after.archived[2].record_id, added.source_ref.record_id);
  assert.deepEqual(f.archive.ingestMessage(group).source_ref, added.source_ref);
  assert.equal(f.archive.pullChanges({ after_seq: 0, limit: 10 }).items.length, 3);
  assert.equal(previewQqRecovery(f.archive, gap, [{ ...first, sender_id: "changed" }]).unresolved.length, 1);
  const quoted = { ...first, message_id: "another-id", sequence_authoritative: 0 };
  const review = previewQqRecovery(f.archive, gap, [first, quoted, quoted]);
  assert.equal(review.missing.length, 0);
  assert.equal(review.unresolved[0].status, "unconfirmed_sequence");
  assert.equal(review.repeated, 1);
});
