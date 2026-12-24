# M6 宿主插件验收

## 工作台六页签回归

[原生面板用例](test/native-client.mjs)与[宿主夹具](test/native-host.mjs)用于回归主要操作。请求号重试另查[会话派发](test/session-dispatch.test.mjs)。实机核对范围见 [Cycle 4B 记录](../../../docs/process/history/cycle-4-2026-12-21.md)。

| 入口 | 操作与验收 |
| --- | --- |
| 服务 | 在 1,280 × 822 视口展开六项，页签仍可见。服务运行数与微信待传、投递未确认和重试耗尽分别核对。 |
| 收件健康 | 在大黑板检查双端连接、微信心跳与画面、断档、模型积压。模拟主号断开，点击主号应聚焦断档。点击微信位置聚焦控窗，点击积压定位具体会话。待核对首项未登记时跳到可见项。 |
| 概览 | 对照完整 GET 与六个 scope 的策略计数和未读断档。非会话页禁止查询全量策略，非大黑板页省略事项证据。已阅减少未读，保留当天新增数。 |
| 会话与采集 | 跨筛选保留已选目标，按接收号区分。移出说明显示仅归档及已有积压的处理方式。按会话、接收号和中文原因核对断档，已阅与恢复分开。 |
| 人员名册 | 无匹配时保留搜索词，清空恢复列表。空库才显示导入说明，待核实身份展示未确认来源。 |
| 手机与活动 | 预览刷新中禁止再次请求，下一帧解码后更新时间。旧帧、缺少时间和刷新失败分别展示。 |
| 活动大黑板 | 检查取消、改期、冲突双方来源及选值。无截止待办可认领、完成、重开，审批确认、入库、撤销依回执显示。 |
| 用量与投递 | DeepSeek 与智谱按完整回执分别核算。默认表格固定首列，展开明细能核对缓存数量。核对平台结果、重试上限、原因码和已读状态。 |
| 大肥鱼对话 | 首次提交后继续输入并提交第二问。确认排队、依次答复、等待结束和单条失败按原编号重试。 |

## 后台服务启停

[服务规格与点击步骤](../../../docs/modules/services.md)列出六行状态、归属、失败重试和登录行为。现役三条接口为 `GET /api/dafeiyu/services/status`、`POST /api/dafeiyu/services/ensure-started`、`POST /api/dafeiyu/services/stop`。默认网关为 47321，配置 0 后按系统分配端口探测。隔离用例的自选固定端口只用于验证覆盖配置。网关只读，批量补起五项，手机连接另报。

### 启动入口与隔离验收

- [桌面入口](../../../打开大肥鱼.cmd) 只打开 DSH Desktop。登录任务接受原有 `-Python` 参数，单独打开微信客户端，再经 `@dafeiyu/dsh-plugin/service-supervisor` 启动配套服务。登录时等待默认网关约 25 秒，超时后仍继续启动。QQ 和 SnowLuma 保留登录快捷方式及延迟补启动。
- 工作台和登录任务通过同一 Windows 管理器启停后台进程。适配器的 PowerShell 兼容入口经 [control-service.ps1](../../scripts/control-service.ps1) 调用该管理器。QQ 插件更新单独运行 [deploy.ps1](../../../qq-adapter/deploy.ps1)。微信和手机的 `run` 仍为前台调试入口。
- 可用 `DSH_DESKTOP_INSTALL` 指定 Desktop 安装目录，`DAFEIYU_SNOWLOMA_DIR` 指定 SnowLuma 目录，`DAFEIYU_QQ_EXE` 和 `DAFEIYU_HINDSIGHT_PYTHON` 分别指定 QQ 和 Hindsight 解释器的可执行文件。微信、手机工作目录可用 `DAFEIYU_WECHAT_DIR`、`DAFEIYU_PHONE_DIR` 统一覆盖。工作台与登录任务应使用同一组目录。
- [启动编排测试](test/service-startup.test.mjs) 对固定端口使用替身，随机端口实际绑定回环网关。Windows 侧用 [独立进程替身](test/startup-fixture.py) 和临时互斥量核对并发、单次拉起与客户端分离，使用 AstrBot 专用 Python 或 `CLAWBOT_PYTHON` 指定的同等环境。

### 既有实测

