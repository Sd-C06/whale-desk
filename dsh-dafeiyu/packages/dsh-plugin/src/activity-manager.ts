import { randomUUID } from "node:crypto";
import { DafeiyuError, newId, nowUtcIso, toBeijingDate, type Clock, type StateDb } from "@dafeiyu/contracts";
import { message, plainText, type Agent, type Host, type HostApi } from "./host.js";
import type { OwnerSessions } from "./session-bridge.js";
import { PhoneAdapterUnavailable, type PhoneClient } from "./phone-client.js";

export type ActivityType = "phone";
export type ActivityStatus = "running" | "completed" | "failed" | "cancelled";

export interface ActivityTask {
  task_id: string;
  activity_type: ActivityType;
  resource_key: string | null;
  session_id: string | null;
  parent_session_id?: string | null;
  goal: string;
  instructions: string | null;
  status: ActivityStatus;
  max_steps: number;
  steps_used: number;
  result_summary: string | null;
  error_message: string | null;
  urgent_flag: boolean;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface ActivityLease {
  resource_key: string;
  task_id: string;
  session_id: string;
  acquired_at: string;
  expires_at: string;
}

export interface ActivityDiary {
  diary_id: string;
  biz_date_bj: string;
  activity_type: ActivityType;
  task_id: string | null;
  title: string;
  summary: string;
  highlights: string[];
  reported_to_soul: boolean;
  promoted_memory_id: string | null;
  created_at: string;
}

export interface DispatchActivityInput {
  activity_type: string;
  goal: string;
  instructions?: string;
  max_steps?: number;
  parent_session_id?: string | null;
}

export interface ReportActivityInput {
  title: string;
  summary: string;
  highlights?: string[];
  urgent?: boolean;
}

const LEASE_TTL_MS = 30 * 60_000;
const ACTIVITY_SPECS: Record<ActivityType, { resource_key: string; default_max_steps: number; label: string }> = {
  phone: { resource_key: "device:phone", default_max_steps: 25, label: "玩手机" },
};

function rowToTask(row: Record<string, unknown>): ActivityTask {
  return {
    task_id: String(row.task_id),
    activity_type: String(row.activity_type) as ActivityType,
    resource_key: row.resource_key == null ? null : String(row.resource_key),
    session_id: row.session_id == null ? null : String(row.session_id),
    goal: String(row.goal),
    instructions: row.instructions == null ? null : String(row.instructions),
    status: String(row.status) as ActivityStatus,
    max_steps: Number(row.max_steps),
    steps_used: Number(row.steps_used),
    result_summary: row.result_summary == null ? null : String(row.result_summary),
    error_message: row.error_message == null ? null : String(row.error_message),
    urgent_flag: Number(row.urgent_flag) === 1,
    created_at: String(row.created_at),
    started_at: row.started_at == null ? null : String(row.started_at),
    finished_at: row.finished_at == null ? null : String(row.finished_at),
  };
}

function rowToDiary(row: Record<string, unknown>): ActivityDiary {
  let highlights: string[] = [];
  try {
    const parsed = JSON.parse(String(row.highlights_json ?? "[]"));
    if (Array.isArray(parsed)) highlights = parsed.map(String);
  } catch { /* ignore */ }
  return {
    diary_id: String(row.diary_id),
    biz_date_bj: String(row.biz_date_bj),
    activity_type: String(row.activity_type) as ActivityType,
    task_id: row.task_id == null ? null : String(row.task_id),
    title: String(row.title),
    summary: String(row.summary),
    highlights,
    reported_to_soul: Number(row.reported_to_soul) === 1,
    promoted_memory_id: row.promoted_memory_id == null ? null : String(row.promoted_memory_id),
    created_at: String(row.created_at),
  };
}

function lastAssistantReply(agent: Agent): string {
  for (let i = agent.session.log.length - 1; i >= 0; i--) {
    const ev = agent.session.log[i];
    if (ev?.type === "assistant/message") {
      const txt = plainText(ev.data.message?.content);
      if (txt) return txt;
    }
  }
  return "";
}

export class ActivityManager {
  private readonly running = new Map<string, Promise<void>>();
  private readonly owners = new Map<string, string>();
  private readonly stop = new AbortController();

