# M4 实现与验收

`createBrainService` 和 `createProcessingRunner` 从包根导出，使用 v1.0.0 契约。以下数字是提示词优化阶段的历史记录。当前版本见[分波日志](../../../docs/process/logs/2026-12-16.md)。提示词优化在 Windows、DSH Node 24、合成消息、临时 SQLite 库与回环模型替身上验证。工作区 8 个项目通过类型检查和构建，包级测试通过 93/93，其中 M4 为 29/29。接缝验证通过 4 项 Node、17 项 Python 和 QQ、微信、ClawBot 三个回环客户端。隔离端到端 T1～T8 全部通过，T5 另运行 3 项 Python 适配器测试。各命令分开计数，包含重复覆盖的用例。

## 复现

从仓外隔离副本根执行。离线回归使用已安装的工作区依赖和回环模型替身。

```powershell
$helper = 'dsh-dafeiyu/scripts/run-pnpm.ps1'
powershell -NoProfile -ExecutionPolicy Bypass -File $helper -r typecheck
powershell -NoProfile -ExecutionPolicy Bypass -File $helper -r build
powershell -NoProfile -ExecutionPolicy Bypass -File $helper -r test
powershell -NoProfile -ExecutionPolicy Bypass -File $helper run test:seams
powershell -NoProfile -ExecutionPolicy Bypass -File $helper run test:e2e
```

| 验收 | 操作及实测结果 |
| --- | --- |
| M4-AC1 | 真实 SQLite 服务直接运行 `runLedgerContractSuite` 通过。两域同名查询、冲突处理、确认复盘、事务回滚和证据过期均由公开接口断言。 |
| M4-AC2 | 先提交 100 条，再归档到第 5,001 条。固定随机种子在批内第 1,104、1,680、3,984 条历史写入后分别抛出 SQLite 异常。每次关闭并重开归档和状态库，恢复后书签和历史均停在 100。最终书签 5,001，逐一匹配夹具的 5,001 个来源编号，唯一活动的开场为 15:00，末条来源生成一条验收待办。 |
| M4-AC3 | 六群中五个有消息的会话完成处理。茶艺协会五群汇成一场三创下午茶，测绘组另存一场。G3 空群零调用，G6 水群仅一次速记并推进书签。两个竞争的开场时间保留来源，生成一条带模板正文的 pending 通知。预算和海报分别归本人和团队。另测开场早于进场的跨字段冲突。 |
| M4-AC4 | “下午茶”命中两域时返回 `AMBIGUOUS_TARGET` 和两个候选。指定茶艺协会后改为 15:00 并消除开场冲突。导入 10:30 的旧海报后仍为 15:00，仅新增一条 `old_notice_conflict / attention`。也验证了模型返回期间主人拍板，以及复制并重放同一提案。 |
| M4-AC5 | 从完结消息生成待确认复盘，确认前模拟 Hindsight 的 HTTP 请求计数为零。确认后经真实 M3 写入并按号读回。投递遇到 HTTP 503 后重启可恢复。执行半年清理后逐项核对活动、人员、画像、待办数量和字段证据状态，Markdown 随后更新。发布路径暂时不可写时书签已提交，下一次空闲 tick 补刷。 |
| M4-AC6 | 官方 `deepseek-chat` 连续三轮通过六群与同名水群基准。核心冲突、同名分工与四字改期引用均为 3/3，旧通知告警 6/6。回环替身另验证缺活动、错分工、错改期和错误引用的失败指标。[真实模型逐轮报告与预算标定](../../../docs/process/history/m4-ac6-live-benchmark-report.md) |
| Seam-2A | `test/seam-2a.test.mjs` 与 `test/processing.test.mjs` 使用真实 M1、M2、M3、M4、文件模式 SQLite、注入的确定性 LLM 及回环 Hindsight HTTP 替身。在通知已经写入、书签正在更新时使事务失败，验证台账、待办、字段历史、通知和 Markdown dirty 标记一并回滚。重跑后生成一条 pending 通知。 |

## 运行时接缝