2026-12-11 的本机读回为 6/6 运行，Windows 已启用当前用户的交互式登录任务。单独对新建的 Hindsight 实例验证了停止、重复停止、重新启动及重复启动；停止后独立 PostgreSQL 的原 PID 退出，启动后读回同一 bank、`chunks` 配置、0 文档。47322 本地生成模型当时未在线，此次验收覆盖记忆服务健康和持久化。微信的交互桌面与优雅退出在临时替身上验证；本次读取了日常采集器的 PID 和心跳。QQ、ClawBot、微信、手机四份日常配置的令牌引用已迁到本机凭据目录，分别用空目录批次、无绑定参数或无动作的路径请求验证了鉴权。

同日从项目根目录通过 `dsh-dafeiyu/scripts/run-pnpm.ps1` 执行 `-r typecheck`、`-r build` 和 `-r test`，三项退出码均为 0。测试汇总 143 项通过，0 失败、0 跳过，其中插件包 34 项。按钮交互在隔离 DSH 与无头 Edge 中实际点击，启停响应由替身提供。

此次改动的实现和验收入口如下。

- [面板与按钮](src/client.ts)、[会话路由](src/panel-api.ts)、[启停队列及结果](src/service-supervisor.ts)、[Windows 与 HTTP 探测](src/service-windows.ts)。
- [白名单与精准启停](../../scripts/windows-services.py)、[独立记忆库入口](../../scripts/hindsight-service.py)、[登录服务启动入口](../../scripts/start-logon-services.mjs)、[登录脚本](../../../qq-adapter/start-at-logon.ps1)、[微信登录入口](../../../wechat-adapter/start.ps1)。
- [启停及路由测试](test/service-supervisor.test.mjs)、[服务身份探测测试](test/service-windows.test.mjs)、[Windows 进程替身](test/service-windows-fixtures.py)、[专用数据库目录和进程核对](test/hindsight-stop-fixture.py)、[宿主鉴权](test/native-host.mjs)、[原生 Edge 点击用例](test/native-client.mjs)。
- [工作台](../../../docs/modules/workbench.md)、[活动与预览](../../../docs/modules/activities-phone.md)、[记忆存储决策](../../../docs/architecture/adr/004-dsh-plugin-architecture.md)。

## 装配与运行条件

现役 [gateway](../gateway/validation.md) 提供 8 POST + 2 GET。先由 createOutboxService 维护 gateway_notify，再应用插件历史迁移。主会话队列继续恢复，活动的历史 queued、running 在重开后标为 failed 并释放租约。见[兼容测试](test/plugin-state-compat.test.mjs)。`run test:backfill` 验证会话回填。下方按日期保留的工具数、测试替身与旧迁移结果只代表当时环境，当前分项见[功能日志](../../../docs/process/logs/2026-12-16.md)。

`@dafeiyu/dsh-plugin` 的 Cordis 入口和 `createDafeiyuPlugin(depsFactory?)` 使用同一份装配代码。默认入口加载 archive、scheduler、memory、brain、gateway 五个包的正式工厂。Gate 2 合入后，这五个包都列为必需的工作区依赖。构建插件及依赖后可直接装配。工厂参数可单独替换时钟或 Windows 弹窗，也保留单测使用的完整工厂注入。DSH 的 `defineTool`、`createUserMessage` 和 `BlockAssembler` 来自本机安装包。

插件使用调度器的正式日预算，并通过已认证的 `GET /api/dafeiyu/overview` 返回 `default_token_limits`。在“群与采集”的“保存策略”中可选普通群 15,000 或重要群 30,000 token/天，默认选中当前额度。保存时仍通过原有 `POST /api/dafeiyu/policy` 写入 `daily_token_limit`。原生宿主用例核对三个预设；Edge 用例显示原有自定义额度 1,100，选中重要群并提交，再从宿主接口读回 30,000。[真实模型标定](../../../docs/process/history/m4-ac6-live-benchmark-report.md)

配置可指定 `data_root`、`gateway_port`、`hindsight_url`、`active_bank`、`legacy_banks` 和 `runner_interval_ms`。两个后台模型各用一组 `{ provider, model }`，键为 `group_notes` 和 `coordination`。网关凭据取自配置 `owner_bearer_token`、`clawbot_bearer_token` 或同义环境变量 `DAFEIYU_OWNER_BEARER_TOKEN`、`DAFEIYU_CLAWBOT_BEARER_TOKEN`。默认回环端口为 47321，显式配置 0 时由系统分配临时端口。测试在临时目录自选空闲端口，只使用合成凭据。