  constructor(
    readonly ctx: Host,
    readonly api: HostApi,
    readonly db: StateDb,
    readonly sessions: OwnerSessions,
    readonly phone: PhoneClient,
    readonly clock: Clock,
    readonly onUrgentNotice: () => void,
    readonly cwd: string,
    readonly preset?: string,
  ) {
    this.recoverInterruptedTasks();
  }

  private nowIso(): string { return nowUtcIso(this.clock); }
  private expiresIso(fromIso: string): string {
    return new Date(Date.parse(fromIso) + LEASE_TTL_MS).toISOString();
  }

  private recoverInterruptedTasks(): void {
    const at = this.nowIso();
    this.db.runInTransaction(tx => {
      // Historical v4 rows can still be queued. New dispatches start running immediately.
      tx.prepare(`UPDATE plugin_activity_tasks
        SET status='failed', error_message=COALESCE(error_message, '宿主重启，活动任务已终止'), finished_at=?
        WHERE status IN ('queued','running')`).run(at);
      tx.prepare("DELETE FROM plugin_activity_leases").run();
    });
  }

  private attachOwner(task: ActivityTask): ActivityTask {
    const owner = this.owners.get(task.task_id) ?? null;
    return owner === null ? task : { ...task, parent_session_id: owner };
  }

  listTasks(limit = 20): ActivityTask[] {
    const rows = this.db.runInTransaction(tx =>
      tx.prepare("SELECT * FROM plugin_activity_tasks ORDER BY created_at DESC LIMIT ?").all(Math.max(1, Math.min(100, Math.floor(limit))))
    ) as Record<string, unknown>[];
    return rows.map(row => this.attachOwner(rowToTask(row)));
  }

  getTask(taskId: string): ActivityTask | null {
    const row = this.db.runInTransaction(tx =>
      tx.prepare("SELECT * FROM plugin_activity_tasks WHERE task_id=?").get(taskId)
    ) as Record<string, unknown> | undefined;
    return row ? this.attachOwner(rowToTask(row)) : null;
  }

  activeTaskForSession(sessionId: string): ActivityTask | null {
    const row = this.db.runInTransaction(tx =>
      tx.prepare("SELECT * FROM plugin_activity_tasks WHERE session_id=? AND status='running' ORDER BY created_at DESC LIMIT 1").get(sessionId)
    ) as Record<string, unknown> | undefined;
    return row ? rowToTask(row) : null;
  }

  requireActiveTask(sessionId: string, taskId: string) {
    if (this.activeTaskForSession(sessionId)?.task_id !== taskId)
      throw new DafeiyuError("FORBIDDEN_BINDING", "活动已取消或结束，已丢弃迟到的观察结果", false);
  }

  listLeases(): ActivityLease[] {
    const now = this.nowIso();
    return this.db.runInTransaction(tx => {
      tx.prepare("DELETE FROM plugin_activity_leases WHERE expires_at<=?").run(now);
      return tx.prepare("SELECT * FROM plugin_activity_leases ORDER BY acquired_at DESC").all();
    }) as unknown as ActivityLease[];
  }

  listDiaries(bizDateBj?: string, limit = 30): ActivityDiary[] {
    const rows = this.db.runInTransaction(tx => {
      if (bizDateBj) {
        return tx.prepare("SELECT * FROM plugin_activity_diaries WHERE biz_date_bj=? ORDER BY created_at DESC LIMIT ?")
          .all(bizDateBj, Math.max(1, Math.min(100, Math.floor(limit))));
      }
      return tx.prepare("SELECT * FROM plugin_activity_diaries ORDER BY created_at DESC LIMIT ?")
        .all(Math.max(1, Math.min(100, Math.floor(limit))));
    }) as Record<string, unknown>[];
    return rows.map(rowToDiary);
  }

