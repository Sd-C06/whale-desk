import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import type { SqliteTx, StateDb } from "@dafeiyu/contracts";
import { conflicts, rankedFields, matters, todos } from "./store.js";
import { people } from "./roster.js";

const running = new Map<string, Promise<void>>();
function render(tx: SqliteTx) {
  const lines = ["# 活动大黑板", ""];
  const open = conflicts(tx).filter((c) => c.status === "open"),
    tasks = todos(tx);
  for (const [group, board] of Map.groupBy(matters(tx), (m) => m.group_id)) {
    lines.push("## " + group, "");
    for (const m of board) {
      lines.push("### " + m.title, "", m.summary, "");
      for (const f of rankedFields(tx, m.matter_id))
        lines.push(
          `- ${f.field_name} · ${typeof f.value === "string" ? f.value : JSON.stringify(f.value)} · ${f.authority} · ${f.evidence_status} · ${f.source_ref.namespace}/${f.source_ref.record_id}`,
        );
      for (const c of open.filter((c) => c.matter_id === m.matter_id))
        lines.push("- 🔴 待确认 · " + c.description);
      for (const t of tasks.filter((t) => t.matter_id === m.matter_id))
        lines.push(
          `- ${t.ownership === "mine" ? "我的待办" : "团队待办"} · ${t.title} · ${t.status} · ${t.evidence_status}`,
        );
      lines.push("");
    }
  }
  lines.push("## 人员名册", "");
  for (const p of people(tx, "")) {
    lines.push(`- ${p.display_name} · ${p.org_name} · ${p.person_id}`);
    for (const f of p.facts ?? []) lines.push(`  - ${f.fact_type} · ${f.content} · ${f.evidence_status}`);
  }
  lines.push("", "## 复盘记忆", "");
  for (const m of tx.prepare("SELECT content,status FROM brain_pending_memories ORDER BY candidate_id").all())
    lines.push(`- ${m.content} · ${m.status}`);
  return lines.join("\n") + "\n";
}
export function flushMarkdown(db: StateDb, root: string) {
  const key = resolve(root);
  // Queue publishers for this path so a stale snapshot cannot overwrite a newer one.
  const task = (running.get(key) ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      for (;;) {
        const snapshot = db.runInTransaction((tx) => {
          const row = tx.prepare("SELECT generation FROM brain_markdown_dirty WHERE view_key='ledger'").get();
          return row && { generation: row.generation, text: render(tx) };
        });
        if (!snapshot) break;
        await mkdir(key, { recursive: true });
        const tmp = join(key, ".ledger-" + randomUUID() + ".tmp");
        try {
          await writeFile(tmp, snapshot.text, { encoding: "utf8", flag: "wx" });
          await rename(tmp, join(key, "ledger.md"));
        } finally {
          await rm(tmp, { force: true });
        }
        db.runInTransaction((tx) =>
          tx
            .prepare("DELETE FROM brain_markdown_dirty WHERE view_key='ledger' AND generation=?")
            .run(snapshot.generation),
        );
      }
    })
    .finally(() => {
      if (running.get(key) === task) running.delete(key);
    });
  running.set(key, task);
  return task;
}
