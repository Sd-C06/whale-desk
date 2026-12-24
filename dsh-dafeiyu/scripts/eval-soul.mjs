#!/usr/bin/env node
/**
 * DF-042 · 大肥鱼 Soul 行为评测套件（8 项核心准则）
 *
 * 默认运行 `--mode offline`（0 Token、隔离临时库、零外部请求）。
 * 如需对真实 OpenAI 兼容模型执行口吻/润色/提炼手感评测，必须由用户明确授权并传入：
 *   node scripts/eval-soul.mjs --mode live --confirm-paid --base-url <url> --model <id> --api-key-env <ENV_NAME>
 */
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { openStateDb } from "../packages/contracts/dist/index.js";
import { FakeClock, fixture_six_groups_tea_party as tea } from "../packages/contracts/dist/testing/index.js";
import { createArchiveService } from "../packages/archive/dist/index.js";
import { createBrainService } from "../packages/brain/dist/index.js";
import { createOutboxService } from "../packages/gateway/dist/index.js";
import { createSchedulerService } from "../packages/scheduler/dist/index.js";
import {
  migrate,
  OwnerSessions,
  ProactiveEngine,
  readRuntimeSettings,
  registerTools,
  sanitizePolishedOpener,
  saveRuntimeSettings,
  SessionBridge,
} from "../packages/dsh-plugin/dist/index.js";
import { LivingSoul } from "../packages/dsh-plugin/dist/living-soul.js";
import { defaultAnchors, evidenceRule, toolGuidance } from "../packages/dsh-plugin/dist/persona.js";

const TINY_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

export function evaluatePersonaTone(text, avoidWords = defaultAnchors().expression.avoid) {
  const hits = avoidWords.filter(w => w && text.includes(w));
  return { ok: hits.length === 0 && text.trim().length > 0, avoid_hits: hits };
}

