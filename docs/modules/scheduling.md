# 会话发现、调度与预算

所有新会话默认仅归档，关闭提取，不自动调用模型，消耗 0 token。来源决定是否提醒。按平台、接收账号、会话类型和编号区分，用 scope_key 串起策略、水位、预算和别名。

| 首次出现方式 | 写入与提醒 | 验收 |
| --- | --- | --- |
| 通讯录 `syncMetadata` | 新项 archive_only，已知晓，无原文 | 刷新自动名，保留人工名、策略和水位 |
| 实时消息且无已登记策略 | `ensurePolicy` 为群和私聊记录 `discovered_at`，`discovery_acknowledged=0` | 提醒显示「仅归档 · 0 Token」，可点「已知晓」或「开启监控」 |
| 历史会话回填 | 缺失策略按通讯录规则补为仅归档，已知晓 | 重跑不重复，不把旧原文重新送入提取 |

[DF-002](../architecture/adr/005-conversation-discovery.md) 沿用 `tier=archive_only` 和 `allow_extract=0` 表示关闭监控。预登记后再来消息不重复提醒。实时发现后再同步目录不会代主人确认。目录名可取好友备注、昵称或群名，原文回填取最新可用标题或私聊对方名称。既有监控、手动名、自定义档位和垃圾桶状态保留。

「已知晓」只关闭提醒。「开启监控」同时确认提醒，保留预算。原为仅归档时，群默认北京时间每天 21:30，私聊默认 30 分钟。指定档位时按所选设置，重复开启保留现有档位。无旧积压时等下一条消息才启动窗口。见[策略](../../dsh-dafeiyu/packages/scheduler/src/policies.ts)和[批量编辑](../../dsh-dafeiyu/packages/scheduler/src/batch-policies.ts)。

## 从变更到提交

1. 归档变化按全局 seq 交错到达。删除与清理也推进消费游标。[水位同步](../../dsh-dafeiyu/packages/scheduler/src/watermarks.ts)对普通仅归档会话只更新收件，无积压时处理水位同步越过已归档原文，表示跳过提取。有旧积压时保留处理水位和原有待处理序号。开启后只按 `sched_pending_changes` 中的序号读取，避免回放静默期原文。历史回填以消费游标起步，记住领先快照中该会话的上界，不跳过其他会话的积压。
2. 首条待处理消息启动窗口，热聊不顺延。支持 5m、10m、30m、3h、daily、自定义至少 60 秒及 archive_only。空会话不触发。重开恢复中断的领取，新到消息留待下一轮。处理书签、台账与水位同事务提交，别名合并按待处理序号取原文，正在处理时可返回 SESSION_BUSY。
3. 垃圾桶继续归档和补自动名，取消窗口、确认发现、跳过领取与积压提醒。模型返回后复查策略，已关闭的结果丢弃。移出仍仅归档，显式开启后依原水位处理。批量和多专题字段见[工作台](workbench.md)。

## 两本账与提醒

速记和统筹共用会话日预算。普通群预设 15,000，重要群 30,000，支持自定义正整数或 null 无上限，仍逐笔预占、结算。Soul 主动唤醒使用独立全局日预算，默认 30,000。预算暂停时继续归档。`sched_soul_chat_usage` 按原生会话和消息事件序号记录普通问答步骤，快捷查询不计模型步骤。

`sched_token_ledger` 的命中和未命中可空。按北京时间和槽位汇总。完整回执满足 `hit + miss = prompt` 且 `prompt + completion = total`。覆盖率分母为已结算及 unknown_usage 笔数，排除预占中和超时释放。命中率为完整回执的 `Σhit / Σprompt`，分母为零留空，未知和零分开。估算只用于预算。Flash 折算使用项目内 2026-12-09 参考口径，展示离峰和双倍参考，不能据此推断实际账单。至少三笔完整回执且命中率低于 40%，或当天折算达到 0.50 元时触发对应本地提醒。

## 隔离验证与回填

在已构建的隔离副本根通过 `dsh-dafeiyu/scripts/run-pnpm.ps1` 运行 `run test:backfill`。这是[合成回填测试](../../dsh-dafeiyu/tests/conversation-backfill.test.mjs)。需要实际回填已复制的离线 DSH 数据时才用 `exec node scripts/backfill-conversations.mjs --data-root <离线副本>`，读回新增及补名数。核对实时首条、目录先到、别名积压与下一条实时消息，重开后核对 v3 策略、v4 专题与 v5 垃圾桶。见[调度器验收](../../dsh-dafeiyu/packages/scheduler/validation.md)与[发现决策](../architecture/adr/005-conversation-discovery.md)。
