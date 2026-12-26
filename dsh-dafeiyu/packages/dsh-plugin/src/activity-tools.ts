import { assertInteger, DafeiyuError, invalid, nowUtcIso, toBeijingDate } from "@dafeiyu/contracts";
import type { Block, Host, HostApi, ImageAttachmentRef } from "./host.js";
import type { ActivityManager } from "./activity-manager.js";
import { requirePermission, type SoulToolOptions } from "./soul-tools.js";
import type { SoulServices } from "./tools.js";
import { text } from "./tools.js";

type Args = Record<string, unknown>;

export function registerActivityTools(
  ctx: Host,
  api: HostApi,
  services: SoulServices,
  manager: ActivityManager,
  mainSession: () => string | undefined,
  getSoulSettings?: SoulToolOptions["getSoulSettings"],
) {
  const str = { type: "string" }, req = { type: "string", required: true }, integer = { type: "integer" }, bool = { type: "boolean" };

  function soulTool(name: string, description: string, parameters: object, execute: (args: Args) => unknown) {
    ctx.tools.register(api.defineTool({
      name: "dafeiyu_" + name,
      description,
      parameters,
      output: { schema: { type: "json" }, render: (_args: unknown, value: unknown) => [{ type: "text", text: JSON.stringify(value) }] },
      execute: (args: Args, exec: { agent: { id: string } }) => {
        if (exec.agent.id !== mainSession()) {
          throw new DafeiyuError("FORBIDDEN_BINDING", "请在大肥鱼主会话中使用活动协调工具", false);
        }
        return execute(args);
      },
    }));
  }

  function workerTool(
    name: string,
    description: string,
    parameters: object,
    execute: (args: Args, sessionId: string, taskId: string) => unknown,
    render?: (args: unknown, value: unknown) => Block[],
  ) {
    ctx.tools.register(api.defineTool({
      name: "dafeiyu_" + name,
      description,
      parameters,
      output: {
        schema: { type: "json" },
        render: render ?? ((_args: unknown, value: unknown) => [{ type: "text", text: JSON.stringify(value) }]),
      },
      execute: (args: Args, exec: { agent: { id: string } }) => {
        const task = manager.activeTaskForSession(exec.agent.id);
        if (!task) {
          throw new DafeiyuError("FORBIDDEN_BINDING", "此工具仅限专职活动执行会话在运行期调用，主灵魂请使用 dafeiyu_activity_dispatch 派活", false);
        }
        return execute(args, exec.agent.id, task.task_id);
      },
    }));
  }

  // --- Soul-only Coordinator Tools ---

  soulTool(
    "activity_dispatch",
    "向专职活动会话派活（如玩手机），在独立上下文后台异步执行，不阻塞主对话。目前支持 activity_type='phone'。",
    {
      activity_type: { ...req, enum: ["phone"], description: "活动类型，当前支持 phone" },
      goal: { ...req, description: "本轮要完成的具体目标" },
      instructions: { ...str, description: "可选补充要求或偏好提示" },
      max_steps: { ...integer, description: "动作步数上限（1~80，默认 25）" },
    },
    a => {
      requirePermission(getSoulSettings, "dispatch_activities");
      if (a.max_steps !== undefined) assertInteger(a.max_steps, "max_steps", 1);
      return manager.dispatch({
        activity_type: text(a, "activity_type"),
        goal: text(a, "goal"),
        instructions: a.instructions === undefined ? undefined : text(a, "instructions"),
        max_steps: a.max_steps === undefined ? undefined : Number(a.max_steps),
        parent_session_id: mainSession() ?? null,
      });
    },
  );

  soulTool(
    "activity_status",
    "查看当前和最近活动任务状态、硬件互斥锁租约以及手机设备在线状态。",
    { limit: { ...integer, description: "返回任务条数，默认 10" } },
    async a => {
      const limit = a.limit === undefined ? 10 : Number(a.limit);
      assertInteger(limit, "limit", 1);
      return {
        phone: await manager.phone.health(),
        leases: manager.listLeases(),
        tasks: manager.listTasks(limit),
      };
    },
  );

  soulTool(
    "activity_diary",
    "阅读专职活动会话生成的活动日记（默认当天北京时间），供主灵魂复盘并决定是否沉淀到精选记忆库。",
    { biz_date_bj: { ...str, description: "北京时间日期 YYYY-MM-DD，省略则读今日" }, limit: integer },
    a => {
      const day = a.biz_date_bj === undefined ? toBeijingDate(nowUtcIso(services.clock)) : text(a, "biz_date_bj");
      const limit = a.limit === undefined ? 20 : Number(a.limit);
      assertInteger(limit, "limit", 1);
      return { biz_date_bj: day, diaries: manager.listDiaries(day, limit) };
    },
  );

  soulTool(
    "activity_cancel",
    "取消正在运行中的活动任务并立即释放手机设备租约。",
    { task_id: req, reason: str },
    a => manager.cancelTask(text(a, "task_id"), a.reason === undefined ? undefined : text(a, "reason")),
  );

  // --- Phone Activity Worker Tools (Isolated from Soul Main Session) ---

  workerTool(
    "phone_observe",
    "查看手机当前屏幕：返回带 [1][2][3] SoM 编号标注的截图（多模态图像）和可点击元素列表。",
    {
      include_ui_tree: { ...bool, description: "是否同时抓取 UI 控件树并标注编号，默认 true" },
      draw_grid: { ...bool, description: "游戏/视频页无控件时叠加 0~1000 归一化坐标网格，默认 false" },
    },
    async (a, sessionId, taskId) => {
      const obs = await manager.phone.observe({
        include_ui_tree: a.include_ui_tree !== false,
        draw_som: a.include_ui_tree !== false,
        draw_grid: a.draw_grid === true,
        max_width: 540,
        quality: 82,
        ensure_awake: true,
      });
      manager.requireActiveTask(sessionId, taskId);
      const attachments = ctx.get?.("attachments");
      let image: ImageAttachmentRef | undefined;
      if (attachments && obs.image_base64) {
        const bytes = Buffer.from(obs.image_base64, "base64");
        image = await attachments.saveImage({
          data: bytes,
          mediaType: obs.image_media_type || "image/jpeg",
          name: `${obs.observation_id}.jpg`,
        });
        manager.requireActiveTask(sessionId, taskId);
      }
      const compactElements = obs.elements.map(el => ({
        id: el.id,
        label: el.label,
        type: el.class,
        norm: el.norm_center,
        clickable: el.clickable,
        editable: el.editable,
        scrollable: el.scrollable,
      }));
      return {
        meta: {
          observation_id: obs.observation_id,
          captured_at: obs.captured_at,
          foreground_package: obs.foreground_package,
          foreground_activity: obs.foreground_activity,
          screen_size: obs.screen_size,
          ui_tree_ok: obs.ui_tree_ok,
          element_count: obs.element_count,
          image_attached: Boolean(image),
          elements: compactElements,
        },
        ...(image ? { image } : {}),
      };
    },
    (_args, value) => {
      const v = value as { meta: unknown; image?: ImageAttachmentRef };
      const textBlock: Block = { type: "text", text: JSON.stringify(v.meta) };
      return v.image ? [textBlock, { type: "image", attachment: v.image }] : [textBlock];
    },
  );

  workerTool(
    "phone_act",
    "在手机上执行一步操作：tap / long_press / swipe / type_text / key / launch_app / wait / wake。每调用一次消耗 1 步预算。",
    {
      action: { ...req, enum: ["tap", "long_press", "swipe", "type_text", "key", "launch_app", "wait", "wake"] },
      element_id: { ...integer, description: "来自最近一次 phone_observe 的编号（优先使用）" },
      nx: { type: "number", description: "归一化横坐标 0~1000（无 element_id 时使用）" },
      ny: { type: "number", description: "归一化纵坐标 0~1000（无 element_id 时使用）" },
      x: integer,
      y: integer,
      direction: { ...str, enum: ["up", "down", "left", "right"], description: "swipe 方向预设" },
      nx1: { type: "number" },
      ny1: { type: "number" },
      nx2: { type: "number" },
      ny2: { type: "number" },
      duration_ms: integer,
      text: { ...str, description: "type_text 要输入的文字" },
      press_enter: bool,
      key: { ...str, description: "按键名，如 home / back / recents / enter / volume_up / volume_down" },
      app: { ...str, description: "launch_app 目标 App 中文名（如 哔哩哔哩/抖音/淘宝/京东/小红书）或包名" },
      seconds: { type: "number", description: "wait 秒数（0.1~15）" },
    },
    async (a, sessionId) => {
      const budget = manager.consumeStep(sessionId);
      const result = await manager.phone.act({ ...a, task_id: budget.task_id });
      return {
        ...result,
        budget,
        ...(budget.remaining <= 2 ? { hint: `仅剩 ${budget.remaining} 步预算，请尽快收尾并调用 dafeiyu_activity_report` } : {}),
      };
    },
  );

  workerTool(
    "phone_apps",
    "列出手机已安装的第三方 App 包名及常用中文别名。",
    {},
    () => manager.phone.apps(),
  );

  workerTool(
    "activity_memory_recall",
    "仅限正在执行任务的活动会话只读检索精选记忆。主会话请使用 dafeiyu_memory 的 recall 操作。",
    { q: req, limit: integer },
    a => {
      const limit = a.limit === undefined ? 8 : Number(a.limit);
      assertInteger(limit, "limit", 1);
      return services.memory.recallReadOnlyForExternalBot({ q: text(a, "q"), limit });
    },
  );

  workerTool(
    "activity_report",
    "任务完成或遇到异常时提交结构化回报与活动日记，释放手机资源锁。设置 urgent=true 会立即向主人与主灵魂推送紧急通知。",
    {
      title: { ...req, description: "本次活动简短标题" },
      summary: { ...req, description: "面向主灵魂的精炼总结（不含冗长过程步骤）" },
      highlights: { type: "array", items: { type: "string" }, description: "可选要点列表（如发现的好视频、下单信息等）" },
      urgent: { ...bool, description: "是否需要立刻通过弹窗与微信 ClawBot 紧急汇报给主人，默认 false" },
    },
    (a, sessionId) => {
      if (a.highlights !== undefined && (!Array.isArray(a.highlights) || !a.highlights.every(v => typeof v === "string"))) {
        invalid("highlights must be a string array");
      }
      return manager.submitReport(sessionId, {
        title: text(a, "title"),
        summary: text(a, "summary"),
        highlights: a.highlights as string[] | undefined,
        urgent: a.urgent === true,
      });
    },
  );
}
