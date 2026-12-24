# 大肥鱼2｜当前开发导航

开工读 [AGENTS](../AGENTS.md) → [STATE](process/STATE.md) → [任务表](process/TASKS.md)。[操作手册](handbook.md)含用户口令、日志格式、协作和收尾流程。只按当前任务选读以下内容。

## 现役模块

跨层调用、网关路由和存储归属以[架构与接口](architecture/architecture.md)为准。长期选择查[决策记录](architecture/adr/README.md)，进度与历史证据查[过程记录](process/README.md)。[差异核对](process/baseline.md)保留第一版与源码的不同之处。

| 目标 | 需求、接口、失败处理和验收 |
| --- | --- |
| 接收 QQ 与微信、识别接收号 | [渠道与窗口控制](modules/channels.md) |
| 核对消息、去重和过期来源 | [原文与留存](modules/archive.md) |
| 区分通讯录和新消息、查看用量 | [发现与调度](modules/scheduling.md) |
| 整理多专题、核实名册与长期记忆 | [速记、统筹和精选记忆](modules/brain-memory.md) |
| 跨端提问、催办和投递 | [主会话与通知](modules/soul-notifications.md) |
| 收件健康、微信 2.0 诊断、筛选、批量修改与垃圾桶 | [原生工作台](modules/workbench.md) |
| 2.5D 动态卧室、小屋工坊、实时多任务姿势与 Steam 桌面壁纸 | [大肥鱼的家](modules/feiyu-room.md) |
| 查看六项状态、启停和登录复查 | [后台服务](modules/services.md) |
| 备用机通知、派发、独占、取消、预览和查日记 | [活动与手机](modules/activities-phone.md) |

## 源码与最小功能验收

| 用户操作或问题 | 先查哪些代码 | 最小功能验收 |
| --- | --- | --- |
| 收到 QQ 或微信，查看断档 | [QQ](../qq-adapter/)、[微信](../wechat-adapter/collector.py) → [gateway](../dsh-dafeiyu/packages/gateway/src/http-server.ts) → [archive](../dsh-dafeiyu/packages/archive/src/store.ts) | 同一合成事件两次仍为同一来源；断档已阅后原审计保留 |
| 调整会话监控、专题和用量 | [scheduler](../dsh-dafeiyu/packages/scheduler/src/policies.ts) → [水位](../dsh-dafeiyu/packages/scheduler/src/watermarks.ts) → [验收](../dsh-dafeiyu/packages/scheduler/validation.md) | 区分通讯录与首条消息，垃圾桶无处理，移出后仍仅归档 |
| 汇总多个群的事项、冲突或名册 | [模型桥](../dsh-dafeiyu/packages/dsh-plugin/src/llm-bridge.ts) ↔ [brain](../dsh-dafeiyu/packages/brain/src/runner.ts)、[统筹](../dsh-dafeiyu/packages/brain/src/coord-thread.ts)、[名册](../dsh-dafeiyu/packages/brain/src/roster.ts) | 改期后仍能回查前后来源；同名人员不凭昵称合并 |
| 精选记忆和回查 | [memory](../dsh-dafeiyu/packages/memory/src/service.ts) → [验收](../dsh-dafeiyu/packages/memory/validation.md) | 分别确认候选、投递、读回、召回和过期来源 |
| 对话、提醒、ClawBot | [适配器](../clawbot-adapter/main.py) ↔ [会话桥](../dsh-dafeiyu/packages/dsh-plugin/src/session-bridge.ts) ↔ [时间线](../dsh-dafeiyu/packages/dsh-plugin/src/soul-timeline.ts) 与 [Outbox](../dsh-dafeiyu/packages/gateway/src/outbox.ts) | 交错消息不串渠道，回执未知不重复发送 |
| 微信系统通知与同号原文 | [独立监听](../phone-adapter/notification_monitor.py) → [回环入站](../dsh-dafeiyu/packages/gateway/src/http-server.ts) → [归档与关联](../dsh-dafeiyu/packages/archive/src/phone-notifications.ts) → [只读面板](../dsh-dafeiyu/packages/dsh-plugin/src/panel-api.ts) | 分号核对零记录、截断待补、已关联与未匹配。监听关闭后仍可看历史 |
| 工作台、手机与活动日记 | [客户端](../dsh-dafeiyu/packages/dsh-plugin/src/client.ts) → [面板 API](../dsh-dafeiyu/packages/dsh-plugin/src/panel-api.ts) → [活动管理](../dsh-dafeiyu/packages/dsh-plugin/src/activity-manager.ts) → [手机](../phone-adapter/README.md) | 用替身验证派发、独占、取消和回报；真机另列 |
| 查看六个服务、移动微信窗口 | [服务管理](../dsh-dafeiyu/packages/dsh-plugin/src/service-supervisor.ts)、[Windows](../dsh-dafeiyu/scripts/windows-services.py)、[控窗](../dsh-dafeiyu/packages/dsh-plugin/src/wechat-window.ts)、[验收](../dsh-dafeiyu/packages/dsh-plugin/validation.md) | 网关只查看，服务与设备状态分列，控窗结果匹配请求 ID |
| 动态卧室 v3、多任务仲裁与桌面壁纸 | [仲裁](../dsh-dafeiyu/packages/dsh-plugin/src/feiyu-room/room-activity.ts) → [房间服务](../dsh-dafeiyu/packages/dsh-plugin/src/feiyu-room/feiyu-room-service.ts) → [播放器](../dsh-dafeiyu/packages/dsh-plugin/room-assets/motion-player.js) 与 [壁纸工程](../dsh-dafeiyu/wallpaper-engine/dafeiyu-bedroom/) | [房间单测](../dsh-dafeiyu/packages/dsh-plugin/test/feiyu-room.test.mjs) 与 [无头壁纸回归](../dsh-dafeiyu/packages/dsh-plugin/test/native-wallpaper.mjs) |
| 数据字段或版本变化 | [contracts](../dsh-dafeiyu/packages/contracts/src/)、[插件迁移](../dsh-dafeiyu/packages/dsh-plugin/src/store.ts)及各包 migrations.ts | 用隔离库读回新旧样例，核实引用及重复事件 |
