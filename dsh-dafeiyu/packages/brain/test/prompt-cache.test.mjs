import assert from "node:assert/strict";
import test from "node:test";
import { fixture_collision_and_needle as fixture } from "@dafeiyu/contracts/testing";
import { processingSystemPrompts } from "@dafeiyu/brain";
import { estimatedInputTokens } from "../dist/prompts.js";
import { cleanup, configure, openStack, temp } from "./support.mjs";

function capture(t) {
  const root = temp();
  const prompts = [];
  const s = openStack(root, {
    async invoke(_slot, body) {
      prompts.push(body);
      return { text: '{"projects":[]}', usage: null, model_id: "offline", finish_reason: "stop" };
    },
  }, "http://127.0.0.1:1");
  t.after(() => { s.close(); cleanup(root); });
  configure(s, fixture);
  return { s, prompts, async extract(policy, messages) {
    const records = messages.map(m => {
      const ref = s.archive.ingestMessage(m).source_ref;
      return s.archive.getRecord(ref.namespace, ref.record_id);
    });
    await s.processor.extractGroupNotes({
      policy, group_id: policy.group_id, scope_key: policy.scope_key,
      workspace_group: fixture.groups.find(g => g.group_id === policy.group_id),
      after_seq: 0, through_seq: records.length,
    }, records, s.scheduler);
    return prompts.at(-1);
  } };
}

test("500 archived chat messages fit in a compact prompt without archive hashes", async t => {
  const { s, extract, prompts } = capture(t);
  const messages = fixture.messages.filter(m => m.message_id.startsWith("noise-"));
  assert.equal(messages.length, 500);
  const prompt = await extract(fixture.policies[5], messages);
  const bytes = Buffer.byteLength(prompt);
  const dynamicBytes = Buffer.byteLength(JSON.stringify(JSON.parse(prompt).records));
  // Measured with this capture against the pre-compression extractor (0659138).
  const oldBytes = 117855, oldDynamicBytes = 115783;
  assert.doesNotMatch(prompt, /[a-f0-9]{64}|record_id|occurred_at/iu);
  assert.ok(bytes < oldBytes * 0.25);
  assert.ok(dynamicBytes < oldDynamicBytes * 0.20);
  const rows = JSON.parse(prompt).records;
  assert.deepEqual(rows.map(r => r[0]), messages.map((_, i) => i));
  assert.deepEqual(rows.map(r => r[3]), messages.map(m => m.text));
  assert.deepEqual(rows[0], [0, "12-12 10:00", "志愿者", "周末闲聊 1"]);
  assert.equal(rows[1][1], "");
  assert.equal(rows[60][1], "10:01");
  prompts.length = 0;
  await s.tick();
  assert.deepEqual(prompts.map(p => JSON.parse(p).records.length), [128, 128, 128, 116]);
  assert.equal(s.scheduler.getPolicy(fixture.policies[5].scope_key).backlog_count, 0);
  t.diagnostic(JSON.stringify({oldBytes, bytes, oldDynamicBytes, dynamicBytes,
    oldUserTokensAt3Bytes: Math.ceil(oldBytes / 3), userTokensAt3Bytes: Math.ceil(bytes / 3),
    estimatedInputWithSystem: estimatedInputTokens("group_notes", prompt),
    batchedUserBytes: prompts.reduce((n, p) => n + Buffer.byteLength(p), 0)}));
});

test("two groups share every byte through the sorted roster and active titles", async t => {
  const { s, extract } = capture(t);
  const matters = ["茶具", "周末茶会", "已完结"].map((title, i) => ({
    matter_id: "mt_" + i, group_id: "gp_tea", title, aliases: [], summary: "", category: "activity",
    status: i === 2 ? "completed" : "active", board_visible: true, updated_at: s.clock.now().toISOString(), fields: [],
  }));
  s.state_db.runInTransaction(tx => s.processor.commitChangesInTx(tx,
    { matters, todos: [], conflicts: [], notifications: [], pending_memories: [], local_views: [] }));
  const [g1, g2] = fixture.policies;
  const message = fixture.messages[0];
  const one = await extract(g1, [message]);
  const two = await extract(g2, [{ ...message, conversation_id: g2.conversation_id, text: "另一群的新消息" }]);
  const parsed = JSON.parse(one);
  assert.deepEqual(Object.keys(parsed), ["instructions","group_id","roster","existing_titles","group","year","records"]);
  assert.equal(parsed.group_id, "gp_tea");
  assert.deepEqual(parsed.roster, [["ps_fixture-lin-tea", "小林"], ["ps_fixture-owner", "本人", true]]);
  assert.deepEqual(parsed.existing_titles, ["周末茶会", "茶具"]);
  assert.notEqual(parsed.group, JSON.parse(two).group);
  const other = await extract(fixture.policies[4], [fixture.messages.at(-1)]);
  const instructions = p => Buffer.from(p.slice(0, p.indexOf(',"group_id":')));
  assert.deepEqual(instructions(one), instructions(other));
  const head = p => Buffer.from(p.slice(0, p.indexOf(',"group":') + ',"group":"'.length));
  assert.deepEqual(head(one), head(two));
  assert.ok(head(one).length / 4 > 320);
  const left = Buffer.from(one), right = Buffer.from(two);
  const shared = left.findIndex((byte, i) => byte !== right[i]);
  const system = Buffer.byteLength(processingSystemPrompts.group_notes);
  t.diagnostic(JSON.stringify({systemBytes: system, bytesBeforeGroupName: head(one).length, commonUserBytes: shared}));
});

test("Beijing dates survive midnight and year changes; optional identity and review flags are unambiguous", async t => {
  const { extract } = capture(t);
  const policy = fixture.policies[3], first = fixture.messages[0];
  const messages = [
    { occurred_at: "2026-12-31T15:59:49.123Z", needs_review: true, sender_id: "unknown" },
    { occurred_at: "2026-12-31T16:00:01.456Z" },
    { occurred_at: "2026-12-31T16:00:59.999Z", needs_review: true },
    { occurred_at: "2026-12-30T00:01:00.000Z" },
  ].map((changes, i) => ({ ...first, ...changes, platform: policy.platform, account_id: policy.account_id,
    conversation_id: policy.conversation_id, message_id: "year-" + i }));
  // The base fixture registers this member under their WeChat identity.
  const { year, records } = JSON.parse(await extract(policy, messages));
  assert.equal(year, undefined);
  assert.deepEqual(records.map(r => r[1]), ["2026-12-31 23:59", "2027-01-01 00:00", "", "2026-12-30 08:01"]);
  assert.deepEqual(records.map(r => r.slice(4)), [[true], ["ps_fixture-lin-tea"], ["ps_fixture-lin-tea",true], ["ps_fixture-lin-tea"]]);
});

test("long and oversize messages keep their complete text across chunk boundaries", async t => {
  const { s, prompts } = capture(t);
  const messages = [100, 1900, 1000, 3000, 10].map((n, i) =>
    ({ ...fixture.messages[0], text: "茶".repeat(n), message_id: "long-" + i }));
  for (const m of messages) s.archive.ingestMessage(m);
  await s.tick();
  const batches = prompts.map(p => JSON.parse(p).records);
  assert.deepEqual(batches.map(batch => batch.length), [2, 1, 1, 1]);
  assert.deepEqual(batches.flatMap(batch => batch.map(row => row[3])), messages.map(m => m.text));
  assert.equal(s.scheduler.getPolicy(fixture.policies[0].scope_key).last_processed_seq, messages.length);
});