  async dispatch(input: DispatchActivityInput): Promise<ActivityTask> {
    const type = input.activity_type?.trim() as ActivityType;
    const spec = ACTIVITY_SPECS[type];
    if (!spec) throw new DafeiyuError("INVALID_ARGUMENT", "不支持的活动类型：" + String(input.activity_type), false);
    const goal = input.goal?.trim();
    if (!goal) throw new DafeiyuError("INVALID_ARGUMENT", "请提供明确的活动目标 goal", false);
    const maxSteps = input.max_steps === undefined
      ? spec.default_max_steps
      : Math.max(1, Math.min(80, Math.floor(input.max_steps)));

    if (type === "phone") {
      const health = await this.phone.health();
      if (!health.online) {
        throw new PhoneAdapterUnavailable("手机当前离线或 phone-adapter 未启动：" + (health.error ?? "offline"), "DEVICE_OFFLINE");
      }
    }

    const taskId = "act_" + randomUUID().replace(/-/g, "").slice(0, 16);
    if (input.parent_session_id) this.owners.set(taskId, input.parent_session_id);
    const createdAt = this.nowIso();
    const expiresAt = this.expiresIso(createdAt);

    // Reserve resource lease atomically before creating a DSH session.
    this.db.runInTransaction(tx => {
      tx.prepare("DELETE FROM plugin_activity_leases WHERE expires_at<=?").run(createdAt);
      const held = tx.prepare("SELECT task_id, session_id FROM plugin_activity_leases WHERE resource_key=?").get(spec.resource_key) as Record<string, unknown> | undefined;
      if (held) {
        throw new DafeiyuError("SESSION_BUSY", `资源 ${spec.resource_key} 正被任务 ${String(held.task_id)} 占用，请等待完成或先取消`, false);
      }
      tx.prepare(`INSERT INTO plugin_activity_tasks
        (task_id, activity_type, resource_key, session_id, goal, instructions, status, max_steps, steps_used, created_at, started_at)
        VALUES(?,?,?,?,?,?,?,?,0,?,?)`)
        .run(taskId, type, spec.resource_key, null, goal, input.instructions?.trim() || null, "running", maxSteps, createdAt, createdAt);
      tx.prepare("INSERT INTO plugin_activity_leases(resource_key, task_id, session_id, acquired_at, expires_at) VALUES(?,?,?,?,?)")
        .run(spec.resource_key, taskId, "pending", createdAt, expiresAt);
    });

    let sessionId = "";
    try {
      const create = async (preset?: string) => this.ctx.sessionController.create(preset ? { cwd: this.cwd, preset } : { cwd: this.cwd });
      const created = this.preset ? await create(this.preset).catch(() => create()) : await create();
      sessionId = created.sessionId;
      this.db.runInTransaction(tx => {
        tx.prepare("UPDATE plugin_activity_tasks SET session_id=? WHERE task_id=?").run(sessionId, taskId);
        tx.prepare("UPDATE plugin_activity_leases SET session_id=? WHERE resource_key=? AND task_id=?").run(sessionId, spec.resource_key, taskId);
      });
    } catch (error) {
      const at = this.nowIso();
      this.db.runInTransaction(tx => {
        tx.prepare("UPDATE plugin_activity_tasks SET status='failed', error_message=?, finished_at=? WHERE task_id=?")
          .run(String(error), at, taskId);
        tx.prepare("DELETE FROM plugin_activity_leases WHERE task_id=?").run(taskId);
      });
      throw error;
    }

    const task = this.getTask(taskId)!;
    const work = this.executeWorker(task).finally(() => { this.running.delete(taskId); });
    this.running.set(taskId, work);
    return task;
  }

  private buildWorkerPrompt(task: ActivityTask): string {
    const personaName = this.sessions.persona.name || "大肥鱼";
    const lines = [
      `你是「${personaName}」的专职玩手机执行会话（任务编号：${task.task_id}）。`,
      "你与主灵魂共享同一人格与记忆偏好，但运行在独立上下文中以保护主会话。",
      "",
      "可用工具：",
      "1. dafeiyu_phone_observe：查看当前手机屏幕（返回带 [1][2][3] 编号标注的截图与可点击元素表）。每次做关键决策前先观察。",
      "2. dafeiyu_phone_act：执行点击（优先用 element_id，无控件时用归一化坐标 nx/ny 0~1000）、滑动、输入文字、按键、打开 App 或等待。",
      "3. dafeiyu_phone_apps：查看手机已安装的第三方 App 与包名。",
      "4. dafeiyu_activity_memory_recall：只读查询主灵魂的长期精选记忆（了解主人或大肥鱼的偏好；禁止幻想直接改写长期记忆）。",
      "5. dafeiyu_activity_report：任务完成后必须调用，提交简明总结与日记要点；遇到需要主人立刻知晓的紧急情况时设置 urgent=true。",
      "",
      `步数上限：最多 ${task.max_steps} 步动作（超过上限工具会拒绝继续操作，请在剩余 2 步时及时收尾并调用 dafeiyu_activity_report）。`,
      `本轮目标：${task.goal}`,
    ];
    if (task.instructions) lines.push(`补充说明：${task.instructions}`);
    lines.push("现在先调用 dafeiyu_phone_observe 查看手机当前状态，然后自主完成目标。");
    return lines.join("\n");
  }

