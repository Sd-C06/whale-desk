# 大肥鱼2｜DSH Desktop 架构与接口

本文说明现役源码。运行版本、历史实测与待定事项分别查[交接](../process/STATE.md)、[历史索引](../process/history/README.md)和[任务表](../process/TASKS.md)。选型依据见 [ADR](adr/README.md)。

旧 `BF65/` 的历史数据已于 2026-12-19 备份至仓外，仓内目录已移除。Git 历史及 `baseline-pre-slim-2026-12-16` 标签保留源码。网关健康响应中的 `bf65-console` 仅为兼容标识，运行时无需旧目录。

## 从一条消息到主人看到结果

1. [渠道](../modules/channels.md)通过 IPv4 回环把 QQ 或微信文字交给 gateway。archive 提交原文、版本与变化序号，返回稳定来源。目录项只更新调度状态。微信独立 OCR 和 RapidOCR 用同一观察契约与指纹，详见 [ADR-007](adr/007-screen-ocr.md)。
2. scheduler 按会话消费变化，依据策略、到期窗口和预算领取积压。brain 先按块速记，再用多专题提示统筹事项。变更台账、处理水位、统筹问答和通知在状态库事务中提交。崩溃后按持久游标继续。
3. [插件入口](../../dsh-dafeiyu/packages/dsh-plugin/src/index.ts)装配五个业务包。Soul 通过 DSH 工具查台账、按引用核验原话。精选记忆经确认后才走 memory 投递。通知分别跟踪桌面、Windows 与绑定微信。独立活动通过租约占用设备，日记和摘要回到主线。
4. [工作台](../modules/workbench.md)复用 DSH 会话和连接。启动时注册工具与面板、处理待发通知并启动回环监听。卸载停止接单，等在途任务结束后关闭数据库。打开页面不自动启停后台服务。
5. [备用机监听](../../phone-adapter/notification_monitor.py)与 Webhook 走同一回环入站。观察写入归档库的 `phone_notification_observations`，同接收号、唯一原文和修订才有 `observation_source_links`。两种到达顺序都由 [archive](../modules/archive.md)核对。独立观察不进入调度变更流，也不触发模型或记忆写入。

## 七个包与持久化

默认根为 `~/.dsh/profiles/desktop/dafeiyu/`。插件 `data_root` 优先，否则按 DSH_HOME、DSH_PROFILE 定位。安装目录可能联接到工作树，源码、构建输出和已加载版本分开核实。

| 包 | 负责的事实与恢复入口 |
| --- | --- |
| [contracts](../../dsh-dafeiyu/packages/contracts/src/) | 共享类型、校验、StateDb 与按模块迁移。`AdapterHttpContract` 与网关注册路由双向核对 |
| [archive](../modules/archive.md) | `archive.sqlite3` 保存原文、来源、观察时间、去重、断档与清理墓碑。六个 UTC 自然月到期。`search_index.sqlite3` 可重建 |
| [scheduler](../modules/scheduling.md) | `state.sqlite3` 保存策略、目录、别名、积压水位、预算与缓存回执。新会话仅归档，不自动入队。目录和回填已知晓，实时首条保留发现提醒。手动开启后群默认北京时间每日 21:30，私聊默认 30 分钟。保留既有策略 |
| [brain](../modules/brain-memory.md) | 事项、修订、名册、画像、待办、统筹线程和来源。Markdown 可重建。会话可关联多个专题，事项只有一个最终归属 |
| [memory](../../dsh-dafeiyu/packages/memory/validation.md) | 状态库存精选版本、操作与回执。Hindsight 1.1.0 使用 `127.0.0.1:18965`、独立 `pg0://dafeiyu2`、活动 bank `dafeiyu-curated-v1`。新干净库默认 chunks。旧库隔离 |
| [gateway](../../dsh-dafeiyu/packages/gateway/src/outbox.ts) | `createOutboxService` 先应用 gateway_notify 迁移，维护通知表、绑定版本、入站缓存、Outbox 及读回。换绑使旧投递失效并清旧入站缓存 |
| [dsh-plugin](../../dsh-dafeiyu/packages/dsh-plugin/src/store.ts) | 保留 v1–v7 历史迁移（含设置中心、主人活动、排队与主动脉搏），在网关初始化后应用；另于数据根目录维护 `feiyu-room/` 独立存档（`bedroom-state.json`、`flow-config.json`、`custom-assets/`、`themes/`）与 `soul-anchors.json` / `llm-providers.json`。主会话排队可恢复，旧活动 queued/running 重启标 failed 并清租约 |

## 回环网关共 8 POST + 4 GET

[实现](../../dsh-dafeiyu/packages/gateway/src/http-server.ts)默认监听 `127.0.0.1:47321`。显式端口覆盖默认值，0 表示由系统分配，插件启动后读回实际端口。适配器连接地址需与监听一致。

