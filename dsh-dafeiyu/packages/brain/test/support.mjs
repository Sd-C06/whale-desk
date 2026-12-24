import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStateDb } from "@dafeiyu/contracts";
import { FakeClock } from "@dafeiyu/contracts/testing";
import { createArchiveService } from "@dafeiyu/archive";
import { createSchedulerService } from "@dafeiyu/scheduler";
import { createMemoryService } from "@dafeiyu/memory";
import { createBrainService, createProcessingRunner } from "@dafeiyu/brain";
export { mockHindsight } from "../../memory/test/mock-hindsight.mjs";

export function temp() {
  return mkdtempSync(join(tmpdir(), "dafeiyu-brain-"));
}
export const cleanup = (root) => rmSync(root, { recursive: true, force: true });
export function openStack(root, llm, url, clock = new FakeClock("2026-12-13T03:00:00.000Z"), window = 0, brainOptions = {}) {
  const archive = createArchiveService({
    archive_db_path: join(root, "archive.sqlite3"),
    search_index_db_path: join(root, "search.sqlite3"),
    fts5_enabled: false,
    clock,
  });
  const state_db = openStateDb(join(root, "state.sqlite3")),
    markdown_root = join(root, "views");
  const scheduler = createSchedulerService({ state_db, clock });
  const memory = createMemoryService({ state_db, clock, hindsight_url: url, active_bank: "m4-fixture" });
  const { ledger, processor } = createBrainService({ state_db, clock, markdown_root, llm, ...brainOptions });
  const runner = createProcessingRunner({
    state_db,
    clock,
    archive,
    scheduler,
    memory,
    processor,
    micro_batch_window_ms: window,
  });
  return {
    archive,
    state_db,
    scheduler,
    memory,
    ledger,
    processor,
    runner,
    markdown_root,
    clock,
    tick: () => runner.tickOnce(clock.now().toISOString()),
    close: () => {
      archive.close();
      state_db.close();
    },
  };
}
export function configure(s, fixture) {
  fixture.groups.forEach((g) => s.scheduler.upsertGroup(g));
  fixture.policies.forEach((p) => s.scheduler.upsertPolicy({ ...p, delay_s: 0, daily_token_limit: 1_000_000 }));
  s.ledger.importRoster("json", JSON.stringify(fixture.roster));
}
export const rows = (s, sql, ...args) => s.state_db.runInTransaction((tx) => tx.prepare(sql).all(...args));
export function parseFixturePrompt(prompt) {
  const input = JSON.parse(prompt);
  if (input.records) input.records = input.records.map(([source, time, sender_name, text, person]) =>
    ({ source, time, sender_name, text, person_id: typeof person === "string" ? person : undefined }));
  return input;
}
export function fixtureModel() {
  const calls = [];
  return {
    calls,
    async invoke(slot, prompt) {
      const input = parseFixturePrompt(prompt);
      calls.push({ slot, group: input.group, count: input.records?.length ?? 0 });
      const result = (text) => ({
        text: JSON.stringify(text),
        model_id: "fixture-" + slot,
        finish_reason: "stop",
        usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
      });
      if (slot === "coordination")
        return result(input.choices ? { matter_id: null } : { explanation: "两项安排均需主人确认" });
      const projects = [];
      for (const { source, text } of input.records) {
        if (/周末愉快|周末闲聊/.test(text)) continue;
        const survey = input.group_id === "gp_survey";
        const weekendTea = text.includes("周末茶会") ||
          (text === "改到周日" && input.records.some((r) => r.text.includes("周末茶会")));
        const title = weekendTea ? "周末茶会" : survey ? "测绘组下午茶" : "三创下午茶";
        const p = {
          title,
          summary: title + "的筹备记录",
          aliases: ["下午茶"],
          sources: [source],
          fields: [],
          todos: [],
          profiles: [],
        };
        const field = (field_name, value) =>
          p.fields.push({ source, field_name, value, confidence: "group_confirmed" });
        if (/\d\d:\d\d 开场/.test(text)) field("start_time", text.match(/(\d\d:\d\d) 开场/)[1]);
        if (text.includes("活动室")) field("location", "活动室");
        if (text.includes("测绘实验室")) field("location", "测绘实验室");
        if (text === "改到周日") field("date", "周日");
        const progress = text.match(/筹备记录 (\d+)/);
        if (progress) field("progress", Number(progress[1]));
        if (/负责|最终改期/.test(text)) {
          let title = "制作海报";
          if (text.includes("预算")) title = "提交预算";
          else if (text.includes("地图")) title = "准备地图";
          else if (text.includes("最终改期")) title = "核对最终改期";
          p.todos.push({
            source,
            title,
            assignee: "sender",
            due_at: text.includes("预算") ? "2026-12-13T04:00:00.000Z" : null,
          });
        }
        if (text.includes("小林负责"))
          p.profiles.push({ source, fact_type: "factual_role", content: "本次活动负责海报" });
        if (text.includes("活动已完结")) field("status", "completed");
        projects.push(p);
      }
      return result({ projects });
    },
  };
}