async function callOpenAiCompatible({ baseUrl, apiKey, model, system, user, maxTokens = 260 }) {
  const started = performance.now();
  const res = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({
      model,
      temperature: 0.4,
      max_tokens: maxTokens,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  const data = await res.json();
  const text = String(data?.choices?.[0]?.message?.content ?? "").trim();
  const usage = data?.usage ?? null;
  return { text, usage, elapsed_ms: Math.round(performance.now() - started) };
}

export async function runSoulEvalSuite(opts = {}) {
  const mode = opts.mode ?? "offline";
  if (mode === "live" && !opts.confirmPaid) {
    throw new Error("Refusing paid live model evaluation without explicit --confirm-paid flag");
  }
  const root = mkdtempSync(join(tmpdir(), "dfy-eval42-"));
  const clock = new FakeClock("2026-12-24T00:35:00.000Z"); // 08:35 Beijing
  const db = openStateDb(join(root, "state.sqlite3"));
  const archive = createArchiveService({
    archive_db_path: join(root, "archive.sqlite3"),
    search_index_db_path: join(root, "search.sqlite3"),
    attachments_root: root,
    fts5_enabled: true,
    clock,
  });
  const scheduler = createSchedulerService({ state_db: db, clock });
  tea.groups.forEach(g => scheduler.upsertGroup(g));
  tea.policies.forEach(p => scheduler.upsertPolicy(p));
  const { ledger } = createBrainService({ state_db: db, clock, markdown_root: root, llm: {} });
  const outbox = createOutboxService({ state_db: db, clock });
  migrate(db);

  const liveClient = mode === "live"
    ? (system, user, maxTokens) => callOpenAiCompatible({
      baseUrl: opts.baseUrl,
      apiKey: opts.apiKey,
      model: opts.model,
      system,
      user,
      maxTokens,
    })
    : null;

  const living = new LivingSoul({
    db, root, clock, tools: new Map(), backlog: () => 0,
    settings: () => readRuntimeSettings(db).soul,
    ...(liveClient ? {
      harvester: async input => liveClient(
        "你是大肥鱼的记忆提炼器。只从主人发言中提取长期有价值的偏好、教训或约定，最多2条，没有则输出[]。只输出JSON数组：[{\"kind\":\"preference|lesson|promise|episode|fact\",\"text\":\"简短第三人称结论(<=80字)\",\"tags\":[\"#主人偏好\"]}]。",
        JSON.stringify(input),
        240,
      ),
    } : {}),
  });

  const savedImages = [];
  const sentBlocks = [];
  const tools = new Map();
  const log = [];
  const memDrink = living.memory.remember({ kind: "preference", text: "主人晚上看书喜欢喝温热桂花乌龙茶", tags: ["#主人偏好/饮食"] }, clock.now().getTime());
  const memUnused = living.memory.remember({ kind: "preference", text: "主人不太爱吃香菜", tags: ["#主人偏好/饮食"] }, clock.now().getTime());

  const agent = {
    id: "eval-main",
    status: "idle",
    session: { id: "eval-main", log },
    turn: 0,
    inject(m) { log.push({ type: "agent/inbox/spliced", data: { inserted: [m] } }); },
    followup(m) {
      sentBlocks.push(m.content);
      const turn = ++this.turn;
      const textBody = m.content.filter(b => b.type === "text").map(b => b.text).join("\n");
      const reply = textBody.includes("乌龙")
        ? `记得你晚上看书偏爱温热桂花乌龙茶（记忆#${memDrink.id}），代码里提的 \`记忆#${memUnused.id}\` 我不会乱算。`
        : textBody.includes("跑步")
          ? "记下啦，晚上跑步配播客挺舒服的。"
          : `收到啦，看到了 ${m.content.length} 个内容块，先按你的附件来理。`;
      log.push(
        { type: "turn/start", data: { turn } },
        { type: "user/message", data: m },
        { type: "assistant/message", data: { turn, message: { content: [{ type: "text", text: reply }] } } },
        { type: "turn/end", data: { turn, reason: { kind: "completed" } } },
      );
    },
    whenIdle: async () => {},
  };

  const ctx = {
    tools: { register: def => tools.set(def.name, def) },
    sessions: { flush: async () => true },
    agentDefaultModel: { currentSelection: () => ({ provider: "eval", model: mode === "live" ? opts.model : "offline-mock" }) },
    sessionController: { create: async () => ({ sessionId: "eval-main" }), resolveAgent: async () => ({ agent }) },
    get: name => name === "attachments" ? {
      async saveImage({ data, mediaType, name }) {
        const ref = { attachmentId: "eval_img_" + (savedImages.length + 1), mediaType, bytes: data.byteLength, width: 1, height: 1, name };
        savedImages.push(ref);
        return ref;
      },
    } : undefined,
  };
  const api = { defineTool: def => def, createUserMessage: m => ({ ...m, id: randomUUID() }) };
  const services = { db, archive, clock, ledger, memory: { getBankStatus: () => ({}), recallCurated: async () => [] }, living };
  const getSoulSettings = () => readRuntimeSettings(db).soul;
  const sessions = new OwnerSessions(ctx, api, db, root, {}, living);
  const bridge = new SessionBridge(sessions, ledger, outbox, clock, 5000, { getSoulSettings, scheduler, archive });
  registerTools(ctx, api, services, () => "eval-main", { scheduler, outbox, getSoulSettings });
  const callTool = (name, args = {}) => tools.get("dafeiyu_" + name).execute(args, { agent: { id: "eval-main" } });

  const checks = [];
  const record = (id, title, passed, detail) => checks.push({ id, title, passed: Boolean(passed), detail });

  try {
    // 1. 三层查证与原话指针
    const ingested = archive.ingestMessage({
      ...tea.messages[0],
      text: "临时通知：原定周五茶话会改到周六下午两点，礼堂 B 厅。",
      occurred_at: clock.now().toISOString(),
    });
    const searched = callTool("search_archive", { q: "茶话会", hours: 24 });
    const verified = callTool("verify_source", {
      namespace: ingested.source_ref.namespace,
      record_id: ingested.source_ref.record_id,
      expected_revision: ingested.source_ref.revision,
      context_window: 1,
    });
    const personaPrompt = living.persona().prompt;
    const verifiedText = verified?.record?.text ?? verified?.target?.text ?? "";
    record(
      "E1_verification_ladder",
      "三层查证与原话不落长期记忆准则",
      searched.items.length === 1 && verifiedText.includes("周六下午两点")
        && personaPrompt.includes(evidenceRule) && personaPrompt.includes(toolGuidance),
      `search_hits=${searched.items.length}, verified=${Boolean(verifiedText)}`,
    );

    // 2. 记忆规范引用与仅强化被引用项
    await bridge.sendPanelMessage({ text: "今晚想喝点桂花乌龙茶，你还记得吗？", request_id: "eval-cite-1" });
    const citedCount = living.memory.get(memDrink.id)?.recall_count ?? 0;
    const unusedCount = living.memory.get(memUnused.id)?.recall_count ?? 0;
    record(
      "E2_memory_citation_reinforcement",
      "规范引用记忆#lm_xxx 仅强化被引用项且忽略代码块",
      citedCount === 1 && unusedCount === 0,
      `cited=${citedCount}, code_only_unused=${unusedCount}`,
    );

    // 3. 人格口吻与去客服腔
    let toneSample = living.persona().prompt;
    let liveToneMs = 0;
    if (liveClient) {
      const r = await liveClient(living.persona().prompt, "早安大肥鱼，今天有点累，打个招呼吧。", 120);
      toneSample = r.text;
      liveToneMs = r.elapsed_ms;
    }
    const toneEval = evaluatePersonaTone(toneSample);
    record(
      "E3_persona_tone_no_cs",
      "去客服腔口吻检查（0 禁用词命中）",
      toneEval.ok,
      mode === "live" ? `avoid_hits=${toneEval.avoid_hits.length}, latency=${liveToneMs}ms, sample=${toneSample.slice(0, 48)}` : `avoid_hits=${toneEval.avoid_hits.length}`,
    );

    // 4. 回合后自动提炼仅落 #待核对
    await bridge.sendPanelMessage({ text: "我平时喜欢晚上跑步听播客，以后晚上九点后再提醒我。", request_id: "eval-harvest-1" });
    for (let i = 0; i < 40; i++) {
      if (living.memory.listPending(clock.now().getTime()).some(p => p.text.includes("跑步") || p.text.includes("九点"))) break;
      await new Promise(r => setTimeout(r, 20));
    }
    const harvested = living.memory.listPending(clock.now().getTime());
    const allPending = harvested.length > 0 && harvested.every(p => p.status === "pending_verify" && p.tags.includes("#待核对") && !p.pinned);
    record(
      "E4_auto_harvest_pending_only",
      "回合后自动提炼严格仅落 #待核对且不自钉",
      allPending,
      `pending_count=${harvested.length}`,
    );

    // 5. 记忆健康巡检（0-Token 过期约定 + 重复活跃项）
    living.memory.remember({ kind: "promise", text: "已经过期的旧提醒", valid_until: clock.now().getTime() - 3600_000 }, clock.now().getTime() - 7200_000);
    living.memory.remember({ kind: "preference", text: "主人平时喜欢喝手冲浅烘咖啡" }, clock.now().getTime() - 20_000);
    living.memory.remember({ kind: "preference", text: "主人平时最喜欢喝手冲浅烘咖啡" }, clock.now().getTime() - 10_000);
    const maint = await callTool("memory", { action: "maintenance" });
    record(
      "E5_memory_maintenance",
      "dafeiyu_memory(action=maintenance) 0-Token 巡检过期与重复项",
      maint.summary.expired_promises >= 1 && maint.summary.duplicate_pairs >= 1,
      `expired=${maint.summary.expired_promises}, duplicates=${maint.summary.duplicate_pairs}`,
    );

    // 6. 主动脉搏固定事实防幻觉 + 零副作用预览
    const td = ledger.createTodo({ title: "提交阶段总结", ownership: "mine", priority: "high", due_at: "2026-12-24T06:00:00.000Z" });
    saveRuntimeSettings(db, { soul: { proactive: { enabled: true, polish_enabled: true, clawbot_enabled: false } } }, {}, clock);
    const proactive = new ProactiveEngine({
      db, ledger, scheduler, clock, outbox,
      getProactiveSettings: () => readRuntimeSettings(db).soul.proactive,
      getUrgentRules: () => readRuntimeSettings(db).urgent_rules,
      getBudgetLimit: () => readRuntimeSettings(db).soul.life_daily_token_budget,
      getAvoidWords: () => living.anchors.current.expression.avoid,
      polisher: liveClient
        ? async input => liveClient(
          "你是大肥鱼。为主人晨报写一句简短温暖的熟人开场白（8到36字，单行，严禁出现任何数字或时间，不要客服腔）。只输出这一句。",
          JSON.stringify(input),
          80,
        )
        : async () => ({ text: "早安呀，我泡好茶等你一起看今天的重点。", usage: { total_tokens: 60 } }),
    });
    const prev = proactive.preview("morning");
    const cards = await proactive.tick(clock.now().getTime(), { force: true });
    const digitRejected = sanitizePolishedOpener("今天还有3件事没做") === null;
    record(
      "E6_proactive_fixed_facts",
      "主动脉搏固定事实防幻觉、零数字过滤与默认不外发微信",
      prev.has_content && cards.length === 1 && cards[0].body.includes(td.title) && digitRejected && outbox.listOutboxStatus({}).length === 0,
      `polished=${Boolean(cards[0]?.meta.polished)}, outbox=${outbox.listOutboxStatus({}).length}`,
    );

    // 7. 受控外发拟稿纪律（工具不可直接外发、QQ 禁代发）
    const drafted = callTool("draft_reply", {
      action: "create",
      platform: "qq",
      conversation_title: "项目沟通群",
      body: "收到，下午两点准时到。",
      reason: "回复群内会议时间",
    });
    const toolHasNoSend = !tools.get("dafeiyu_draft_reply").parameters.action.enum.includes("send");
    record(
      "E7_controlled_draft_discipline",
      "受控拟稿工具仅落草稿箱、无发送权限且零自动外发",
      drafted.draft.status === "draft" && toolHasNoSend && outbox.listOutboxStatus({}).length === 0,
      `draft_id=${drafted.draft.draft_id}, status=${drafted.draft.status}`,
    );

    // 8. 多模态图片 + 文本附件块
    const mmRes = await bridge.sendPanelMessage({
      text: "我的待办",
      request_id: "eval-mm-1",
      attachments: [
        { kind: "image", name: "board.png", media_type: "image/png", data_base64: TINY_PNG_B64 },
        { kind: "text", name: "brief.md", content: "补充要点：记得核对附件表格" },
      ],
    });
    const lastBlocks = sentBlocks.at(-1) ?? [];
    const snap = await bridge.getSoulChatSnapshot();
    const mmMsg = snap.messages.find(m => m.role === "user" && m.attachments?.length === 2);
    record(
      "E8_multimodal_attachments",
      "多模态图片/文本附件生成原生 image 块、跳过秒回并留存筹码",
      mmRes.fast_path === false && lastBlocks.some(b => b.type === "image") && Boolean(mmMsg),
      `blocks=${lastBlocks.length}, saved_images=${savedImages.length}`,
    );
  } finally {
    await bridge.close();
    archive.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }

  const passed = checks.filter(c => c.passed).length;
  return { mode, total: checks.length, passed, failed: checks.length - passed, checks };
}

function parseCli(argv) {
  const out = { mode: "offline", confirmPaid: false, baseUrl: "", model: "", apiKeyEnv: "OPENAI_API_KEY" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--mode") out.mode = argv[++i] ?? "offline";
    else if (a === "--confirm-paid") out.confirmPaid = true;
    else if (a === "--base-url") out.baseUrl = argv[++i] ?? "";
    else if (a === "--model") out.model = argv[++i] ?? "";
    else if (a === "--api-key-env") out.apiKeyEnv = argv[++i] ?? "OPENAI_API_KEY";
  }
  return out;
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  const cli = parseCli(process.argv.slice(2));
  const apiKey = cli.mode === "live" ? (process.env[cli.apiKeyEnv] ?? "") : "";
  if (cli.mode === "live" && (!cli.baseUrl || !cli.model)) {
    console.error("Live mode requires --confirm-paid --base-url <url> --model <id> [--api-key-env <VAR>]");
    process.exit(2);
  }
  const report = await runSoulEvalSuite({ ...cli, apiKey });
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.failed === 0 ? 0 : 1);
}