| 方法与路径 | 身份及用途 |
| --- | --- |
| `GET /api/health` | 公开健康响应，保留 `service: "bf65-console"` 协议值、pid、instance |
| `GET /api/sources/:namespace/:id` | 主人凭据，按号返回原文、id、kind、可用显示名及 metadata，缺失返回 404 |
| `GET /api/wallpaper/state` | 回环只读脱敏（受「Wallpaper Engine 壁纸联动」开关控制），由 [wallpaper.ts](../../dsh-dafeiyu/packages/gateway/src/wallpaper.ts) 白名单过滤，仅返回卧室视觉状态、计数、手账摘要与感知指示 |
| `GET /api/wallpaper/media` | 回环只读媒体（支持单段 Range，限内置与自定义安全图片/视频），关闭联动返回 404 |
| `POST /api/ingest/messages` | 主人凭据，首次 201，重复 200，保留来源引用 |
| `POST /api/ingest/phone-notifications` | 主人凭据，ADB 和 Webhook 共用[独立观察](adr/008-phone-notifications.md)，首次 201、重复 200，返回 observation_id、status 和 match_status。旧归档替身未提供写入能力时返回 404 |
| `POST /api/ingest/capture-gap` | 主人凭据，记录采集断档，成功 201 |
| `POST /api/ingest/conversation-metadata` | 主人凭据，整批校验 items 后同步，返回 count。未装配钩子返回 404 |
| `POST /api/clawbot/binding` | ClawBot 凭据，绑定账号与主人，核对版本 |
| `POST /api/clawbot/message` | ClawBot 凭据，核对发送人和绑定，幂等进入主会话 |
| `POST /api/clawbot/outbox/claim` | ClawBot 凭据，按绑定、上下文和租约领单 |
| `POST /api/clawbot/outbox/result` | ClawBot 凭据，回报投递结果，平台接收与主人已读分记 |

`legacyRequestId()` 在 ClawBot 未传 request_id 时，对账号、发送者、消息号按紧凑 ASCII 转义 JSON 生成稳定请求号。[legacy-hash.ts](../../dsh-dafeiyu/packages/contracts/src/legacy-hash.ts)复现原文身份的 Python JSON 字节与 SHA-256，使用平台、接收账号、会话类型、会话号、消息号。两项仍服务于现役重试和去重，不依赖旧进程。

## 面板、部署与本机服务

- [面板路由](../../dsh-dafeiyu/packages/dsh-plugin/src/panel-api.ts)由 DSH 鉴权。`/api/dafeiyu/` 下的 overview、policies、tokens、gaps、roster 和 recall 等查询，与策略、已阅、导入和复盘写入分开。无参数 overview 保留当日汇总，另返回全量待办、事项证据、分模型缓存统计、最近审批回执及微信挂起数。按页传入 scope 可单独读取相应内容。inbox_health 汇总收件状态，policy_stats 与 board_stats 提供计数。台账可选的 listBoardEvidence 在同一事务内批查当前字段和必要历史。[主会话与提醒](../modules/soul-notifications.md)使用 main-session、soul-chat、desktop、outbox。`POST /api/dafeiyu/todo-action` 通过台账更新单条待办后调用提醒同步，详见[工作台](../modules/workbench.md)。
- [微信状态](../../dsh-dafeiyu/packages/dsh-plugin/src/wechat-window.ts)从 `config.status.json` 读取控窗心跳和扫描快照。`GET /api/dafeiyu/wechat-window` 及会话页概览带引擎、置顶、帧差和回溯诊断。最近已归档观察按同一接收号查屏幕原文，独立于进程探测。
- `GET /api/dafeiyu/phone/notifications/status` 由[插件客户端](../../dsh-dafeiyu/packages/dsh-plugin/src/phone-client.ts)带手机凭据查询 IPv4 回环的 `/notifications/status`。`GET /api/dafeiyu/phone/notifications` 只读归档，提供脱敏分号统计、状态筛选与分页。两项都由 DSH 连接鉴权，仅手机页请求。未安装监听服务也能查历史。
- [后台服务](../modules/services.md)仅提供 `GET /api/dafeiyu/services/status`、`POST /api/dafeiyu/services/ensure-started`、`POST /api/dafeiyu/services/stop`。宿主网关只读，其余五项可控。`ServiceSupervisor` 经 service-windows.ts 调 [windows-services.py](../../dsh-dafeiyu/scripts/windows-services.py)。微信采集器使用交互桌面，停止时保留微信客户端。状态查询同时读登录主任务及独立复查的计划任务信息。
- [手机活动](../modules/activities-phone.md)的面板预览为 `GET /api/dafeiyu/phone/preview`，由插件请求手机服务 `GET /preview.jpg`。预览响应头 `X-Captured-At` 透传截图时间，缺失时不推算。服务端口 47325，ADB 离线单独显示。
- [deploy.ps1](../../qq-adapter/deploy.ps1)仅部署 QQ、ClawBot 插件并补缺失配置。微信、手机分别走各自 setup。四份适配配置独立于旧工程，默认取 `%LOCALAPPDATA%\Dafeiyu\credentials` 下的两类凭据。QQ、微信、手机引用 owner.token，ClawBot 引用 clawbot.token。网关读取 owner_bearer_token、clawbot_bearer_token 或对应 DAFEIYU 环境变量。OneBot 连接另行配对。
- [专用记忆服务](../../dsh-dafeiyu/scripts/hindsight-service.py)保留回环 47322 的本地生成路径、离线嵌入和 RRF。该端口不承担渠道回复，服务健康不能证明推理成功。

