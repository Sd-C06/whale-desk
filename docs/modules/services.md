# 后台服务控制

在 [DSH 工作台](workbench.md)顶部查看运行数。进入页面、展开和刷新只查询。点击「一键检查并启动全部」补起缺项，也可逐行启动、关闭或重试。操作中的行暂时禁用。用行内详情区分进程存在、服务就绪和设备在线。

## 六项状态

运行数只统计服务健康。工作台旁列微信待传、其中待核实数、未获平台确认的投递和重试耗尽数。展开列表为紧凑分栏，超高时在列表内滚动。刷新服务状态同时刷新业务概览。QQ 行通过 qq_ports.main 和 qq_ports.receiver 分别提供已核实进程的 6201 与 6200 连接结果。收件概览复用最近一次服务查询，45 秒后按未知处理。

| id | 运行依据 | 控制范围 |
| --- | --- | --- |
| `gateway` | `GET /api/health` 返回 `service: "bf65-console"`。默认 `127.0.0.1:47321`，显式端口优先。`gateway_port: 0` 时插件读回监听端口，面板每次按实际值探测 | 「核心宿主」，只读，由 Desktop 托管 |
| `astrbot` | `~/.local/bin/astrbot.exe run`、项目工作目录和 6200 监听归属吻合 | QQ 和 ClawBot 共用进程 |
| `qq_onebot` | SnowLuma 进程归属吻合且主号 6201、接收号 6200 均建立连接。缺任一端显示启动中，详情逐端列出未连接，运行数扣一 | 保留桥接 PID 等待重连，QQ 客户端独立 |
| `wechat` | 专用 Python、采集命令和 `config.status.json` 近期心跳 PID 匹配 | 仅采集器，保留 `Weixin.exe` |
| `hindsight` | 专用进程持有 18965，`/health` healthy 且 `/version` 为 1.1.0 | 独立 API 和已核实的专用数据库 |
| `phone_adapter` | 项目进程持有 47325，`/health` 标明服务及 ok | 可选，手机离线时服务仍可在线 |

## 面板契约

[面板 API](../../dsh-dafeiyu/packages/dsh-plugin/src/panel-api.ts)使用 DSH 会话鉴权。渠道 Bearer 凭据单独配置。

| 请求 | 参数 | 读回 |
| --- | --- | --- |
| `GET /api/dafeiyu/services/status` | 无 | 快照，包括登录任务、运行数和六行状态 |
| `POST /api/dafeiyu/services/ensure-started` | 空请求、`{}` 补起五项，或 `{"service_id":"wechat"}` 单项 | 新快照和 `results[]`，每项为 `already_running / started / starting / failed` |
| `POST /api/dafeiyu/services/stop` | 必填 `service_id` | 新快照和 `results[]`，每项为 `already_stopped / stopped / failed` |

快照的 `running_count / total_count` 包含手机服务，`required_count` 为 5，`all_ready` 只看必需项。行内含 id、name、running、controllable、required、pid、endpoint、UTC checked_at、detail 和 status（running、stopped、starting、failed、unconfigured）。专用 API 退出但数据库待收尾时可见 `cleanup_pending`。控制网关、未知 ID、附加命令或路径返回 400。

### 如何判断登录恢复和有效采集

展开「后台服务」查看主任务开关与 `logon_recheck`。Windows 探针通过任务计划程序 COM 接口读取独立任务开关、触发器延迟分钟数、上次运行的 UTC 时间和结果码。仅两项登录任务信息缓存 15 秒，执行启停指令后立即失效。进程归属、端口、心跳和 HTTP 健康均在本次刷新重查，同一轮共用一张父进程表。查不到任务或探测失败显示未知，未运行过时保留空值。结果码 0 只表明上次任务成功退出，当前各项仍看实时探测。主任务关闭时独立复查即使开启也会跳过。

微信服务行分开显示进程状态、采集状态、窗口位置、引擎和最近已入库的观察时间。最小化、接管、接收号失配或扫描过期时不能仅凭运行数判断收件。手机适配器在线也不能证明通知管道在线，继续看[通知监听](activities-phone.md)。ClawBot 与 QQ 共用 AstrBot，六项中的另一项是 QQ / SnowLuma 桥，ClawBot 投递另看平台回执。

## 谁启动进程

