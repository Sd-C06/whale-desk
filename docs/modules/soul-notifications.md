# Soul 主会话与主人通知

## 从桌面或绑定微信提问

`POST /api/dafeiyu/main-session` 打开专属主会话。回答期间可继续输入，按 Enter 或点「排队发送」直接提交，Shift+Enter 换行。面板显示本次等待时长和宿主排队数。每条消息使用独立请求号，单条请求失败可按原号重试，后续草稿保留。续建时注入人格，默认同时注入当日台账，更新已有 ClawBot 绑定。排队未清时续建返回 409。人格可用 JSON（core、expression、preferences）、Markdown 或纯文本。指定 preset 不可用时可回落到默认设置。

[会话桥](../../dsh-dafeiyu/packages/dsh-plugin/src/session-bridge.ts)将面板和已绑定微信引到同一会话。`GET /api/dafeiyu/soul-chat` 读取快照，无会话时返回空时间线，不产生模型回合。POST 使用 text、request_id。快捷查询本地返回，自由问答按实际步骤记账。[时间线](../../dsh-dafeiyu/packages/dsh-plugin/src/soul-timeline.ts)合并持久消息与宿主日志，保留来源和提交时间，隐藏人格指令。

- 以会话、来源、请求号区分同号请求。`plugin_panel_messages` 保留面板原文与答复。`plugin_owner_queue` 持久排队，默认忙等约 5 秒后提示稍后回复。已提示的微信回合完成后经 Outbox 补答。重开仍能继续排队。独立[手机活动](activities-phone.md)采用另一套恢复规则。
- 重复入站核对账号、绑定版本和请求号，缓存已完成结果。连接不上时 ClawBot 在原主人私聊提示打开 Desktop，本轮仍可重试。更换绑定使旧单失效并清旧入站缓存。

`dafeiyu_overview` 同时列出当日取消事项及全部未定日期的开放待办。`dafeiyu_matter_detail` 把取消或改期提示放在当前字段前，附字段历史、每条 `source_ref`、候选来源、关联待办和未定日期子集。新会话及续用会话的提示都要求只用 `dafeiyu_verify_source` 等已授权工具回查，缺证据就指出缺项。禁止调用 shell、pwsh 直接查库或落盘原话。主会话检索精选记忆使用 `dafeiyu_memory` 的 `recall` 操作，查询词放入 `q`。活动专用的记忆检索只供执行任务中的活动会话调用。这些说明未改变宿主工具权限。

## 主会话工具与控制接口（DF-026）

[工具](../../dsh-dafeiyu/packages/dsh-plugin/src/soul-tools.ts)只面向当前主会话。先读台账和精选记忆，足够回答就停止。台账查空、追问细节、发现冲突或积压、询问近期动态时按需小范围查聊天记录。已知来源编号时再用 `dafeiyu_verify_source` 核实上下文。旧原话不能覆盖台账新决定，检索和核验不会自动写入 Hindsight。

- `dafeiyu_overview.summary_hints` 给出冲突、断档、新发现、待审记忆和运行中活动数，以及最多 8 个有积压的监控会话。`dafeiyu_list_matters` 可跨日期查事项和对应开放冲突。
- `dafeiyu_search_archive` 可查仅归档会话，排除垃圾桶。跨会话至少给关键词、最近小时数或起始时间。默认取 12 条，最多 30 条，每条正文最多 500 字。有关键词时最近优先，无关键词时每页按时间正序展示。沿用原条件和 `next_cursor` 翻到更早的记录。
- `dafeiyu_manage_todo` 可按来源筛选，支持新建、认领、完成、重开和忽略，写后同步催办。主人自建使用 `manual:soul` 来源，截止时间可用带时区 ISO 或北京时间。备注只随新建结果展示。
- `dafeiyu_conversations` 处理监控、发现、垃圾桶和积压。按名称写入遇到多个候选时先核对。立即整理会将有积压的监控会话排到当前时刻，并触发一次调度。无积压、预算暂停或正在处理时返回原因。
- `dafeiyu_system_health` 可只读查看服务、收件、断档、今日用量、缓存和异常投递。确认断档只写已读记录。`dafeiyu_phone_notifications` 沿用面板的脱敏账号摘要，另附监听状态。`dafeiyu_draft_reply`（DF-041）仅在本地 `plugin_outbound_drafts`（`v8` 迁移）拟写、查询、修改或作废受控外发草稿，不向模型暴露任何发送动作；写操作受「确认决定」权限约束。