## 验证和兼容

按[手册](../handbook.md)在仓外构建。`run test:backfill` 验证离线会话回填，实际数据副本命令见[调度器验收](../../dsh-dafeiyu/packages/scheduler/validation.md)。旧工程导入、反向导出与原型探针已退役，复查当时结论用[历史报告](../process/history/README.md)。日常宿主生效、真实模型、真机和平台送达需分别确认。

## 上游开源项目与协议参考

各架构层所复用、协作或参考的上游开源项目与协议如下；完整许可证、修改清单、视觉出处与致谢见根目录 [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md)。

| 架构层 | 关键上游项目 / 协议 / 参考 | 关系类型 |
| --- | --- | --- |
| 宿主与插件微内核 | [`deepseek-ai/deepseek-harness`](https://github.com/deepseek-ai/deepseek-harness)（MIT）、[`cordiverse/cordis`](https://github.com/cordiverse/cordis)（MIT） | 宿主运行时与扩展槽协议 |
| Soul 3D 主界面与丝带光球 | [`sjq148632-ai/vizor-community-ui`](https://github.com/sjq148632-ai/vizor-community-ui)（GPL-3.0-only）、[`shitoudaidi/GDDXX-Jarvis`](https://github.com/shitoudaidi/GDDXX-Jarvis)（GPL-3.0-only）、Three.js / React / esbuild / PostCSS（MIT） | 直接衍生修改与构建依赖 |
| 微信桌面采集与 OCR | [`Luofeng-Cloud/WeChat-AI-AutoReply`](https://github.com/Luofeng-Cloud/WeChat-AI-AutoReply/tree/79f0f3374d4d64f47530d2b0610dcdfd9381a7c6)（固定提交 Apache-2.0）、[`RapidAI/RapidOCR`](https://github.com/RapidAI/RapidOCR)（Apache-2.0）、[`swigger/wechat-ocr`](https://github.com/swigger/wechat-ocr) | 固定提交复用 / 默认引擎 / 外置桥接参考 |
| QQ 与个人微信 ClawBot 中继 | [`AstrBotDevs/AstrBot`](https://github.com/AstrBotDevs/AstrBot)（AGPL-3.0）、[`TomyJan/SnowLuma`](https://github.com/TomyJan/SnowLuma)、[`botuniverse/onebot-11`](https://github.com/botuniverse/onebot-11) | 独立进程回环协作与开放协议 |
| 长期记忆与活鱼感人格 | [`hindsightai/hindsight`](https://github.com/hindsightai/hindsight)（MIT）、**爱干饭的汐**（[`BV1pjCczYEsJ`](https://www.bilibili.com/video/BV1pjCczYEsJ)）、[`dsh-fish-memory`](https://github.com/Yuuyuko-uu/dsh-fish-memory) / [`dsh-tts-bridge`](https://github.com/Yuuyuko-uu/dsh-tts-bridge) / [`see-on-phone`](https://github.com/SAOS-3624/see-on-phone) | 可选外部后端契约与 [ADR-009](adr/009-living-soul-and-tagged-memory.md) 架构参考 |
| 2.5D 动态卧室与小屋工坊 | [`jiuchai/fish-house`](https://github.com/jiuchai/fish-house)（MIT）、**暮之鸣**（[`BV1538w6BEc8`](https://www.bilibili.com/video/BV1538w6BEc8)）、**樱小路露娜**（[Steam `3787353838`](https://steamcommunity.com/sharedfiles/filedetails/?id=3787353838)）、[`QWEQ-CELL-DEL/dsh-whale-girl-wallpaper`](https://github.com/QWEQ-CELL-DEL/dsh-whale-girl-wallpaper)、[`sh2234113/feiyu-room-template`](https://github.com/sh2234113/feiyu-room-template)（早期原型参考）、**上善无形** / **ZipZipPipe**（CC BY-NC-SA 4.0） | 画布/主题格式参考、画面灵感与同人角色署名 |
| 免 Root 备用机与系统通知 | [`microsoft/SoM`](https://github.com/microsoft/SoM)（MIT）、[`senzhk/ADBKeyBoard`](https://github.com/senzhk/ADBKeyBoard)（GPL-2.0）、[`pppscn/SmsForwarder`](https://github.com/pppscn/SmsForwarder)（BSD-2-Clause） | SoM 标注思想参考、输入法与 Webhook 对接 |