  private async executeWorker(task: ActivityTask): Promise<void> {
    try {
      const resolved = await this.ctx.sessionController.resolveAgent(task.session_id!);
      if ("error" in resolved) throw resolved.error;
      if (this.getTask(task.task_id)?.status !== "running") return;
      const agent = resolved.agent;
      agent.inject(message(this.api, this.sessions.persona.prompt, { kind: "dafeiyu-activity-persona", eventId: task.task_id }));
      agent.followup(message(this.api, this.buildWorkerPrompt(task), { kind: "dafeiyu-activity-goal", eventId: task.task_id }));
      await agent.whenIdle();
      await this.ctx.sessions.flush(agent.session);

      // If the worker ended without calling dafeiyu_activity_report, finalize automatically so lease never leaks.
      const latest = this.getTask(task.task_id);
      if (latest && latest.status === "running") {
        const reply = lastAssistantReply(agent) || "活动会话已结束（未返回文字总结）。";
        await this.submitReport(task.session_id!, {
          title: latest.goal.slice(0, 48),
          summary: reply.slice(0, 1200),
          highlights: [],
          urgent: false,
        });
      }
    } catch (error) {
      if (this.stop.signal.aborted) return;
      const at = this.nowIso();
      this.db.runInTransaction(tx => {
        tx.prepare("UPDATE plugin_activity_tasks SET status='failed', error_message=?, finished_at=? WHERE task_id=? AND status='running'")
          .run(error instanceof Error ? error.message : String(error), at, task.task_id);
        tx.prepare("DELETE FROM plugin_activity_leases WHERE task_id=?").run(task.task_id);
      });
      this.ctx.logger.warn(`活动任务 ${task.task_id} 失败：` + String(error));
    }
  }

  consumeStep(sessionId: string): { task_id: string; steps_used: number; max_steps: number; remaining: number } {
    const now = this.nowIso();
    const nextExpire = this.expiresIso(now);
    return this.db.runInTransaction(tx => {
      const row = tx.prepare("SELECT * FROM plugin_activity_tasks WHERE session_id=? AND status='running' ORDER BY created_at DESC LIMIT 1")
        .get(sessionId) as Record<string, unknown> | undefined;
      if (!row) throw new DafeiyuError("FORBIDDEN_BINDING", "当前会话没有运行中的活动任务（可能已完成或被取消）", false);
      const task = rowToTask(row);
      if (task.steps_used >= task.max_steps) {
        throw new DafeiyuError("BUDGET_EXCEEDED", `已达到本轮动作上限（${task.max_steps} 步），请立即调用 dafeiyu_activity_report 总结并结束任务`, false);
      }
      const next = task.steps_used + 1;
      tx.prepare("UPDATE plugin_activity_tasks SET steps_used=? WHERE task_id=?").run(next, task.task_id);
      if (task.resource_key) {
        tx.prepare("UPDATE plugin_activity_leases SET expires_at=? WHERE resource_key=? AND task_id=?").run(nextExpire, task.resource_key, task.task_id);
      }
      return { task_id: task.task_id, steps_used: next, max_steps: task.max_steps, remaining: task.max_steps - next };
    });
  }