`GET /api/dafeiyu/soul-chat` 在已有会话时同时返回排队项、当前工具、默认模型、今日 Soul 对话用量和操作可用性。答复可带本轮工具摘要、模型编号和累计用量，隐藏内部指令、推理和工具原始输入输出。`POST /api/dafeiyu/soul-chat/cancel` 空请求停止当前生成，加 `clear_queue: true` 同时清空排队。传入 `request_id` 只撤回尚未开始的那一项，两渠道有同号排队时返回 409。`POST /api/dafeiyu/soul-chat/compact` 允许空请求，忙碌或有排队时返回 409，宿主不支持时明确告知。

`/api/dafeiyu/settings` 的 `soul` 分区沿用 v5 设置表。快捷答复、工具轨迹和续建注入默认开启，忙时提示默认 5 秒，可设 2 到 30 秒。快捷提示最多 12 条，每条 1 至 80 字。待办、会话、断档已读、决定确认、活动派发五个写权限默认开启，关闭后保留查询。待办、概览、未决冲突、系统体检可本地秒回。体检秒回使用本地记录和最近一次服务检查，未检查时明确标注。

## 人格、活体记忆与手账（DF-030）

[ADR-009](../architecture/adr/009-living-soul-and-tagged-memory.md) 规定原文只留在归档。插件在数据根目录原子写入 `soul-anchors.json` v2。旧 `soul_persona_file` 的 JSON、纯文本或 Markdown 继续作为补充说明。主人可在设置修改核心资料和说话习惯。手动钉住的软锚点优先，再按鲜活度补充人格锚点、心情底色和最近惦记，合计最多 6 条、240 字。核对原文和三层查证规则持续生效。

- 主会话工具 `dafeiyu_memory` 保留候选审批和精选文档的原有动作。新增 `remember` 写简短结论、`tags` 浏览、`pin` 钉住或取消、`retract` 撤回、`diary` 写今天的手账、`maintenance` 只读返回记忆健康巡检（过期约定、48 小时内临期约定与疑似重复活跃记忆，不要求写权限）。写入服从「确认决定」权限和主人指示。撤回保留历史，日记不会自动恢复已撤回的页面。
- `memory_backend` 默认 `both`。主会话 `recall` 先查本地，合并去重后返回 `hits`。Hindsight 不可用或超时返回本地命中和 `hindsight_unavailable: true`。`living` 的主会话检索和精选读写只用本地库。`hindsight` 的检索沿用旧返回值，关闭本地按需注入。活动会话仍限精选文档。切换不会批量迁移旧文档。
- [活体记忆](../../dsh-dafeiyu/packages/memory/src/living-memory.ts) 使用 `state.sqlite3` 的 `mem_living_*` 表（迁移 `v2` 新增 `mem_living_turn_usage`、`mem_living_reviews` 与 `mem_living_recall_log.turn_key`，并将历史未核对 `fish_inferred` 归入 `pending_verify` 并解除待核对钉住）。正文最多 160 字，来源只存结构化指针。中文 `ownerContext` 模式支持长句内短实体与尾部关键词召回（含 Phase 0 精确正文池、原始汉字短实体与文本/标签统一文档频率）；普通提问不唤起迷糊项，明确追问过去（且非未来提醒）最多唤起 1 条清晰实体或父子层级标签匹配的迷糊项并标明核对来源，沉睡项仅 `deep: true` 可查。模型推断仅允许 `propose` / `proposeIfNovel`（原子校验待核对上限 30 与同对象活跃/待核对 0.65 相似度去重）进入 `pending_verify + #待核对`，不得自钉或直接替代；主人可在面板单事务执行确认、忽略、候选合并或活跃重复项合并（`mergeActive`，校验同对象同类型、禁止直接合并精选文档与正式手账、保留钉住/最大召回次数/标签并集、严格正文幂等与 409 冲突刷新），`maintenanceReport()` 提供纯 0-Token 过期约定/重复活跃记忆/沉睡预警巡检。主会话仅在 `turn/end.reason.kind === "completed"` 且最终非中断答复有效、持久化成功后，按 `(session_id, channel, request_id, mem_id)` 唯一键与行头注入白名单强化规范引用（`记忆#lm_…` / `记忆#diary_YYYY-MM-DD`），忽略代码块与非本轮编号；随后异步触发 `LivingSoul.harvestTurn`（迁移 `v4` 的 `life_harvest_turns` 保证同回合幂等，`auto_harvest_memory` 默认开启），在共享 `life_daily_token_budget` 内以轻量模型（或预算为 0/失败时 0-Token 规则兜底，过滤问句与禁用词）提炼主人明确偏好/教训/约定，严格仅写入 `#待核对`，不打扰卧室姿势。
- [生活节律](../../dsh-dafeiyu/packages/dsh-plugin/src/living-soul.ts) 每 5 分钟本地计算心情与精力，并在 `life_heartbeat_state`（迁移 `v3`）持久化 `bonus / strain / last_at` 供重启平滑半衰与时钟回拨重锚。稳定人格底稿不再随心境反复重写；主人模型回合接纳后静默注入 `<= 80` 字只读现场上下文（`dafeiyu-presence`，含北京时间、卧室天气、心境、距上次交流间隔与本人待办/要紧未读数，`dsh-plugin` 迁移 `v6` 记录 `plugin_owner_activity` 与队列 `prior_owner_at / origin`，首绑继承、换绑隔离）。新建会话与压缩成功时（`compactNow() !== null`）通过 `buildContinuityCapsule()` 注入受限 `dafeiyu-ledger` 与 `<= 600` 字隐藏连续性胶囊（`dafeiyu-continuity`，含非沉睡最近手账、钉住记忆、有效约定与今日台账聚合），并在压缩持锁解锁后用 `pumpAgain` 立即消费入队消息，异常降级时返回 `partial_continuity: true`。零 Token 秒回补齐「今天的安排」匹配并按北京时间渲染截止与健康时间，仅对开放待办标示逾期。北京时间 23:30 后运行中自动写当日一页，也可手动更新。统计量仅含活跃事项数、标题中筛出的中性主题词、完成待办数、房间天气、主要姿势、互动数和气氛。待办完成日期从本次升级起记录，重开后移除。日记最多 120 字。只向配置的统筹模型提供上述聚合量，`life_budget` 按北京日期记账，调用前预留 1024 Token，缺少用量回执时保留预留额。未配置、离线、额度不足时使用本地模板。早晚问候不走微信或 ClawBot。

