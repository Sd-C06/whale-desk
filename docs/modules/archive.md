# 原文、来源与留存

打开事项的来源，应能回到当时的消息和修订。先核对 `namespace / record_id / revision`，再核对平台、接收账号、会话类型与标识。观察 ID 和平台 ID 分开，未知的平台消息号及发送时间保留 null。OCR 只表示当时看到的文字，需保留观察时间、待核对状态和断档。

## 写入与回读

- [网关](../../dsh-dafeiyu/packages/gateway/src/http-server.ts)把入站事件标准化后交给 [ArchiveService](../../dsh-dafeiyu/packages/archive/src/store.ts)。`archive.sqlite3` 同事务记录原文、来源版本与变更序号。QQ、微信按平台、账号、会话类型、会话号与消息号生成稳定身份。首次 201，重复 200，返回同一引用。
- `rapidocr-screen` 和 `wxocr-screen` 共用指纹，来源名称不参与散列。两者的 observed 消息都标为 `needs_review=true`，未知平台消息号与发送时间为空。去重按会话、发送者和正文指纹比较相邻观察时间，窗口 5 分钟。延迟上传按观察时间比对，窗口外可登记同文新消息。已确认的同屏私聊或群聊中，作者字段与文字均相同的独立气泡从第二个起将 `ocr_occurrence` 序号纳入指纹。重扫同一屏不会重复写入，首条和旧客户端仍用原指纹。跨帧比对的容错文本不参与归档去重。清理后的指纹仍防止旧屏重入，也可能拦截后来完全相同的文字。断档另由 `recordCaptureGap` 记录，按会话与结束时间查找。主号连接断档按账号和观察区间幂等读回。
- 查询按 `[since_iso, until_iso)` 过滤，默认按 occurred_at、record_id 升序。传入 `order: "desc"` 时两列均倒序，cursor 指向上页末条，续页保持原排序方向。精确 `sender_id` 过滤保留，`sender` 可在分页前匹配发言人编号或名字，名册别名限定在已确认的平台、接收账号和发言人编号内。中文二字词 FTS5 提供候选，回原文核对子串、大小写和标点。不适用时按会话及时间索引过滤。`verifyRecordById` 可带前后各 context_window 条有效原文。历史 body_json、revision、删除状态和 legacy_body 在重开及去重时保留。
- `pullChanges(after_seq)` 供[调度器](scheduling.md)续读。`search_index.sqlite3` 可从原文重建，Markdown 由台账重建。查证只回读来源，精选记忆另走[审核与投递](brain-memory.md)。

## 手机通知与 PC 原文

[通知观察](../../dsh-dafeiyu/packages/archive/src/phone-notifications.ts)单独写入 `phone_notification_observations`。系统键、更新时间、原始标题和文字的内容散列仅在同一接收账号内去重。设备、传输方式和重复观察时间不改变首次回执。通知的系统时间和观察时间各自保留，未知平台消息号及发送时间为 null。所有通知独立于 `record_changes`，不会创建会话策略、模型提炼任务或长期记忆。

两路按任意顺序到达都在写入事务内核对。仅检索 `account_id` 与 `receiver_account_ref` 逐字一致的微信屏幕原文。以系统更新时间和 PC 观察时间相差不超过五分钟为限，核对标题、群或私聊类型、群聊作者、唯一会话以及唯一气泡。姓名按 NFC 和首尾空白比较，正文另合并连续空白。截断预览须有完整 150 字前缀，支持按 UTF-16 计数，完整气泡必须更长。

只把确定的来源编号和版本写入 `observation_source_links`。读回有链接为 `linked_full`，其余为 `unmatched`。出现新的歧义即撤销原链接。截断原文始终保留标记，完整内容从来源读取。按归档时间清理通知，任一端删除会级联清理链接。详见 [ADR-008](../architecture/adr/008-phone-notifications.md)。

原有 `phoneNotificationStats(receiver_account_ref?)` 查询总数、已关联数、截断数、待匹配数及最新系统更新时间。`listPhoneNotifications({ receiver_account_ref, limit })` 按系统更新时间倒序读回，默认 25 条。截断和关联可重叠。缺少账号过滤时统计全部。工作台另用摘要查询，避免转发整条通知。

[只读工作台查询](../../dsh-dafeiyu/packages/archive/src/phone-notifications.ts)用 `phoneNotificationAccounts()` 按接收号分组，并在读回时复核原文的账号、版本及删除状态。每个号的总数等于以下三项之和。

| 筛选值 | 条件 |
| --- | --- |
| `linked` | 有同号有效 PC 原文，原预览可能仍带截断标记 |
| `truncated_pending` | 无有效链接，且 `truncated=true` |
| `unmatched` | 无有效链接且未标为截断 |

`pagePhoneNotifications({ receiver_account_ref, status, limit, offset })` 精确匹配本地接收号。一次只读事务内核对筛选总数和当前页，按系统更新时间、行号双降序。默认 10 条，最多 50 条。只取观察编号、时间、来源、预览字数、发送者前缀有无、未读数、截断标志、匹配状态与有效原文引用。面板再替换账号为脱敏代号。概览只按索引查最近通知入库时间及同一 PC 接收号最近已归档的 OCR 观察时间。通知回执和 PC 观察互不替代。

## 六个自然月与恢复

插件重启首个 tick、随后每个 UTC 日期首个 tick 触发清理。按归档时间计算，恰好六个月也到期。`runRetentionPurge` 的 dry_run 可列出引用。实跑清正文和检索词，留墓碑和 purged 变更。附件只清配置根内已失去最后引用的文件。附件删除或 WAL 检查点中断时用同一根重试。

物理清理后由 Runner 在推进持久游标的事务中更新台账和记忆来源状态。两步之间退出时重开继续消费。已有事项、待办、名册、画像与精选记忆可读，来源显示过期。历史迁入与回滚范围见[当时的演练](../process/history/wave3-m7-isolated-validation.md)。

## 隔离验收

用合成原文重复提交、跨账号与群私聊同名、同毫秒多条、OCR 重叠及断档确认分别核对引用。重开后续读 5,001 条变化，重建索引并对照结果，清理后重投仍不能复活。见[归档包](../../dsh-dafeiyu/packages/archive/README.md)、[留存用例](../../dsh-dafeiyu/packages/archive/test/retention.test.mjs)和[跨层用例](../../dsh-dafeiyu/tests/seam-1.test.mjs)。
