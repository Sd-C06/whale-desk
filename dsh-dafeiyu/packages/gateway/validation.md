# M5 网关与适配器验收

从仓外隔离副本的项目根目录运行以下命令。接缝脚本在系统临时目录创建状态库、归档库、暂存消息、测试凭据与 AstrBot 数据根。HTTP 端口由系统分配。可通过 `QQ_PYTHON`、`WECHAT_PYTHON` 和 `CLAWBOT_PYTHON` 指定已有的解释器。

```powershell
$helper = 'dsh-dafeiyu/scripts/run-pnpm.ps1'
powershell -NoProfile -ExecutionPolicy Bypass -File $helper install --frozen-lockfile --ignore-scripts
powershell -NoProfile -ExecutionPolicy Bypass -File $helper --filter @dafeiyu/gateway... build
powershell -NoProfile -ExecutionPolicy Bypass -File $helper --filter @dafeiyu/gateway typecheck
powershell -NoProfile -ExecutionPolicy Bypass -File $helper --filter @dafeiyu/gateway test
powershell -NoProfile -ExecutionPolicy Bypass -File $helper --filter @dafeiyu/gateway test:seam
```

| 验收 | 操作与核对结果 |
| --- | --- |
| M5-AC1 | 真实 HTTP、真实状态库与两个契约替身验证回环路由和健康协议，现役共 8 POST + 2 GET，目录验证另见下文。两类 Bearer 互用得到 401，绑定不匹配得到 403，会话忙和上游调用失败分别得到 409 和 502。首次归档为 201，重复、OCR 防重和保留期清理后的重投为 200 且引用与首次相同。验证按号回读、并发重投、旧适配器的 Unicode 请求号以及重建网关后从 SQLite 恢复答复。 |
| M5-AC2 | 同一文件库的两个 SQLite 连接验证入队事务回滚、重复入队、无入站领取、租约互斥、租约超时、迟到回执、重复回执、失败终态与已读幂等。有效版本经入站唤醒，过期、被替代和重绑的旧单停止投递。默认连续两次结果不明后保留 `status=unknown`、`unknown_retry_count=1` 和 `last_error_code=unknown_retry_exhausted`，面板可据此标红，后续领取为空。另验禁用补发与已存在通知表的启动顺序。 |
| M5-AC3 | 旧宿主替身对 claim 和 capture-gap 返回 404。ClawBot 静默退避 300 秒，期间正常回复主人，入站唤醒也不突破退避。微信采集器留存无重叠屏幕，归档下一条新消息，并处理观察长断档和断线。回执缺少有效来源编号时保留待传项。 |
| M5-AC4 | 关闭随机回环端口后，WeixinOC 的替身平台在原主人私聊收到“大肥鱼桌面端当前未启动，请打开电脑上的 DSH Desktop 后重试”。本地未将这一轮登记为已答复，可以重试。 |
| Seam-2B | 2026-12-21 隔离运行真实网关和归档，QQ 收件 13 项、微信群采集 14 项、微信兼容 9 项、ClawBot 会话 7 项通过。QQ 群原文及主号富消息、微信群和私聊共 8 份来源，重复提交富消息后来源数不变。微信会话断档和主号账号断档各 1 条，重投主号区间未重复。首次领取通知缺上下文，主人入站更新上下文后第二次经 AstrBot `Context.send_message` 收到替身平台回执。重复回调只启动 1 个主人轮次。 |

## 装配与运行条件

网关将归档和会话请求分别转给注入的 `ArchiveService` 和 `OwnerChatBridge`。[路由总表](../../../docs/architecture/architecture.md)共 8 POST + 2 GET。POST 包括原文、手机通知、断档、会话目录和四条 ClawBot 路由。GET 包括公开的 `/api/health`（保留 bf65-console）与 `/api/sources/:namespace/:id`。绑定、入站缓存及通知队列共用 `gateway_notify` 迁移。重绑在同一事务使旧单失效并清理前一绑定的入站缓存。系统按 `platform_accepted` 记录平台接受，主人已读另写 `notify_owner_read_receipts`。

适配器每 7 秒领取至多 1 条，租约为 60 秒。已绑定主人入站含可用上下文时，下一次 claim 携带 `X-ClawBot-Context-Ready: 1`。这样重复入站或非文字消息也能唤醒待推送通知。结果上报中断时先补传本地回执。微信以相邻扫描相隔 60 秒作为长断档阈值，独立有界队列尽力上报断档，原屏幕待核对记录按原流程保存。

本轮在 Windows 使用本机 DSH Node 24、微信采集虚拟环境和已安装的 AstrBot 4.29.3。接缝中的主人会话采用契约替身，微信 iLink 返回合成回执，OCR 使用合成画面。真实手机送达、主人已读及 DSH 面板颜色留给相应终端验收。

## 手机通知入口

[网关用例](test/gateway.test.mjs)在临时数据库发送一条带未读数的群聊 Webhook，随后按相同接收号、通知键、更新时间和原始内容通过 ADB 格式重投。首次 201，重复 200，同一观察编号。更新毫秒数变化后新增一条。归档变化流仍为空。实际主副号分离见[真机报告](../../../docs/process/history/night2-round2-3-2026-12-22.md)。

## 会话目录入口

网关测试验证 `POST /api/ingest/conversation-metadata` 只接受主人 bearer，整批校验后调用调度钩子。空白名称、其他平台或非法会话类型返回 400，批内已校验项也不写入。M7 T10 在隔离宿主上继续核对工作台策略和原文读回。