## 提醒怎么送达

1. 提醒由双层通路协同保障：**模型语义主力通路**在速记阶段按内置或用户自定义自然语言标准（`urgent_rules.model_prompt_hint`）识别真正需要提醒主人的消息，输出经本批原文与引用校验的 `urgent_alerts`，连同跨群冲突、改期取消、旧通知冲突及独立 `priority=high` 紧急待办一并入队，并自动跳过已被快通道提醒过的同源消息避免重复弹窗；**本地 0-Token 快通道**（[urgent-watch.ts](../../dsh-dafeiyu/packages/dsh-plugin/src/urgent-watch.ts)）在每次巡检拉取新增已监控且开启 `allow_urgent_check` 的消息，命中 `@主人`、`@全体成员` 附带行动要求或点名主人时数秒内幂等入队（原始关键词匹配默认关闭、可按需开启，跳过本人消息与闲聊噪声，首次启动自动对齐归档水位不刷屏历史）。[催办](../../dsh-dafeiyu/packages/dsh-plugin/src/reminders.ts)使用 DSH schedule，在本人未完成待办截止前一小时复核，按待办编号和截止时间去重。认领、改期、完成与重开时重新核对。提醒正文使用北京时间，润色丢失准确日期及分钟时回退到模板。
2. [Dispatcher](../../dsh-dafeiyu/packages/dsh-plugin/src/dispatcher.ts)恢复 pending，按事件和版本结算唤醒，并遵守设置中心的通道开关（`desktop`、`soul`、`clawbot`）与北京时间免打扰时段（免打扰期间仍写入大黑板 `notify_desktop_items`，仅暂停 Windows 弹窗）。默认 15 秒未完成润色则用模板。桌面记录、Windows 通知、注入会话及 ClawBot 分别留证。缺绑定或上下文时保留待处理，后续入站只唤醒仍有效版本。
3. [Outbox](../../dsh-dafeiyu/packages/gateway/src/outbox.ts)由网关维护。适配器每 7 秒最多领一单，租约 60 秒。上下文可用时 claim 带 `X-ClawBot-Context-Ready: 1`。结果上报中断先补本地回执。对端不支持 claim 时退避 300 秒，普通主人交互继续。关闭 ClawBot 通知或要紧提醒总开关时，立即将未领取的普通通知（`pending`/`waiting_context`）置为 `expired`，并为在途 `sending` 与可重试/未上报 `unknown` 标记 `clawbot_disabled` 及耗尽重试额度（零重试已耗尽且已上报的历史诊断保持原样），使后续重开后既不会重领也不会因迟到 `waiting_context` 复活，同时保留原租约迟到确定性回执（`platform_accepted`/`failed`）与 `owner-reply:%` 主人问答补答不受影响。
4. 分开查看入队、领取、platform_accepted 和主人已读。未知先核对回执，默认紧急投递最多自动补发一次。连续两次 unknown 后保留 unknown_retry_count=1 和 unknown_retry_exhausted，停止自动领取。`markOwnerRead` 单独登记已读。异常按上下文失效、消息段失败、请求超时、连接失败、频率限制等类别生成固定摘要，列表返回 `last_error_code` 和 `last_error_msg`。这些类别只解释本次调用，不能证明平台已拒收。