可选配置 `extraction_mode` 取 `"chunks"` 或 `"default"`。省略时，新干净活动 bank 的精选内容按块保留；`"default"` 继承 Hindsight 服务端的抽取设置。隔离宿主用例 T7 核对默认模式的 bank 级覆盖，T8 核对显式继承配置。[初始化规则与实测](../memory/validation.md)

从仓外隔离副本的项目根运行，需 Windows、DSH Desktop（已实测兼容 `0.2.1-rc.2` 与 `0.3.0-rc.5`）和 Edge。可用 `DSH_DESKTOP_INSTALL` 和 `M6_BROWSER` 指定程序位置。使用已提交的工作区锁文件安装，再按依赖顺序构建。

```powershell
$runner = 'dsh-dafeiyu/scripts/run-pnpm.ps1'
powershell -NoProfile -ExecutionPolicy Bypass -File $runner install --frozen-lockfile
powershell -NoProfile -ExecutionPolicy Bypass -File $runner --filter '@dafeiyu/dsh-plugin' typecheck
powershell -NoProfile -ExecutionPolicy Bypass -File $runner --filter '@dafeiyu/dsh-plugin...' build
powershell -NoProfile -ExecutionPolicy Bypass -File $runner --filter '@dafeiyu/dsh-plugin' test
```

## 2026-12-09 隔离验证

测试使用 Desktop 随附的 Node 24.21.0 和 pnpm 11.28.5。原生宿主用 Electron Node 模式启动，两个进程共享临时 profile 下的 SQLite 和 DSH 会话存储。单独配置 HOME、USERPROFILE、APPDATA、DSH_HOME、临时目录和 Edge 用户目录。测试结束后移除该目录。

| 编号 | 入口与实测结果 |
| --- | --- |
| M6-AC1 | `test/native.test.mjs` 在同一 Cordis 根、同一回环端口完成首次激活及 5 次卸载重载。6 代网关每次都能独立重新绑定，0 次 EADDRINUSE。卸载后注册工具消失，旧 runner 计数冻结，6 个 StateDb 句柄均拒绝查询。最后一次卸载先停网关，在途 runner 完成 SQLite 操作后归档和状态库才关闭。 |
| M6-AC2 | 原生 `ctx.tools.get` 读回 6 个工具，分别执行有效和无效参数。同名茶会决策原样返回两条候选；复盘审批、精选文档写入、读回和删除通过。`test/session-dispatch.test.mjs` 直接调用共享 `runOwnerChatBridgeContractSuite`。两个独立路由均经真实 DSH 适配器收到本地 SSE 的 13/5/18 token 与 stop，前后桌面默认模型相同。 |
| M6-AC3 | 第一个宿主将 pending 通知和绑定落盘后退出。第二个宿主冷恢复同一会话，在 3 秒内补发。DSH 消息含事件号与版本，桌面项、Outbox 测试表和 Windows 回调正文一致，soul_wakeup 结算 18 token。另在插件已运行时入库，跨越下一次 5 秒扫描收到通知。20 秒挂起使用 Agent 替身和真实计时器，约 15 秒发模板，空闲后补记一次。事务内故意令 Outbox 抛错，状态和桌面项一起回滚，重放完成；已润色消息按来源读回并复用预算流水。 |
| M6-AC4 | Agent 替身占用 12 秒。两次相同写请求约 5 秒同时得到排队提示，并发的两条台账快问在 500 毫秒内返回。释放后由重建的桥从 SQLite 队列完成一次写请求，并将最终回答放入测试 Outbox。在真实宿主安排截止前 1 小时的定时任务，收到原生 schedule 消息并核对桌面和 Windows 回调。补充测试覆盖到期不足 1 小时、改期、完成、组织待办。普通台账工具的原文计数为 0，主动追问命中指定修订后为 1，记忆库文档数仍为 0。 |
| M6-AC5 | 对真实 `dsh-client-connection` 访问概览，匿名 401，`/connect` 交换 302，带宿主 Cookie 200。验到概览、断档、待审批、三槽位用量与 Outbox，并经写接口创建主题域、修改群策略／别名、提升积压预算、确认决定及导入 CSV／JSON 名册。Edge 加载包的 `./client` 产物，随包渲染器按四个真实槽位声明注册组件，主区按 key，其余按 id。在测试页面渲染注册的主面板，切换到群与采集页后断档显示红色。新建专属主会话可从台账静默恢复。 |