- 主循环从 M1 增量流按快照读取。单次速记最多 128 条归档变更。发言人与原话的 JSON 累计超过 8,192 UTF-8 字节前另起一块，单条超长消息完整单发。一次到期领取可连续处理多个块。预算中途耗尽时，只提交已完成的前缀，补充预算后从下一条接续。默认微缓冲为 12 秒，期间新到期的会话可并入同一轮。两个模型槽位分别预占、结算，用量缺失交给 M2 记录估算。
- LLM 可用本批序号或含 `record_id` 的来源对象引用原文。M4 从归档补全命名空间、版本、会话、时间与 OCR 待核对标记。未知、歧义、版本错误或与序号不符的引用使该批重试，书签停留在上次成功处。
- 两个模型槽位均接受纯 JSON、Markdown JSON 围栏及附有说明文字的 JSON 对象。待办截止时间支持带 `Z` 或时区偏移的时间，缺少时区的年月日时分按北京时间解释，统一保存为毫秒 UTC。自然语言或无效日期保留待办，截止时间记为 `null`。离线用例见 `test/processing.test.mjs`。
- 人员按平台、账号及发送者标识关联。导入可传 `RosterPerson[]` JSON，也可用 CSV 列 `person_id,display_name,org_name,is_owner,platform,account_id,external_sender_id,role_title,authority_scope,valid_from,valid_to`。角色授权按主题域、字段或会话以及有效期检查。三类画像各自保留来源。
- 存储中的团队待办为 `team`，公开 `SharedTodo.ownership` 依契约返回 `organization`。待核对 OCR 在字段和历史表中保存 `ocr_unverified`，Markdown 显示该等级，四档 `MatterField.confidence_level` 对外映射为 `tentative`。微信引用保留原有时间语义。
- 同域中规则先匹配标题和明确别名。统筹裁判仅能从本域候选中选择；无法消歧的记录留在会话视图。复合冲突的裁判说明与字段证据分别保存。主人决定与台账提交均使用当前 SQLite 写事务内的字段状态。
- `notify_owner_notifications` 使用 `UNIQUE(event_id, version)`。列 `summary_json` 保存 `{summary, source_refs}`，`fallback_body` 和 `dispatch_status` 独立落库，可供下游派发。M4 的交付终点为持久化的 `pending` 通知。
- `markdown_root/ledger.md` 是 SQLite 的只读投影。发布先写同目录临时文件，再替换目标文件。成功后按代数清除 dirty，期间有新写入会再次渲染。

## 真实模型基准

在当前进程环境设置 `DAFEIYU_BENCH_URL`（完整的兼容 chat completions 端点）、`DAFEIYU_BENCH_API_KEY`、`DAFEIYU_BENCH_GROUP_MODEL`、`DAFEIYU_BENCH_COORD_MODEL`，通过上述脚本执行 `--filter @dafeiyu/brain benchmark`。每轮使用两个全新的临时库分别运行六群夹具和混名夹具。

程序对两个槽位均请求 JSON 对象。逐轮与汇总分别报告速记和统筹的调用数、输入、输出及总 token。每千条消耗按全部夹具的总 token 与总消息数计算。六次夹具均通过且用量完整时，每群推荐日预算取观测到的单群单日最高用量的两倍。缺失用量的指标显示为 `null`。异常摘要包含夹具、轮次、槽位、处理阶段、HTTP 状态、结束原因和错误类别。

每轮、每个槽位及全程分别累加 DeepSeek 的 `prompt_cache_hit_tokens` 和 `prompt_cache_miss_tokens`。`cache_hit_rate` 用命中 token 除以命中与未命中之和，`miss_tokens_per_1000_messages` 用未命中输入除以处理的原文条数再乘 1,000。部分回执缺字段时，对应汇总和依赖它的比率为 `null`。测得零命中且分母为正时显示 0。

`first_round_usage` 覆盖第一轮两套夹具及两个槽位。`group_notes_cache_by_cohort` 单列速记稿，跨夹具和轮次跟踪完全相同的主题域前缀。全程首次请求记为 `first_request`，其他首次出现的前缀记为 `new_prefix`。同前缀首次换到另一群记为 `cross_group`，已见过该群和前缀的请求记为 `same_group`。各组的比率来自供应商计数。供应商可能保有上次运行的缓存，因此首请求也可能命中。