## 本地主动脉搏与无工具固定事实通知（DF-036）

- **本地主动性引擎（DF-036A / DF-040）**：[ProactiveEngine](../../dsh-dafeiyu/packages/dsh-plugin/src/proactive.ts)持久化于 `dsh-plugin` 迁移 `v7` 的 `plugin_proactive_cards` 与 `plugin_proactive_sent_keys` 表，**默认关闭（`soul.proactive.enabled: false`）**。开启后按北京时间 5 秒巡检支持晨报（默认 `08:30`）、晚间复盘（默认 `21:30`）与高优待办截止前 4 小时 / 逾期 2 小时跟进，并自动吸收未决跨日冲突与积压会话；跨午夜 60 分钟补发窗口锚定到业务日（`bizDateBj`），具备 `±60` 分钟并入、120 分钟非未来冷却、单卡 4 项截断与键对齐、免打扰时段静音、空日程静默跳过、时钟回拨重锚与零开销关闭快速退出；卡片随台账变化实时重校（已完成/改期项自动失效，部分有效跟进保留原 `card_id`/`created_at` 原地重算，稍后再看不可超过过期时间且醒来仅在开启且非免打扰时生效）。**无工具固定事实开场润色（`polish_enabled`，默认 `true`）**在去重预检通过后共享 `life_daily_token_budget`（预留 256 Token）调用轻量模型生成 6–48 字无数字/无禁用词的熟人开场句并置顶拼接，100% 原样保留下方确定性事实清单，预算为 0 或异常/含数字自动零消耗回落模板。**可选同步微信 ClawBot 推送（`clawbot_enabled`，默认 `false`）**仅在总开关、微信同步开关、要紧提醒 ClawBot 通道与免打扰均满足且存在有效绑定时，在同一事务将 `proactive:<dedup_key>` 入队至 `SqliteOutbox`；收起卡片或关闭 `proactive.enabled` / `proactive.clawbot_enabled` 时立即将待发项置为 `expired` 并将已领租约标为 `clawbot_disabled`，即使后续重开也不会因迟到 `waiting_context` 复活。只读预览（`preview`）保证绝对零副作用，不写库、不调模型、不发微信。
- **无工具固定事实通知派发（DF-036B）**：[Dispatcher](../../dsh-dafeiyu/packages/dsh-plugin/src/dispatcher.ts)移除旧版主会话 `agent.followup` 通道，改为纯无工具口吻选择 + 不可改写固定事实正文；`allowedTonesForEvent()` 以事件白名单约束口吻（如 `urgent_change` 仅允许 `urgent_direct`，`todo_due` 仅允许 `todo_due`/`urgent_direct`），[llm-bridge](../../dsh-dafeiyu/packages/dsh-plugin/src/llm-bridge.ts) 将 `temperature`/`maxTokens` 直接传入 `ctx.llm.prepareCall()`（修复 DSH Desktop `0.2.1-rc.2` `INVALID_PREPARED_CALL`）、对供应商查询/`prepareCall`/`stream` 全链路实行 `raceWithAbort` 15 秒超时回退，并支持 `hostOnly` 防止同名自定义供应商劫持 `soul_wakeup`。同事件同版本通过 `plugin_wakeup_usage.{rendered_body,render_mode}` 单次计费并幂等重放，仅格式化真实催办末尾时间而不改写事项标题中的 ISO 字符串；每批待发原子捕获 `batchBindingVersion`，在落库、回执投递与 `beforeInject` 同步校验通道开关、实时库表标记与换绑版本，杜绝跨主人串投及关闭重开后复活。

## 多模态附件、受控拟稿与语音朗读（DF-041）

