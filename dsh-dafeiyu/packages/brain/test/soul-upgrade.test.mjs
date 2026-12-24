import test from "node:test";
import assert from "node:assert/strict";
import { openStateDb } from "@dafeiyu/contracts";
import { FakeClock, fixture_six_groups_tea_party as tea } from "@dafeiyu/contracts/testing";
import { createBrainService } from "@dafeiyu/brain";
import { join } from "node:path";
import { temp, cleanup } from "./support.mjs";

function setup(t) {
  const root = temp();
  const clock = new FakeClock("2026-12-23T00:00:00.000Z");
  let db;
  const open = () => {
    db?.close();
    db = openStateDb(join(root, "state.sqlite3"));
    return { db, ...createBrainService({ state_db: db, markdown_root: root, llm: {}, clock }) };
  };
  t.after(() => { db.close(); cleanup(root); });
  return { ...open(), open };
}
test("DF-026 · manual todos persist with owner, team, evidence, wall time and dirty ledger", t => {
  const { ledger, processor, db, open } = setup(t);
  const first = ledger.createTodo({ title: "  本人自建  ", due_at: "2028-02-29 08:00" });
  assert.equal(first.title, "本人自建");
  assert.equal(first.due_at, "2028-02-29T00:00:00.000Z");
  assert.equal(first.assignee_person_id, null);
  assert.equal(first.ownership, "mine");
  assert.equal(first.priority, "normal");
  assert.equal(first.status, "open");
  assert.equal(first.evidence_status, "active");
  assert.equal(first.source_ref.namespace, "manual:soul");
  assert.match(first.source_ref.record_id, /^soul_todo_/);
  assert.equal(first.source_ref.occurred_at, "2026-12-23T00:00:00.000Z");
  assert.ok(db.runInTransaction(tx => tx.prepare("SELECT 1 FROM brain_markdown_dirty").get()));
  ledger.importRoster("json", JSON.stringify(tea.roster));
  const matter = { matter_id: "mt_old", group_id: "gp_tea", title: "茶会", aliases: [], category: "活动", fields: [],
    status: "active", summary: "筹备", board_visible: true, updated_at: "2026-12-19T01:00:00.000Z" };
  db.runInTransaction(tx => processor.commitChangesInTx(tx, { matters: [matter], todos: [], conflicts: [],
    notifications: [], pending_memories: [], local_views: [] }));
  const mine = ledger.createTodo({ title: "整理", matter_id: "mt_old", due_at: "2026-12-23 14:30:25", priority: "high" });
  assert.equal(mine.assignee_person_id, tea.roster[0].person_id);
  assert.equal(mine.due_at, "2026-12-23T06:30:25.000Z");
  const team = ledger.createTodo({ title: "团队", ownership: "organization", source_ref: tea.owner_decision.source_ref,
    due_at: "2026-12-31T21:30:00.123-04:00" });
  assert.equal(team.due_at, "2027-01-01T01:30:00.123Z");
  assert.equal(team.assignee_person_id, null);
  assert.equal(db.runInTransaction(tx => tx.prepare("SELECT ownership FROM brain_shared_todos WHERE todo_id=?").get(team.todo_id)).ownership, "team");
  const reopened = open().ledger;
  for (const todo of [mine, first, team]) assert.deepEqual(reopened.listTodos({}).find(t => t.todo_id === todo.todo_id), todo);
  assert.equal(reopened.getMatterDetail("mt_old").todos[0].todo_id, mine.todo_id);
});

test("DF-026 · invalid todo inputs leave the ledger untouched", t => {
  const { ledger } = setup(t);
  for (const patch of [{ title: "  " }, { title: "字".repeat(201) }, { ownership: "team" }, { priority: "low" }, { matter_id: "mt_missing" },
    ...["2026-02-29 11:00", "2026-04-31T23:00:00Z", "2027-03-01T23:00:00", "2026-03-01 24:00",
      "2027-01-01", "1999-12-31 23:59", "2000-01-01 00:00", "2099-12-31T22:00-04:00", "2100-01-01T00:00Z", "2027-01-01T00:00+24:00", ""].map(due_at => ({ due_at }))])
    assert.throws(() => ledger.createTodo({ title: "处理", ...patch }), { code: "INVALID_ARGUMENT" });
  assert.deepEqual(ledger.listTodos({}), []);
});
