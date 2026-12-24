# 独立活动会话与手机

可选的[微信系统通知监听](../../phone-adapter/README.md)独立于活动。适配器查系统通知时不占用活动租约，不唤醒屏幕，不调用 `/observe`。带手机服务凭据访问 `GET /notifications/status`，分开核对监听运行、ADB 成功、入站回执和待传数。读线程退出时关闭输出管道。线程启动失败由创建方回收管道和自有 ADB shell。采样超时后丢弃当前管道，关闭超时也计入异常，下一轮重连，保留去重状态。两次轮询之间的覆盖无法保证找回。绑定的接收号以本机配置为准。

从「收件健康概览」点击「备用机通知」，可跳到「手机与活动」的只读区。先核对监听是否启用，再看独立管道最近一次成功采样、重连、待传与回执。观察总数和最近入库时间取自归档，重启后不会随本次进程计数清零。关闭或无法连接监听时仍可分接收号翻阅历史。通知接口不调用手机观察或唤醒。手机页原有实时画面另走预览请求。

未读计数跳增仅提示可能存在覆盖，不等于漏收条数。已截断的预览只保留约前 150 字，关联成功仍标截断。界面用字数和来源描述单条观察，不显示消息、标题和发送者。副号只与同号 PC 原文关联，[分号规则](archive.md)适用于两种来源。

## 主人如何派活

工作台「手机与活动」可查看连接、唤醒、预览、派发、取消和查日记。也可从 Soul 发起。当前 1+2 混合模式由一个主会话协调，专职活动在独立 DSH Session 执行，共享人格、按需只读召回精选记忆，结论回到主会话。当前活动类型只有 `phone`，同一台手机只允许一个有效租约。

- 主会话使用 `dafeiyu_activity_dispatch`、`dafeiyu_activity_status`、`dafeiyu_activity_diary` 和 `dafeiyu_activity_cancel`。派发需要 activity_type 和 goal，可附 instructions 和 max_steps。
- 活动会话使用 `dafeiyu_phone_observe`、`dafeiyu_phone_apps`、`dafeiyu_phone_act`、`dafeiyu_activity_memory_recall`、`dafeiyu_activity_report`。观察通过 `ctx.attachments.saveImage()` 返回带编号的图像及元素表。关键操作前先观察，优先按 element_id，必要时用 0–1000 归一化坐标。操作审计留在手机服务本地。日记不自动进入长期记忆。

## 面板与执行器

| [工作台 API](../../dsh-dafeiyu/packages/dsh-plugin/src/panel-api.ts) | [手机客户端](../../dsh-dafeiyu/packages/dsh-plugin/src/phone-client.ts)及执行结果 |
| --- | --- |
| `GET /api/dafeiyu/activities` | 汇总手机健康、租约、最近 25 项任务和按日查询的日记（最多 30 条） |
| `POST /api/dafeiyu/activities/dispatch`、`POST /api/dafeiyu/activities/cancel` | 派发返回任务，取消使用 task_id，可附 reason |
| `POST /api/dafeiyu/phone/wake` | 转发手机服务 `POST /wake` |
| `GET /api/dafeiyu/phone/notifications/status` | 手机服务 `GET /notifications/status` 的状态字段，无法读取返回 `monitor: null` |
| `GET /api/dafeiyu/phone/notifications` | 分号统计、脱敏观察摘要、关联状态和页码参数，独立于设备可用性 |
| `GET /api/dafeiyu/phone/preview` | 转发 `GET /preview.jpg`，面板路径无扩展名 |

[手机服务](../../phone-adapter/README.md)默认 `127.0.0.1:47325`，新装默认使用本机 owner.token，插件可用 phone_adapter_token 单独指定匹配的凭据。区分服务未启动、ADB 离线、设备可见与动作完成。服务缺失时从[后台服务](services.md)补起。设备离线时先核实连接，派发前检查失败不会占用租约。

活动内熄屏观察与手机动作 `wake` 都会唤醒屏幕，不更改 USB 常亮设置。面板的独立手动唤醒按钮仍走原 `/wake` 默认参数，会设置插电常亮。只读体验不要使用该按钮。

## 任务、租约和回报

1. [ActivityManager](../../dsh-dafeiyu/packages/dsh-plugin/src/activity-manager.ts)在同一事务清理过期租约、检查 `device:phone`、写入 `plugin_activity_tasks` 和 `plugin_activity_leases`。资源占用返回 SESSION_BUSY。新任务直接 running，租约 session_id 先为 pending，创建独立会话后回填真实 ID。指定 preset 创建失败会尝试默认会话。创建或执行失败记 failed 并释放租约。
2. 租约 30 分钟，每次计步续期，查询租约和再次派发时清过期项。动作默认 25 步，范围 1–80。取消只把 running 改为 cancelled，记录原因和结束时间并释放租约，已有终态保持。已执行的设备动作无法撤回。
3. 报告在同一事务写 completed、释放租约并写 `plugin_activity_diaries`，按北京时间归日，保留标题、摘要和最多 12 条要点。未主动报告且会话正常结束时用最后文字或缺省摘要收尾。普通报告最多等 5 秒注入空闲 Soul，成功才置 `reported_to_soul`。忙碌或主会话缺失时仍可查日记。`urgent=true` 改走有效期 6 小时的 pending 紧急通知，由 [Dispatcher](soul-notifications.md)处理，须另查各渠道回执。
4. 插件 v4 重开把遗留 queued 和 running 标为 failed，补结束时间、清空租约，不重放设备操作。已完成任务、日记与已有通知保留。主会话消息仍可排队，和活动恢复分开。

刷新画面期间禁用重复点击，成功解码后才替换原图。手机适配器在截图返回时记录 UTC 时间，缓存与图像一起更新，`GET /api/dafeiyu/phone/preview?fresh=1` 透传 `X-Captured-At`。面板显示北京时间，超过 15 秒、刷新中或刷新失败时将前一帧标为旧帧，旧适配器缺少时间时显示未知。

观察发出时记录任务编号。设备返回和附件保存后分别核对当前活动会话和运行中任务，取消、结束或已换任务就丢弃迟到结果。已发出的观察可能仍在设备端完成。手机 HTTP 接口写入 JSON 或预览图时若客户端中断、重置或管道已关，仅记录一行断连类型并结束本次响应。

## 已验与待验

- [2026-12-10 历史交接](../process/history/handoff.md)记录华为 nova 7 Pro（JER-AN10，HarmonyOS 4.2.0）单项实测。覆盖 ADB 连接、无头截图、UI 树、540×1170 SoM 标注、点击与按键、鉴权后的 `/device` 及 `/preview.jpg`。当时仍待真实多模态模型连续执行。
- [活动替身](../../dsh-dafeiyu/packages/dsh-plugin/test/activity-phone.test.mjs)和[状态兼容用例](../../dsh-dafeiyu/packages/dsh-plugin/test/plugin-state-compat.test.mjs)覆盖隔离执行与 v3 升级、v4 重开。用任务 ID 对照会话、租约、日记与回报，分别观察资源忙、取消和失败。
- [DF-005 实测](../process/logs/2026-12-21.md)在日常工作台完成只读系统设置任务。独立会话 9 次观察、9 次动作、1 次主动报告，真机已回桌面，活动日记和 Soul 时间线均有记录。另一次活动在运行中取消，两次均释放租约。取消后再次观察和面板预览成功。