- **多模态发图与文本附件**：`dsh-plugin` 迁移 `v8` 为 `plugin_panel_messages` 增设 `attachments_json`、为 `plugin_owner_queue` 增设 `payload_json`。`POST /api/dafeiyu/soul-chat` 支持在消息中附带最多 4 张图片（`PNG/JPEG/WebP`，单张 ≤ 6 MB，经宿主 `ctx.get("attachments").saveImage()` 存为原生 `{ type: "image", attachment }` 块；宿主未启用附件服务时返回 HTTP 503 且不落库）和最多 2 个文本文件（单份 ≤ 32 KB UTF-8，安全界定拼接）。含附件的消息自动跳过本地秒回直达模型回合，并在时间线持久展示附件筹码。
- **受控外发拟稿闭环**：[OutboundDraftStore](../../dsh-dafeiyu/packages/dsh-plugin/src/drafts.ts) 管理 `plugin_outbound_drafts` 与 `/api/dafeiyu/drafts`（`create/update/copy/send_clawbot/discard`）。QQ 与微信聊天草稿严禁自动代发（调用 `send_clawbot` 返回 HTTP 400），仅由主人在界面核对修改后一键「复制正文并标记已复制」留证；绑定主人微信（`platform="clawbot"`）草稿仅在主人界面点击「确认发到绑定微信」时校验当前有效绑定与目标账号/主人一致性，在同一事务以 `event_id="draft:<draft_id>"` 幂等入队 `SqliteOutbox`，并将拟稿、入队、平台接收与主人已读分项展示；两个发送入口都将当前正文 `body` 和所见版本 `expected_updated_at` 随 `send_clawbot` 一次提交。旧调用仍可只传草稿编号。服务端在一个事务内校验版本、账号及收件人，并写入正文和队列。版本过期或无版本却要求改写正文时返回 HTTP 409（`CONFLICT`），界面重新读取草稿，须再次核对确认。已复制的草稿修改正文后回到草稿态并清空复制时间。主动确认的 `draft:%` 投递与 `owner-reply:%` 同样不受被动提醒通道关停误杀，但仍遵循换绑隔离与过期时间。
- **纯软件中文 TTS 语音朗读**：`SoulRuntimeSettings` 新增 `tts_auto_read`（默认 `false` 静音）与 `tts_rate`（`0.7–1.6`，默认 `1.0`），前端复用浏览器原生 `window.speechSynthesis`（优先 `zh-CN` 语音），提供每条大肥鱼回复的「朗读 / 停止朗读」按钮，首次载入不自动播报历史消息。

## 验收

[Soul 升级测试](../../dsh-dafeiyu/packages/dsh-plugin/test/soul-upgrade.test.mjs)覆盖工具、权限、来源、轨迹和队列，并在[独立宿主](../../dsh-dafeiyu/packages/dsh-plugin/test/soul-native.mjs)验证工具注册与调用、立即调度、停止后继续提问及压缩接口。[主动性与通知测试](../../dsh-dafeiyu/packages/dsh-plugin/test/proactive.test.mjs)使用真实调度器、真实 `SqliteOutbox`、真实 `Reminders` 与真实面板路由覆盖 DF-036A 零副作用预览/跨午夜窗口/冲突吸收/动态重校/权限校验及 DF-036B 固定事实白名单/单次计费重放/挂起超时/换绑与关停竞态；[插件兼容测试](../../dsh-dafeiyu/packages/dsh-plugin/test/plugin-state-compat.test.mjs)验证 v1–v8 增量迁移及 v6→v7/v8 升级恢复；[DF-041 多模态与受控拟稿测试](../../dsh-dafeiyu/packages/dsh-plugin/test/df041-multimodal-drafts.test.mjs)验证图片/文本附件校验与原生块传递、缺失附件服务 503 保护、QQ/微信禁代发与绑定微信确认投递及回执读回；[DF-042 Soul 行为评测套件](../../dsh-dafeiyu/scripts/eval-soul.mjs)与[离线评测回归](../../dsh-dafeiyu/packages/dsh-plugin/test/df042-soul-eval.test.mjs)覆盖三层查证、记忆规范引用强化、去客服腔口吻、回合提炼仅落 `#待核对`、0-Token 记忆巡检、主动脉搏防幻觉、受控拟稿禁代发与多模态附件块八项准则（默认 0 费用离线运行，真实付费模型需显式传入 `--mode live --confirm-paid`）。隔离测试交错提交同号面板与微信消息，重开核对回答没有串渠道。T3 检查旧通知冲突，T5 检查六群聚合、真实宿主 schedule 搭配替身投递、忙时排队、超时模板与未知终态。见[会话测试](../../dsh-dafeiyu/packages/dsh-plugin/test/session-dispatch.test.mjs)、[隔离总装](../process/history/wave3-m7-isolated-validation.md)及[历史真机送达](../process/history/t5-live-clawbot-report.md)。