1. 工作台与[登录编排](../../dsh-dafeiyu/scripts/start-logon-services.mjs)共用 [ServiceSupervisor](../../dsh-dafeiyu/packages/dsh-plugin/src/service-supervisor.ts) → [service-windows.ts](../../dsh-dafeiyu/packages/dsh-plugin/src/service-windows.ts) → [windows-services.py](../../dsh-dafeiyu/scripts/windows-services.py)。登录脚本从插件包作用域解析正式导出 `./service-supervisor`，完整名为 `@dafeiyu/dsh-plugin/service-supervisor`。兼容 PowerShell 入口经 [control-service.ps1](../../dsh-dafeiyu/scripts/control-service.ps1)复用同一 Python 管理器。部署、前台调试、校准单独进行。
2. 同服务连续同向请求合并，反向请求按序执行。全量与单项共用队列。Windows 命名互斥量和锁内复查防止登录与面板重复拉起。默认复查窗口 10 秒，已有进程但健康未就绪可返回 starting，继续刷新。端口占用、配置缺失或归属不明时看 detail，解除原因后重试。
3. 管理器使用 `%APPDATA%\uv\tools\astrbot\Scripts\python.exe` 核对可执行文件、参数、工作目录、创建时间和监听进程。先请求已核实的进程退出，必要时复核并使用进程句柄，归属不明不停止。微信使用专用解释器和绝对路径的 `collector.py config.json`，在已登录用户的 `WinSta0\Default` 运行。
4. [桌面入口](../../打开大肥鱼.cmd)只打开 Desktop。交互式登录任务 `Dafeiyu-QQ-Logon` 的[脚本](../../qq-adapter/start-at-logon.ps1)兼容旧 `-Python` 参数，核对当前会话、路径和 47321 占用后再开 Desktop，清除继承的 `ELECTRON_RUN_AS_NODE`。另查微信客户端。任务开关未知为 null。
5. 登录编排每轮核实 47321 的宿主标识，独立补起支持离线排队的采集服务、Hindsight 和可选手机服务。AstrBot 就绪后再补起 SnowLuma，45 秒后仍等待连接时复查主号 QQ 快捷方式。每轮最多检查 9 次，间隔 1、2、4、8、15、20、30、30 秒。已有进程等就绪，冲突端口等解除，只启动已确认停止的项。必需项失败后外层隔 5、15 秒再试，最多三轮。最终失败返回 1。网关恢复后由适配器继续交付待传。
6. PowerShell 以 CreateNoWindow 启动 Node 并等退出码。每轮开始、未就绪项、结束、失败类别和重试间隔写入 `%LOCALAPPDATA%\Dafeiyu\service-logs\logon-startup.log`，达到 2 MiB 后下次启动保留上一份 `.1`。登录检查结束后的连接问题另看工作台及[断档记录](channels.md)。
7. 2026-12-22 已为本机登录任务启用错过后补起、失败间隔 2 分钟重试 3 次和 25 分钟执行上限。独立交互任务 `Dafeiyu-QQ-Logon-Recheck` 登录后延迟 5 分钟，用原参数追加 `-Recheck`。主任务禁用时复查退出。两项均用 repair 操作，在管理器同一把服务锁内复查本次 Windows 登录的手动停运标记。明确启动清除标记，重新登录后失效。停 AstrBot 时不补起依赖它的 QQ 桥。最小化时不主动还原微信，心跳在线仍需单看接收号与窗口状态。

## 路径与推理

默认运行目录为 `%LOCALAPPDATA%\Dafeiyu` 下的 qq-astrbot、wechat、phone、hindsight。`DSH_DESKTOP_INSTALL` 覆盖 Desktop 根目录，`DAFEIYU_SNOWLOMA_DIR` 覆盖 SnowLuma 目录，`DAFEIYU_QQ_EXE`、`DAFEIYU_HINDSIGHT_PYTHON` 指定可执行文件。`DAFEIYU_WECHAT_DIR` 和 `DAFEIYU_PHONE_DIR` 覆盖工作目录，工作台、登录和脚本配置要一致。管理器固定使用本机回环的 18965 与 47325。

[hindsight-service.py](../../dsh-dafeiyu/scripts/hindsight-service.py)使用 `pg0://dafeiyu2?listen_addresses=127.0.0.1`，默认活动 bank 为 `dafeiyu-curated-v1`。保留 `http://127.0.0.1:47322/v1` 的 Qwen 生成配置、本地 BGE 嵌入、离线模型缓存和 RRF。47322 仅供本地推理。服务健康、库可重开、模型在线、[写入与召回](brain-memory.md)分别取证。

[2026-12-21 实测](../process/logs/2026-12-21.md)中，Hindsight 1.1.0 冷启动会探测默认 LLM，47322 未监听时重试后告警，API 仍可就绪。专库已覆盖为 `chunks`，写入一条合成文档、读回和按标签召回均成功。默认抽取和 reflect 等生成操作未验，不能据此判断生成模型在线。

## 功能验收

用[启动替身](../../dsh-dafeiyu/packages/dsh-plugin/test/service-startup.test.mjs)核对固定与随机端口、并发和失败恢复。用[面板用例](../../dsh-dafeiyu/packages/dsh-plugin/test/service-supervisor.test.mjs)先补齐再单停手机，确认运行数从六到五再恢复，重复补起返回五个 already_running 且 PID 不变。另验设备离线、行内失败与重试。[DF-004 日常实测](../process/logs/2026-12-20.md)覆盖入口、工作台刷新、六行对照和两项服务启停。微信保留停采，获准恢复采集后再单独核对采集器启停、心跳与客户端存活。首次加载向量模型可先显示启动中。历史实测范围见[插件验收](../../dsh-dafeiyu/packages/dsh-plugin/validation.md)。
