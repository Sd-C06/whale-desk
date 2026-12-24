# M2 调度器验收

宿主用 `createSchedulerService({ state_db, clock, default_token_limits })` 装配调度器。一个运行中的宿主将同一个 `StateDb` 交给调度器和处理循环。首次打开数据库时，调度器重新排入上次中断的领取；同一宿主重复使用该句柄会保留正在处理的批次。

配置主题域后，可将群归入域、设置倒计时或切换到仅归档。领取结果携带当前域及其 `board_enabled`。未分组会话返回 `workspace_group: null`。改名后，导入水位、预占额度、提交书签及治理操作均归到原会话。已有积压的两个名字合并时，处理循环应先结束正在执行的批次；并发编辑会收到可重试的 `SESSION_BUSY`。

归档变更的 `seq` 跨群交错。`sched_pending_changes` 只保存待处理序号、归一化会话键和本机接收时间，供部分提交核对条数和改名合并使用。全局消费位点包含删除与清理事件。监控中的新增与修订进入积压，普通仅归档会话不新增积压。提交书签和业务台账使用调用方提供的同一事务。领取后新增的消息自动保留到下一轮。

速记与统筹共用单群日限额，Soul 唤醒按独立的全局日限额核算。正式预设由包入口导出的 `DEFAULT_TOKEN_LIMITS` 定义。自动发现的群每天 15,000 token；显式群策略通过 `daily_token_limit` 选用重要群的 30,000 token 或自定义额度；Soul 唤醒每天 30,000 token。已有群的额度从数据库读回。宿主可用工厂参数 `default_token_limits` 指定自动发现及全局唤醒的限额。[M4 三轮标定依据](../../../docs/process/history/m4-ac6-live-benchmark-report.md)

结算缺少实际用量时，账本保留 `unknown_usage` 与三个空的实耗字段，汇总的 `settled_tokens` 包含这部分估算扣费。存在实际回执时可用同一 `usage_id` 更新为实耗。

## 命令与结果

从仓外隔离副本根使用仓库随附的 pnpm 启动脚本。以下命令假定工作区依赖已安装。

```powershell
$helper = 'dsh-dafeiyu/scripts/run-pnpm.ps1'
powershell -NoProfile -ExecutionPolicy Bypass -File $helper --filter @dafeiyu/contracts build
powershell -NoProfile -ExecutionPolicy Bypass -File $helper --filter @dafeiyu/scheduler typecheck
powershell -NoProfile -ExecutionPolicy Bypass -File $helper --filter @dafeiyu/scheduler build
powershell -NoProfile -ExecutionPolicy Bypass -File $helper --filter @dafeiyu/scheduler test
```

2026-12-09 在 Windows 使用 DSH Desktop Node 24、pnpm 11、合成归档事件与 `FakeClock` 验证。类型检查、构建、测试均退出 0。首次标定时 10 项测试通过，跳过 0 项。文件重开用例使用临时 `state.sqlite3`。

| 验收 | 实测结果 |
| --- | --- |
| M2-AC1 | 从正式包入口创建服务，直接运行 `@dafeiyu/contracts/testing` 的 `runSchedulerContractSuite` 通过。 |
| M2-AC2 | 首条在 00:00 同步，00:03 追加 50 条；00:04:59.999 领取为空，00:05 仅领取 5 分钟群，00:30 领取 30 分钟群。空群、仅归档群、只开紧急检查的群均为 0 次。清零后休眠。另验北京时间 daily 档与部分提交。 |
| M2-AC3 | 到期前重开文件库，时钟跳至 08:30，领取 1 次。领取后中断并重开，可重放未提交批次。业务台账与处理水位遇异常一同回滚，重试成功。 |
| M2-AC4 | 预占 80% 后重开，11 分钟后只回收 1 次。满额阻止领取，次日北京时间 00:00 恢复。未知用量按估算扣费，迟到的实耗回执可纠正原预算日账目。使用正式默认值时，普通群、重要群和全局 Soul 分别可以预占 15,000、30,000 和 30,000；各追加 1 token 均返回 `BUDGET_EXCEEDED`。 |
| M2-AC5 | 2,000 条无积压告警，2,001 条触发；连续暂停 48 小时触发。加预算恢复领取，快进清空积压并推进水位，仅归档取消倒计时并保留水位。 |
| M2-AC6 | 微信两次改名后归入同一个群与主题域，已有积压及费用合并。社团、学习、项目和未分组会话各自读回对应的黑板设置。 |

本分支交付范围为 scheduler 包。Wave 1 集成时统一更新根锁文件的 workspace importer，再进行真实 M1 与 M2 的 Seam-1 联调。

## T9 缓存回执与历史库

scheduler v2 为 `sched_token_ledger` 保存 `cache_hit_tokens`、`cache_miss_tokens` 两个可空整数，按回执生成可直接查询的 `cache_hit_rate` 与 `coverage_rate`。新发现群预设 15,000 额度，仅归档期间不预占。手动开启时默认北京时间 21:30。v1 历史预算、窗口、预占与已结算余额按原值读回。已有实耗的流水可用同号、相同总量及一致的已知分项补齐缓存拆分。原三槽位的 API 继续返回原字段，已安装的调度器附带以下统计。