  async submitReport(sessionId: string, input: ReportActivityInput): Promise<{ task: ActivityTask; diary: ActivityDiary }> {
    const title = input.title?.trim() || "手机活动记录";
    const summary = input.summary?.trim();
    if (!summary) throw new DafeiyuError("INVALID_ARGUMENT", "summary 不能为空", false);
    const highlights = Array.isArray(input.highlights) ? input.highlights.map(v => String(v).trim()).filter(Boolean).slice(0, 12) : [];
    const urgent = input.urgent === true;
    const at = this.nowIso();
    const bizDate = toBeijingDate(at);
    const diaryId = "diary_" + randomUUID().replace(/-/g, "").slice(0, 16);

    const { task, diary } = this.db.runInTransaction(tx => {
      const row = tx.prepare("SELECT * FROM plugin_activity_tasks WHERE session_id=? AND status='running' ORDER BY created_at DESC LIMIT 1")
        .get(sessionId) as Record<string, unknown> | undefined;
      if (!row) throw new DafeiyuError("FORBIDDEN_BINDING", "当前会话没有可提交回报的活动任务", false);
      const current = rowToTask(row);
      tx.prepare(`UPDATE plugin_activity_tasks
        SET status='completed', result_summary=?, urgent_flag=?, finished_at=?
        WHERE task_id=?`).run(summary, urgent ? 1 : 0, at, current.task_id);
      tx.prepare("DELETE FROM plugin_activity_leases WHERE task_id=?").run(current.task_id);
      tx.prepare(`INSERT INTO plugin_activity_diaries
        (diary_id, biz_date_bj, activity_type, task_id, title, summary, highlights_json, reported_to_soul, created_at)
        VALUES(?,?,?,?,?,?,?,?,?)`)
        .run(diaryId, bizDate, current.activity_type, current.task_id, title, summary, JSON.stringify(highlights), 0, at);
      if (urgent) {
        const expiresAt = new Date(Date.parse(at) + 6 * 3600_000).toISOString();
        const fallbackBody = `【活动紧急汇报 · ${title}】\n${summary}`;
        tx.prepare(`INSERT INTO notify_owner_notifications
          (notification_id, event_id, version, urgency, matter_id, reason, summary_json, fallback_body, dispatch_status, expires_at, created_at)
          VALUES(?,?,1,'urgent',NULL,'activity_urgent',?,?, 'pending',?,?)`)
          .run(newId("notification"), "act:" + current.task_id, JSON.stringify({ task_id: current.task_id, title, summary, highlights }), fallbackBody, expiresAt, at);
      }
      const updated = rowToTask(tx.prepare("SELECT * FROM plugin_activity_tasks WHERE task_id=?").get(current.task_id) as Record<string, unknown>);
      const savedDiary = rowToDiary(tx.prepare("SELECT * FROM plugin_activity_diaries WHERE diary_id=?").get(diaryId) as Record<string, unknown>);
      return { task: updated, diary: savedDiary };
    });

    if (urgent) {
      this.onUrgentNotice();
    } else {
      void this.injectCompactReportToSoul(task, diary);
    }
    return { task, diary };
  }

  private async injectCompactReportToSoul(task: ActivityTask, diary: ActivityDiary): Promise<void> {
    const mainId = this.sessions.id();
    if (!mainId) return;
    const body = [
      `[活动完工回报 · ${task.activity_type} · ${task.task_id}]`,
      `标题：${diary.title}`,
      `摘要：${diary.summary}`,
      ...(diary.highlights.length ? [`要点：${diary.highlights.join("；")}`] : []),
      "（已归档至今日活动日记，如认为值得长期记住，可稍后用 dafeiyu_memory 沉淀到精选记忆库。）",
    ].join("\n");
    try {
      const ok = await this.sessions.injectWhenIdle(
        mainId,
        body,
        { kind: "dafeiyu-activity-report", eventId: task.task_id },
        AbortSignal.any([this.stop.signal, AbortSignal.timeout(5000)]),
      );
      if (ok) {
        this.db.runInTransaction(tx =>
          tx.prepare("UPDATE plugin_activity_diaries SET reported_to_soul=1 WHERE diary_id=?").run(diary.diary_id)
        );
      }
    } catch { /* Soul busy; diary remains readable via dafeiyu_activity_diary */ }
  }

  cancelTask(taskId: string, reason = "已由主人或主灵魂取消"): ActivityTask {
    const at = this.nowIso();
    return this.db.runInTransaction(tx => {
      const row = tx.prepare("SELECT * FROM plugin_activity_tasks WHERE task_id=?").get(taskId) as Record<string, unknown> | undefined;
      if (!row) throw new DafeiyuError("INVALID_ARGUMENT", "未找到活动任务：" + taskId, false);
      const current = rowToTask(row);
      if (current.status === "running") {
        tx.prepare("UPDATE plugin_activity_tasks SET status='cancelled', error_message=?, finished_at=? WHERE task_id=?")
          .run(reason, at, taskId);
        tx.prepare("DELETE FROM plugin_activity_leases WHERE task_id=?").run(taskId);
      }
      return rowToTask(tx.prepare("SELECT * FROM plugin_activity_tasks WHERE task_id=?").get(taskId) as Record<string, unknown>);
    });
  }

  async close(): Promise<void> {
    this.stop.abort();
    await Promise.allSettled([...this.running.values()]);
  }
}