- T2 在主人确认前直接查茶艺协会台账，核对同一活动的 14:00 与 14:30 开场冲突及预算、海报的归属。另一主题域漏提时，`ambiguous` 为 false，已出现的 `core_conflict` 仍可为 true。
- 契约夹具中茶艺小林的名册身份来自微信 G4，海报自领原话来自 QQ G1。brain 基准沿用 M7 的显式绑定，把两个平台身份登记到 `ps_fixture-lin-tea`。T3 要求两名小林各自保留原编号，海报、地图分别对应本人的分工原话。
- 契约夹具在 G6 提供 500 条“周末闲聊 N”。brain 基准保留这 500 条，在中间加入“茶艺协会的「周末茶会」定在哪天？”和“改到周日”。仅当茶艺茶会的 `date` 字段表示该周日，且引用命名空间、记录编号和修订与四字原话一致，`needle_captured` 才为 true。T3 同时要求命中改期、保留主人确认时间和发出旧通知告警。`needle_captured_rate` 以三个碰撞轮次为分母，六群轮次的该指标为 `null`。

## 前缀缓存与输入体积的离线验收

2026-12-09，使用同一份 G6 夹具的 500 条原始闲聊、相同名册与空活动列表，经过 M1 归档，在 M4 调用边界捕获完整用户消息。初始版本为 `0659138`。下表的字节为 UTF-8 实测值。分词估算统一使用本机 Qwen2.5-VL-3B 的 Qwen2 BPE 词表，仅计用户内容。DeepSeek 的实际输入和命中量须从供应商回执取得。[复现用例](test/prompt-cache.test.mjs)

| 同一批 500 条原文 | 改造前 | 改造后 | 降幅 |
| --- | ---: | ---: | ---: |
| 单份完整用户消息，字节 | 117,855 | 22,079 | 81.27% |
| 其中 `records` 数组，字节 | 115,783 | 19,834 | 82.87% |
| 完整用户消息，离线估算 token | 61,443 | 8,416 | 86.30% |
| 其中 `records` 数组，离线估算 token | 60,927 | 7,833 | 87.14% |
| 正式分片的速记调用数 | 11 | 4 | |
| 分片后累计用户输入，字节 | 138,085 | 28,520 | 79.35% |

旧分片总量按捕获的原始输入每 48 条重排本批序号复算。新分片的四次实际离线调用依次覆盖 128、128、128、116 条。每条原话、发言人和本批序号均可读。归档哈希由本机按序号补全。

G1 筹备群和 G2 执行群使用两名茶艺协会成员和两个活动标题。固定系统内容为 288 字节，用户消息从第一个字节到群名值之前的 2,216 字节完全一致，含完整指令、主题域、名册和标题。两群名还共同以“茶艺协会”开头，实测首次差异在用户消息字节偏移 2,228。系统内容和群名前用户前缀分别约为 72 和 572 个本地分词 token。实际可命中的完整 64-token 块还取决于供应商分词、消息封装和缓存状态。

紧凑数组在该样本中约为 2.53 字节/本地 token，速记头部约为 3.8 字节/token。预算分别按 2.5 和 3.8 字节/token 估算，包含系统指令、8 token 封装余量和 256 token 输出余量。单份 500 条诊断输入的新预占为 8,866，旧公式预占为 39,541，M2 收到实际回执后继续按实际总量结算。

## 统一统筹线程

`test/coord-thread.test.mjs` 使用临时 SQLite 和确定性模型，覆盖一批私聊两项活动的一次提取、跨专题分流、同名歧义、关闭黑板和单轮调用兼容。再次打开数据库后，逐条比对历史 user/assistant 文本（含首尾空白），验证第二轮可引用第一轮标题补全地点。另测新专题与主人决定增量、两种阈值换代、手动重置、无效 JSON、提交故障和模型调用期间重置。重置竞争只重做统筹。实际模型缓存命中由供应商回执计量。