- 已结算或标记 `unknown_usage` 的流水进入覆盖率分母。预占中和超期释放的流水不计。完整回执要求 `hit + miss = prompt` 且 `prompt + completion = total`。覆盖率为完整笔数除以上述分母。零笔时为 `null`。
- 输入、输出、命中和未命中分别汇总实际回报的数字。全缺为 `null`，显式零为 0。命中率按完整回执的 `Σhit / Σprompt` 计算，输入为零时留空。人民币列按完整回执用 2026-12-09 Flash 空闲参考价折算，展示的是同量费用。
- `sched_soul_chat_usage` 按原生会话及消息事件序号登记普通主人问答的每个模型步骤。重复事件只记一笔，快问不产生步骤。此表独立于三个受预算约束的槽位。
- 用上方命令执行 scheduler 测试。T9 回归覆盖加权汇总、未知与迟到回执、部分回执补齐、零命中、分母为零、v1 文件迁移及历史预算读回。

## 会话策略 v3

在仓外副本使用上方脚本运行 `--filter @dafeiyu/scheduler test` 与 `run test:backfill`。后者只验证现役会话回填，[旧库导入和回滚](../../../docs/process/history/wave3-m7-isolated-validation.md)仅保留历史证据。

| 操作与条件 | 检查结果 |
| --- | --- |
| 将有外键、别名、待处理行与附加索引的 v2 库升级 | v3 完整保留行和索引。人为制造外键冲突时事务回滚，连接恢复外键检查。 |
| 单独补录归档中缺失的会话 | 历史策略已知晓。重跑不新增，原有积压保留；归档游标落后、历史别名与现有窗口合并时只提取待处理原文。 |
| 实时发现私聊，随后收到署名原文、目录备注和手动改名 | 实时发现和通讯录预登记均仅归档，前者待确认，后者已知晓。自动同步保留手动名称、策略和水位。 |
| 设为自定义 7 分钟，将已熔断会话改为无上限 | 从窗口起点计 420 秒，恢复预占，保留完整结算及缓存回执。 |
| 同一天多个会话累计 3 条完整回执，跨北京时间零点 | 按槽位加权计算；40% 边界不告警，0.50 元边界告警。 |

使用已复制的 DSH 数据单独回填时，从仓库根运行 `powershell -NoProfile -ExecutionPolicy Bypass -File dsh-dafeiyu/scripts/run-pnpm.ps1 exec node scripts/backfill-conversations.mjs --data-root <离线副本>`。返回值为新增会话数和补全名称数。

## v4 专题提示

运行 `-r test` 中的 scheduler 套件。v4 用例从旧主专题字段恢复关联表，验证空提示、重复编号去重、无效专题回滚、别名合并顺序、关库重开及到期计划中的完整专题和兼容首项。原单专题调用、批量事务和预算测试同时执行。

## v5 会话垃圾桶

从仓库根运行 `powershell -NoProfile -ExecutionPolicy Bypass -File dsh-dafeiyu/scripts/run-pnpm.ps1 --filter @dafeiyu/scheduler test`。v4 数据库升级后，原策略保留，`trashed` 为 false，`trashed_at` 为 null。文件库用例将待确认的 QQ 群移入垃圾桶，再追加 2,001 条合成归档变更，刷新目录名并重开数据库。检查原文水位和积压保留、无待执行窗口、无积压提醒、无可领取会话、重复写入保留移入时间。移出后确认时间清空且仍为仅归档，手动开启监控后才产生新窗口。

工作区 brain 恢复用例在首个模型调用过程中将会话移入垃圾桶，验证返回的提取结果被丢弃、后续块未调用模型、处理领取已释放。

2026-12-10 离线运行中，scheduler 套件 22/22 通过。brain 的混合批次用例在统筹结果返回时移除两个会话中的一个，只提交剩余会话并保留移除会话的处理水位。

## DF-002 默认仅归档 · 2026-12-19

[共享契约](../contracts/src/testing/conformance-suites.ts)分别运行于参考实现和 SQLite 调度器。群和私聊的通讯录新项已知晓，实时新项保留首次发现时间并待确认。跨天再收消息仍为零积压、零窗口、零领取。现有 v1 到 v5 迁移保持原样。

[文件库用例](test/scheduler.test.mjs)重开后核对收件、处理水位与待处理序号。仅归档且无旧积压时两条水位一起推进，开启后不补跑。存在旧积压时保留其处理水位，静默期间的新消息不追加到旧批次。自定义档位原窗口不顺延，垃圾桶继续保留既有积压规则。手动开启后私聊 30 分钟、群聊北京时间 21:30 到期前 1 毫秒均领不到，到点各领取一次并提交。[仓外验证](../../../docs/process/logs/2026-12-19.md)