## 2026-12-09 合流记录

本轮包级 typecheck、build 均退出 0，test 通过 7/7。最后一轮启动补发耗时 98 ms，运行中补发耗时 4,791 ms。5 秒忙提示端到端耗时 4,937 ms，15 秒模板降级端到端耗时 14,912 ms。默认时限分别预留 75 ms 和 100 ms 给本地落库及回调；验收断言按完整的 5,000 ms 和 15,000 ms 上限计时。

通知表、绑定、入站缓存和桌面项使用 v3.2 定稿列名。与 M4、M5 共用的表通过 `CREATE TABLE IF NOT EXISTS` 装配，M6 状态表登记在独立迁移名 `dsh-plugin` 下。双端忙时，已接受的写请求保存在 `plugin_owner_queue`；已发过排队提示的请求完成后通过现有 Outbox 投递回复。主会话冷恢复和重放按 DSH 事件来源区分回合。

Windows 回调在数据库事务提交后执行，失败后随扫描重试。如果操作系统已接受弹窗而进程在记录回执前退出，Windows 可能再次显示同一通知。桌面项和 Outbox 由事件号、版本及绑定去重。

本次真实运行覆盖 DSH 宿主、会话、工具注册、调度、HTTP 鉴权、SQLite 和 Edge 客户端。模型使用回环 SSE；M1～M4 使用参考服务或端口替身，M5 使用持久测试 Outbox 与回环测试网关。Windows 原生弹窗可见性、真机 ClawBot、付费模型和 M1～M6 全实装联调留到 Wave 3 的独立验收。本轮未操作日常 profile 或 BF65 日常数据。

## Wave 3 总装入口

后台两个槽位在 DSH 的请求级 `system` 参数传入与 M4 基准相同的固定指令。M7 的本地模型端核对收到的首条系统内容和末尾用户消息。桥接层附带合法的 `prompt_cache_hit_tokens` 与 `prompt_cache_miss_tokens`，宿主的 `cacheReadTokens` 也可提供命中数，零值保留。当宿主回报完整输入且只提供命中数时，缺失的拆分保留为空。Messages / π 的总量等式证实输入已扣除读写缓存时，桥接层还原总输入，并把新写缓存计入未命中输入。[回执用例](test/cache-usage.test.mjs)

主会话、活动工具和认证 Panel API 就绪后，插件完成首轮 pending 补发，再注册处理定时器、开放回环网关。卸载先关闭网关、停止接单，再停定时器，等待处理与通知完成，最后关闭归档、索引和状态库。按归属读取待办使用 `GET /api/dafeiyu/todos?ownership=mine` 或 `ownership=organization`。精选记忆只读检索使用 `GET /api/dafeiyu/recall?q=关键词&limit=10`。复盘确认走既有 `POST /api/dafeiyu/memory-review`。三个接口均由 DSH 连接鉴权。[总装验证](../../../docs/process/history/wave3-m7-isolated-validation.md)

## T9 用量与投递页签

`GET /api/dafeiyu/tokens`（可指定 `biz_date_bj`）与 overview 的 tokens 使用相同汇总。单群速记、统筹、Soul 唤醒、Soul 自由问答按槽位和会话展示预占、结算、实测输入输出、缓存命中和未命中、命中率、完整回执覆盖率及 Flash 参考金额。缺失显示“—”。普通问答的桌面 `user-rpc` 与绑定渠道 `dafeiyu-owner` 可逐步骤入账，快捷查表不触发模型，紧急唤醒由其原预算流水结算。[计量分母及价格](../scheduler/validation.md#t9-缓存回执与历史库)

原生 Desktop 和 Edge 回环用例通过已认证接口读主会话回执、切换账本页签，并保存重要群额度，从宿主读回 30,000。使用上述插件 test 命令可复跑。

## 大肥鱼对话

默认页签为“活动大黑板”。两个主会话入口均调用 `POST /api/dafeiyu/main-session`，成功后在同一插件中打开“大肥鱼对话”。续建会话会把人格和当天台账注入新会话，同时更新已有 ClawBot 绑定。排队期间续建返回 HTTP 409。

`soul_preset` 和 `soul_persona_file` 均为可选非空字符串。宿主拒绝预设时用默认设置创建会话。人格文件支持 BF65 JSON（`core`、`expression`、`preferences`）及 Markdown 或纯文本。JSON 中的 `core.name` 决定显示名，默认名为“大肥鱼 Soul”。插件创建或续建会话时静默注入人格。已存在的会话保留自己的上下文。

| 验收入口 | 可观察结果 |
| --- | --- |
| 在新数据根访问 `GET /api/dafeiyu/soul-chat` | 返回 `session_id: null`、人格显示名、空时间线和零排队数。打开面板不会创建模型回合。接口沿用 DSH 连接鉴权。 |
| `POST /api/dafeiyu/soul-chat` 提交 `{ "text": "我的待办" }` | 返回 `panel-` 开头的请求编号和 `fast_path: true`。快捷问答在 SQLite 重开后仍能读回，T9 模型流水为零。同会话复用请求编号与原文返回同一答复，绑定不同原文返回 400。 |
| 在桌面提交自由问题，再从绑定微信追问 | 两端使用同一个专属会话和同一组台账工具。时间线保留桌面、ClawBot、紧急提醒和台账来源，跳过人格指令。桌面模型回合按实际步骤进入 `sched_soul_chat_usage`，沿用原有 T9 缓存口径。 |
| 模拟会话忙，同时提交同编号的桌面、微信请求 | 两端按来源和会话独立去重，模型回合共用同一把锁。5 秒内未获准执行时，桌面收到 `queued: true`。恢复后按入队顺序执行，桌面从时间线读到最终答复，微信按原 Outbox 规则收取自己的回复。 |
| 从旧版状态库启动 | 插件迁移 v2 保留旧微信队列的顺序、绑定版本和排队回执。桌面原文与回复按 `(session_id, request_id)` 保存在 `plugin_panel_messages`，按请求编号与宿主日志合并。 |
| 隔离 Edge 点击“打开主会话”，快捷发送后从微信发来一条消息 | 输入框和桌面、微信消息在插件内显示。对话页每 4 秒读取一次时间线，离开时停止轮询。Enter 发送、Shift+Enter 换行。再从活动大黑板点击“从台账新建主会话”，可见续建回执与新台账卡片。两条路径调用通用聊天窗口的次数均为 0。 |

从项目根运行完整回归。原生宿主、Edge、SQLite 和回环模型使用隔离 profile、合成身份与临时文件。

```powershell
$runner = 'dsh-dafeiyu/scripts/run-pnpm.ps1'
powershell -NoProfile -ExecutionPolicy Bypass -File $runner -r typecheck
powershell -NoProfile -ExecutionPolicy Bypass -File $runner -r build
powershell -NoProfile -ExecutionPolicy Bypass -File $runner -r test
powershell -NoProfile -ExecutionPolicy Bypass -File $runner run test:e2e
```

本轮类型检查与构建均通过。工作区测试 106/106（含插件 19/19），M7 端到端场景 8/8，零跳过。隔离 Edge 中验证了两个主会话入口、微信消息轮询、快捷发送及键盘提交，并分别检查了 1100 和 430 像素宽面板的时间线与输入区。模型回执来自本地 SSE，微信输入使用合成绑定。

## 会话与采集、用量与投递

原生 Desktop 临时 profile 通过 headless Edge 加载真实插件。DOM 用例保留嵌入式 Soul 对话操作，再验证下列结果。

- 查看两种本地用量提醒，核对回执覆盖、结算与 Flash 费用。
- 在超过 100 个会话的目录中先显示 40 张卡片，再增显至 80 张。筛选 QQ 私聊后，两项新发现均仅归档且无窗口。对甲点「已知晓」，对乙从提醒点「开启监控」。筛选「未监控」只剩甲，从收起的卡片开启后列表清空。读回两项均为 30 分钟、已确认、无积压。
- 选择 5 分钟、每日、自定义，依次检查时间输入框隐藏、显示、隐藏。自定义预算输入最低值为 1000。
- 一次提交新主题域、7 分钟和无上限预算，读回域名称及分钟数，再通过标准预算选择框提交 30000 并从原生 API 核对绑定。

`run test:e2e` 中的 T10 使用真实回环网关、归档和调度器，验证目录预登记、群和私聊实时发现、姓名补全、手动名称保护与自定义档位。新会话仅归档期间待处理序号、模型调用和用量流水均为零。手动开启群监控后，只有下一条消息在北京时间 21:30 送入模拟提取，完成后读回水位。[DF-002 结果](../../../docs/process/logs/2026-12-19.md)

### 2026-12-09 离线结果

在仓库根使用 `powershell -NoProfile -ExecutionPolicy Bypass -File dsh-dafeiyu/scripts/run-pnpm.ps1` 加下列参数。QQ 单测另从仓库根运行 `python -B -X utf8 -m unittest discover -s qq-adapter`。

| 参数或套件 | 实测结果 |
| --- | --- |
| `-r typecheck`、`-r build` | 类型检查、构建通过 |
| `-r test` | 113/113，含原生插件 19/19 与 headless Edge DOM |
| `run test:seams` | Node 4/4，Python 20/20，QQ、微信、ClawBot 三条回环 HTTP 流程通过 |
| `run test:e2e` | 9/9，场景 T5 另执行三项 Python 渠道检查 |
| 旧版迁移演练 | 4/4，覆盖旧库回滚重试、历史游标与别名合并 |
| QQ 适配器独立单测 | 6/6，接缝中的 QQ 六项也运行同一套用例 |

微信接缝的 `WECHAT_PYTHON` 指向由本机 wheel 缓存在临时目录安装的 Python 3.12 环境。OCR 输入为合成画面；QQ 通讯录为 OneBot 替身；模型回执来自本机回环服务。日常实例、真实 QQ 登录和实际付费调用均在此次验收范围之外。

## 批量编辑会话策略（2026-12-09）

隔离 Desktop profile 中，headless Edge 通过宿主 API 执行下列操作。每次提交后从 SQLite 读回整份策略列表，核对选中会话与筛选外会话。

| 用例 | 实测结果 |
| --- | --- |
| 筛选命中 101 项，首屏显示 40 项 | 全选计数为 101，反选归零。逐卡勾选保持卡片收起，清空后批量面板收起。 |
| 选择两个会话，仅将预算改为 23017 | 初始七个选项均为“不修改”，提交按钮禁用。修改后请求仅包含预算字段；两项读回新值，其余策略字段保留，仅更新版本及时间。页面显示“已批量更新 2 个会话”。 |
| 七项同时提交 | 自定义档位显示分钟输入框，切换到每日后显示北京时间。两项读回同一新域、04:15 每日执行、开启监控及无上限预算，紧急提醒和精选记忆均关闭，发现状态为已知。 |
| 任一项无效 | HTTP 返回 400 / `INVALID_ARGUMENT`。前一个有效会话的版本与内容均保持原值，失败请求中创建的主题域一并回滚。另以调度器测试验证同一间隔可用于第一项、却低于第二项自定义档位下限时的回滚。 |

从仓库根运行 `powershell -NoProfile -ExecutionPolicy Bypass -File dsh-dafeiyu/scripts/run-pnpm.ps1`，依次使用 `-r build`、`-r typecheck`、`-r test`。构建与类型检查通过，工作区测试 115/115，含调度器 19/19 和插件 19/19。微信独立用例使用采集器虚拟环境运行 `python -B -X utf8 -m unittest discover -s wechat-adapter`，22/22 通过。所有测试临时目录均位于工作区隔离目录内。

同一启动脚本的 `run test:seams` 通过 Node 4/4、Python 21/21 及三条渠道 HTTP 流程，按原文引用读回三条合成来源。`run test:e2e` 通过 9/9，T5 另执行三项 Python 渠道检查。七项同时提交的最终 DOM 断言另以 `--filter @dafeiyu/dsh-plugin exec node --test test/native.test.mjs` 复跑通过。

## 多专题面板与统筹回执

在隔离 Desktop profile 内，`test/native-host.mjs` 将 user、assistant、user 三条消息通过真实 `prepared.stream` 发往回环提供方，核对角色和正文，验证 13 个输入 token 中命中 8、未命中 5。headless Edge 通过宿主接口保存已有和新建的多个专题，对两条筛选会话执行替换、追加、清空，读回 SQLite 核对选中及未选中的行。用量页从第一代重置后显示第二代。原有主会话、工具、预算和投递用例一同执行。

## 会话与采集 · 垃圾桶

从仓库根运行 `powershell -NoProfile -ExecutionPolicy Bypass -File dsh-dafeiyu/scripts/run-pnpm.ps1 --filter @dafeiyu/dsh-plugin test`。原生宿主使用临时 Desktop profile、合成目录和回环模型。headless Edge 从卡片移入一项，再勾选两项批量移入，核对正常列表隐藏三项。切到「垃圾桶 (3)」，核对标记、平台和类型筛选、搜索、全选和反选。先移出搜索命中的单项，再批量移出剩余两项，核对垃圾桶为空、三张卡片回到正常列表且均可手动开启监控。

原生 HTTP 用例覆盖单个会话键、批量补丁的 trash 和 restore、旧编辑表单回写，以及无效键导致整批回滚。恢复后通过策略接口核对 `trashed_at`、档位和提取开关。

2026-12-10 从项目根通过 `dsh-dafeiyu/scripts/run-pnpm.ps1` 运行 `-r typecheck`、`-r build` 和 `-r test`，工作区通过 128/128，含插件 19/19。API 用例批量移入及恢复 50 个会话。临时数据库、Desktop profile 和 Edge 用户目录均使用工作区内的测试目录。

`run test:seams` 通过 Node 4/4、Python 21/21 及三条渠道回环 HTTP 流程。首次 QQ 接缝因默认 Python 缺少 aiohttp 中止，将 `QQ_PYTHON` 指向已有测试解释器后通过。旧版迁移演练一次与工作区测试的 TypeScript 编译重叠，导入生成文件时失败；工作区测试结束后单独重跑，4/4 通过。

`run test:e2e` 在隔离 Desktop profile 通过 9/9，T5 另执行三项 Python 渠道检查，全部通过。

## 微信窗口控制

在仓库根运行以下命令。微信用例使用合成头像、Win32 替身和临时目录。原生面板用例在隔离 Desktop profile 中启动 headless Edge，由测试进程模拟采集器回执。

```powershell
& "$env:LOCALAPPDATA\Dafeiyu\wechat\venv\Scripts\python.exe" -B -X utf8 -m unittest discover -s wechat-adapter -p "test_*.py"
powershell -NoProfile -ExecutionPolicy Bypass -File dsh-dafeiyu/scripts/run-pnpm.ps1 --filter @dafeiyu/dsh-plugin test
```

| 操作 | 验收结果 |
| --- | --- |
| 缩放、改变边角背景、改变窗口尺寸、头像平移 | 100%、125%、150% 之间仍能匹配；替换成不同图案后拒绝 |
| 以旧配置启动 | 单一已登录主窗口写入新版指纹；双窗口、空画面或登录页不自动绑定 |
| 最小化、离屏激活、关闭到托盘 | 核对恢复方式、冷却期、主屏工作区限制、负坐标客户区裁剪以及回执重启读回 |
| 在顶部切换，进入「会话与采集」依次点击两个按钮并关闭任务栏切换 | Edge 读取实际插件端点。核对四个动作的顺序、状态徽标和复选框回显 |
| 读取缺失、损坏或超时的状态，提交无效或并发指令 | 概览继续可读；接口区分输入无效、控制不可用、回执未知。响应仅投影窗口控制字段 |

真实微信的任务栏行为与持续出帧仍需在实际显示器、微信版本和 DWM 环境下验证。

2026-12-10 从仓库根执行上述微信测试，31/31 通过。通过 `dsh-dafeiyu/scripts/run-pnpm.ps1` 运行 `-r typecheck`、`-r build` 和 `-r test`，工作区 130/130 通过，其中插件 21/21。`run test:seams` 通过 4 项 Node、21 项 Python 和 3 条渠道 HTTP 流程。`run test:e2e` 通过 9 个隔离场景，其中 T5 附带的 3 项 Python 检查也通过。
