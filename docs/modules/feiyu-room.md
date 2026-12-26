# 大肥鱼的家

在主 Soul 顶栏点「03 小屋」进入全屏房间。[原生工作台](workbench.md)第八个页签也保留独立入口。内嵌小屋把原来的上下工具栏收进右上角「小屋设置」，可看同步状态、运行快捷按钮、打开手账与热区编辑器、刷新房间、打开独立窗口或导出壁纸。只有内嵌页隐藏原工具栏，独立页和壁纸保持原布局。

在「小屋设置」中编辑自动同步、快捷按钮和自动规则后，点「保存并立即生效」。快捷按钮与自动规则各最多 20 条，时段按北京时间填写，读写沿用 `/api/dafeiyu/feiyu-room/api/behaviors`。状态由同源房间事件和 `/api/dafeiyu/feiyu-room/api/status` 更新。保存中的锁跨抽屉关闭和重开生效。校验拒绝保留输入，网络或回执异常先重新读取配置核对。同一触发条件下按列表顺序采用首条匹配规则，不同任务按运行优先级执行。固定按钮和自定义按钮按各自的标识执行，配置了指令的按钮标明「发送主会话指令」。下文的顶栏和底栏操作指独立页，内嵌页可在设置中找到相应功能。

内嵌页底部点「和大肥鱼聊一句」，输入后显式发送至 `/api/dafeiyu/soul-chat`。请求携带 `source: "room"`。离开小屋停止前端等待，回到原会话先用 `GET /api/dafeiyu/soul-chat?request_id=…` 查回执，未确认时只允许按原编号核对或重试。收到排队回执时继续轮询，最终答复到达后可点「继续深聊」，对话区上方同步显示这条回复，含台账秒回。床头柜可直接打开手账。由设置进入手账、热区编辑或工坊会转移焦点，按 Esc 优先关闭内层。画面与状态错误独立显示，嵌入页只接收同源父页的模式及关闭指令。

房间使用固定 16∶9 视角，内置 13 张本地 WebP 底图（含冷蓝暗灯书桌中性坐姿 `pose-desk-neutral.webp`）与 **29 条真 2K（2560×1440）32fps 通用 VP9 `.webm` 动态素材**（`manifest.js` v3 两层原子动画架构：8 条延续性无缝循环 + 3 条完整短时动作 + 18 条原子切换过渡，合计约 43.53 MiB，含趴床/仰躺举手机随机翻身与 120–270 秒随机伸懒腰编排），经双 `<video>` 交替状态机（`motion-player.js`）在顶层 `#motion` 图层无缝播放。播放器支持 **动态深度 BFS 任意姿势自动多跳切换**（跨房及书桌切模式均经 `desk_neutral` 原子衔接：走动与开关灯/电脑/手账完全解耦）及 **单 `pendingTarget` 防截断保护**（正在播放的过渡跳段与短时动作播完再按最新目标重路由，绝不半路硬切）。顶栏「动态」按钮（及 Wallpaper Engine 右侧「动态角色动画」开关）可随时回退至纯静态 WebP 叠化低占用模式；自定义素材节点及不支持视频的环境自动降级，旧公寓、寻路、菜园、模型和投屏入口均已移除。

## 先试一次

1. 点击床上的大肥鱼，选择摸头、轻戳、投喂、陪玩或哄睡；再次点击床可收起菜单。当她坐在书桌前时，点小床可唤回床上发呆、玩手机或安睡，点书桌抽屉也能直接摸头。开心互动默认持续 5 秒，接着回到躺床待机。睡着后再点床可叫醒，也会低声犯困回应。手动操作优先 90 秒，期间一次性动作仍会按连线走完。
2. 点台灯或「开关台灯」。床上姿势会淡入手绘暖光。书桌姿势自带灯光，关灯以冷色暗幕表现。点窗户依次切换自动、雨夜、晴夜、飘雪和日光。自动模式按北京时间 07:00 至 17:30 前显示日光，其余时间为雨夜。天气动画裁切在两块玻璃内。点右上角声音按钮可开启合成雨声或视频声音，默认静音。
3. 点书桌看今日统计、切换工作节点。点软木板查看或贴留言（支持 `Ctrl+Enter` 快速提交）。左下角床头柜或右上角「手账本」按钮均可打开手账，点「记一页今天的手账」更新当天内容，可前后翻页。床、小蓝鲸和绿植会按 30 秒内的点击次数换台词，最近五句不重复。长按大肥鱼 650 毫秒可摸头。顶栏箭头可折叠底栏。「纯净壁纸窗口」使用 `?mode=wallpaper`，仅保留画面、气泡和声音按钮。
4. 底栏「和她聊聊」与「今日安排播报」会发送至 Soul 主会话。可在「大肥鱼对话」核对记录。需要模型的请求沿用主会话的供应商和预算。留言只贴在房间里。要直接发送，请使用聊天输入框或明确配置主会话指令的按钮或热区。

### 房间里的小变化

- 新归档只查最新行号。递增时手机亮起青蓝光晕，顶栏提示本次运行观察到的新条数，切到手机可清除。它不代表平台已读状态，也不打断工作或安睡。镜头、听觉等只有获得授权并处于活动状态才显示指示。
- 雨夜按心情调整雨量，精力影响水滴速度，保留原天气选择。办公或写手账时关灯会听到一句嘀咕。超过两小时回来且她空闲清醒时会打招呼。软木板三张便签按日期微倾。久闲自语只提统计数量。
- 旧内置主题首次加载补齐缺失的 `desk_study`、可用连线、按钮和规则，默认投喂床头柜更新为手账。保留现有节点、热区位置和自定义动作。自定义主题不会强行插入内置节点。

## 小屋工坊

- **画布流程图**　拖动卡片排布，从右侧圆点拖到另一张卡片即可连线。选中卡片后可修改名称、角色、素材、是否循环、时长、默认灯光和兜底气泡。选中连线可改起终点、标签或删除。点「保存流程」写入整张画布，「跳转预览」会先保存再切换。至少保留一个循环等待节点。要删除被按钮、规则或热区引用的节点，先改掉引用。
- **素材库**　上传有权使用的 MP4、WebM、PNG、JPG、JPEG 或 WebP，单个不超过 24 MiB。上传后回到画布选择素材。自定义图片和视频按完整画面播放，内置卧室的灯光、窗景与天气只对内置节点生效。推荐 16∶9，并使用本机浏览器能解码的编码格式。仍有节点使用的素材会提示节点名。
- **主题包**　导入本地 `.zip` 或 `.fishtheme`，再点「应用主题」。切换会替换当前流程，先保存并导出需要保留的修改。可重新应用「深夜大肥鱼（单间卧室）」恢复内置设置，或删除未使用的导入主题。导出包含当前配置、画布引用的外部素材与封面，内置场景使用相对路径。包内也有按钮、自动规则和热区中设定的文本与指令，分享前请自行核对。
- **偏好设置**　调整主题名、画面叠化（0 至 2000 毫秒，默认 450）、底部气泡和天气，也可进入热区编辑。未保存的编辑随关闭抽屉或切页离开房间丢弃。

点顶栏「编辑热区」后，直接拖动热区移动，拖右下角缩放，在空白处框选新区域。侧栏可切换选中重叠的区域，修改名称和动作，设置目标节点、台词或主会话指令。点「保存热区」立即生效。坐标相对于完整画面，范围为 0 到 1。每个主题最多 30 个节点、60 条连线、24 个热区。

### 快捷按钮与自动规则

在外层「自定义行为（快捷按钮与规则）」可新增、修改和删除，每类最多 20 项。按钮可依次执行节点跳转、互动、气泡和主会话指令。选择「留言」时，台词会写到留言墙。保存后房间自动刷新。自动规则只触发画面与气泡，不发送指令。

| 触发条件 | 默认表现 |
| --- | --- |
| `urgent_notice` | 新要紧提醒时转向主人（空闲时给满 8 秒窗口，同一未读计数与最大 `rowid` 10 分钟内不重复） |
| `device_operating` | 电脑桌面/微信窗口等前台操作信号，直接到书桌工作 |
| `memory_write`、`journal_settle` | 实际写入长期记忆、手账日记或同步精选记忆文档时到书桌写字（只读检索与提议不触发，结束后保留 6 秒脉冲） |
| `soul_busy` | 主会话忙碌时到书桌，显示公开工具名；ClawBot 手机渠道回消息归手机姿势 |
| `phone_activity` | 手机活动或群聊速记/合并（`extractGroupNotes`/`mergeGroupNotes`）运行时趴床看手机，结束后保留 4 秒缓冲 |
| `time_range` | 可新增北京时间时段，含开始、不含结束，支持跨午夜 |
| `quiet_hours` | 设置中的免打扰时段内安睡 |
| `late_idle` | 北京时间 23:30 至 07:00 闲置超过 40 分钟，连续两次判定后入睡（`last_active_at` 持久化，深夜重启保持安睡） |
| `idle` | 无上述活动时回床待机 |

后端通过 [room-activity.ts](../../dsh-dafeiyu/packages/dsh-plugin/src/feiyu-room/room-activity.ts) 的活动登记器 `RoomActivityTracker` 与三级并发仲裁驱动状态切换：第一级为主人前台桌面交互（工作台对话/房间发话/桌面操作，立即突破冷却切书桌）；第二级为当前运行中的同类型任务粘滞（多任务并发时不来回抖动）；第三级按 `work > phone > alert > study` 兜底，并执行跨区 12 秒、书桌切模式 6 秒、同区 4 秒的保护冷却。书桌办公或写手账结束后保留 **12 秒**亮灯收尾防连续追问折返，超时后直接切回床目标（由播放器 BFS 自动连播关灯/收手账 → 0 秒无缝起身回床，不在关灯书桌干坐）。手动操作即时生效（优先 90 秒）。关闭「自动同步大肥鱼状态」可暂停规则。过渡节点、动作节点及不循环的节点只播放一次，到期或收到视频结束回报后走首条出边并补齐目的地规则气泡，缺少出边时返回循环等待节点。未填时长时图片默认 5 秒，视频优先依靠结束回报并在 120 秒后兜底。自动切换优先走只含过渡节点的最短路径，找不到路径时直接叠化。手动跳转直达目标。插件已有后台轮询也会推进已启用的房间。

### 主题兼容与存档

[主题引擎](../../dsh-dafeiyu/packages/dsh-plugin/src/feiyu-room/theme-zip.ts)读写标准 Stored / Deflate ZIP。支持本插件导出的包，也读取 [jiuchai/fish-house](https://github.com/jiuchai/fish-house) 的 `theme.json`、`config.flow.nodes/edges`、`config.library`、`config.settings.crossfade_ms` 和 `videos/` 本地文件。优先按 `media_id` 绑定素材，其次使用节点的 `video`。保留 wait、phone、action 和 transition，both、work、both_done、work_done 映射为工作，完成片段不循环。导入要求有循环等待节点和实际媒体文件。包内最多 200 个条目，解压后合计最多 80 MiB，不接受绝对路径、上级目录和符号链接。未附带第三方视频。深夜单间卧室视觉构图源自 B 站创作者 **暮之鸣**（[`BV1538w6BEc8`](https://www.bilibili.com/video/BV1538w6BEc8)）启发并参考 **樱小路露娜**（[Steam `3787353838`](https://steamcommunity.com/sharedfiles/filedetails/?id=3787353838)）与 [`QWEQ-CELL-DEL/dsh-whale-girl-wallpaper`](https://github.com/QWEQ-CELL-DEL/dsh-whale-girl-wallpaper)，蓝色大肥鱼同人角色遵循 `CC BY-NC-SA 4.0`（原型 **上善无形**、DeepSeek 女仆二创 **ZipZipPipe**），详见[小屋致谢](../../dsh-dafeiyu/packages/dsh-plugin/room-assets/THIRD_PARTY_NOTICES.md)与[全仓第三方声明](../../THIRD_PARTY_NOTICES.md)。

存档位于插件实际 `data_root` 下的 `feiyu-room/`。默认根目录为当前 DSH 配置档的 `dafeiyu/`。

| 文件或目录 | 用途 |
| --- | --- |
| `bedroom-state.json` | 当前和上一节点、进入和到期时间、过渡路径、`last_active_at` 活跃时间、要紧提醒已见计数与 `last_id`、手动优先期、天气与台灯、体力、心情、好感、来访、短气泡、最近 30 条留言和 40 条互动 |
| `flow-config.json` | 当前主题、节点、连线、热区、快捷按钮、自动规则、叠化与气泡设置 |
| `custom-assets/` | 本地上传的自定义素材 |
| `themes/<themeId>/` | 每份导入主题独立存放的配置、素材与封面 |

两份 JSON 均在同目录写临时文件后原子替换。首次启用时若没有新配置，会读取 DF-028 的 `custom-behaviors.json`，保留同步开关和能迁移的按钮、规则。旧书桌、床、客厅沙发分别对应 `desk_work`、`bed_sleep`、`bed_phone`，书桌上的要紧提醒转到 `desk_alert`。跳过菜园和无效项，保留旧文件。原有动作排在前面，按按钮标识和规则触发条件补入写手账、玩手机、开关台灯和五条新规则，每类最多 20 项。旧 `room-state.json` 中的留言、好感和来访随首次初始化读入。已有完整画布保留用户编辑。

## Steam Wallpaper Engine

1. 从工作台点「导出 Wallpaper 壁纸包」。把 ZIP 内容解压到 Wallpaper Engine 安装目录下的 `projects/myprojects/dafeiyu-bedroom/`，确保 `project.json` 在这一层。也可直接复制[本地工程](../../dsh-dafeiyu/wallpaper-engine/dafeiyu-bedroom/project.json)所在目录。开发环境可从 `dsh-dafeiyu` 运行 `.\scripts\install-wallpaper-engine.ps1`，自动发现 Steam 库。也可用 `-TargetDir` 指定 Wallpaper Engine 安装目录、myprojects 或最终工程目录。脚本只复制工程文件，保留其他文件，遇到已发布或同名的其他工程会停止。
2. 在 Wallpaper Engine 中刷新并选中「大肥鱼的深夜卧室 · 实时联动」。右侧属性可切换同步与本机地址、**动态角色动画（2K VP9 `.webm` 开关）**、气泡、状态和计数、时钟、天气、画面适配、桌面互动、雨声及音量。默认静音。点大肥鱼会换台词、飘出爱心并在靠床清醒态即时播放完整的开心欢呼短时动画（安睡时改为轻声犯困与 `Zzz`），点台灯和窗户可本地预览灯光和天气，点床头柜可看 8 秒手账，再点便签、点击画面外侧或按 `Escape` 可提前收起。桌面点击不留焦点框，不回写工作台。
3. 要发布时，在编辑器打开该 Web 工程，核对封面、素材使用权和属性，再选择发布到创意工坊。工程不带创意工坊 ID，只含网页、封面、台词、13 张内置 WebP 与 `motion/` 下 29 条真 2K 32fps VP9 `.webm` 动态素材（v3 两层原子清单，单一真源约 43.53 MiB），不附带用户存档或自定义主题。

桌面每 1.8 秒查询一次默认网关 `http://127.0.0.1:47321`，仅接受 HTTP 的 127.0.0.1 或 localhost 加端口。暂停或页面不可见时停止轮询与动画。壁纸维护 `connecting / online / suspect / offline / disabled` 连接状态机：单次或两次瞬断保持当前姿势不抖动；连续失败 ≥3 次且距上次成功 ≥5 秒（或启动离线、网关关闭联动）进入离线态并全天显示安睡 `bed_sleep`（顶栏提示「待连接 · 大肥鱼正在休息」，本地时钟仅驱动窗外日夜雨景、不打断安睡）；重连或重新启用时重设 `phone_ping_seq` 基线防止误闪。内置图在本地叠化，用户素材按需从网关读取，视频静音循环。

网关另有两条跨域只读路径，允许本机能访问回环的网页读取。可在「设置 → Soul 对话与工具」关闭「Wallpaper Engine 壁纸联动」。关闭后状态返回 `enabled:false`，媒体返回 404。

- `GET /api/wallpaper/state` 由 [wallpaper.ts](../../dsh-dafeiyu/packages/gateway/src/wallpaper.ts) 严格白名单过滤，只返回视觉状态（含 `visual_pose`、`visual_since`、`switch_priority`）、主题及节点标识、计数、感知状态和聚合手账。气泡来自内置姿势台词，状态文案不带手机任务目标、工具参数或回复。手账写入时另存不含标题的本地模板摘要，最多 120 字。旧手账无摘要时显示空页，下一次写手账后可见。联动无需先访问工作台，轻量刷新间隔至少 1.5 秒。没有卧室存档时只推进内存中的画面，已有存档沿用原有同步规则。
- `GET /api/wallpaper/media?file=文件名&theme=主题标识` 支持单段 Range，限 WebP、PNG、JPEG、MP4 和 WebM。自定义素材省略主题标识，内置图可指定 `builtin-bedroom`。分享桌面时请注意当前主题的名称与画面也会显示。

新归档按批次递增 `phone_ping_seq`，首次加载仅记录基线，后续序号增长时闪光。即使两次轮询相隔超过 5.5 秒的亮屏窗口，仍能收到变化。手账与长期记忆写入全程登记 `study` 并在结束后保留 6 秒脉冲，手机任务与群聊速记全程登记 `phone` 并在结束后保留 4 秒缓冲，继续遵循前台优先、手动优先和提醒规则。

## 开发接口与隐私边界

[路由](../../dsh-dafeiyu/packages/dsh-plugin/src/feiyu-room/feiyu-room-routes.ts)沿用 DSH 认证，按 0.2.1-rc.2 的精确路径逐文件注册，不使用通配符和尾部斜杠。`/api/dafeiyu/feiyu-room/room` 以 302 跳转至 `/api/dafeiyu/feiyu-room/room/index.html`。下表接口共用前缀 `/api/dafeiyu/feiyu-room/api/`。

| 方法和路径 | 用途 |
| --- | --- |
| GET `status` | 只读摘要，不创建缺失存档 |
| GET `wallpaper/export` | 下载独立 Web 壁纸工程 `dafeiyu-wallpaper-engine.zip` |
| GET `home/state`、POST `home/act` | 获取进度和状态，执行 visit、pet、poke、feed、play、sleep、wake、lamp、weather、talk、goto、bubble 或 quick |
| POST `flow/ended` | 提交 node_id 与 node_entered_at，避免旧播放回报推进新节点 |
| GET / POST `flow`、`behaviors` | 读写完整配置或单独读写行为。flow 同时返回素材列表 |
| GET `media/list`、POST `media/upload`、`media/delete` | 列表、上传 filename 和 data_base64、按 file 删除 |
| GET `custom-asset?file=…`、`theme-asset?theme=…&file=…` | 支持单段 HTTP Range 的本地媒体读取 |
| GET `themes`、`themes/export`，POST `themes/import`、`themes/apply`、`themes/delete` | 主题列表、二进制 ZIP、上传 filename 和 data_base64、按 theme_id 应用或删除 |
| POST `room/chat` | 通过 SessionBridge.sendPanelMessage 向主会话发送 text，返回原有主会话回执 |

仅主会话可用 `dafeiyu_room_control`。用 `action=status` 读当前节点、角色、候选节点、出边、灯光、天气、心情、好感、气泡、主题和近期互动。用 `action=goto` 或 `move` 加 `node_id` 或 `spot` 跳转，例如 `desk_work`。用 `action=act` 加 `home_action=pet|poke|feed|play|sleep|wake|lamp|weather|talk` 互动。台灯可传 `on`，天气传 `weather=auto|rain|clear|snow|day`，留言传 `text`。用 `action=bubble` 加 `text` 和可选 `ttl_seconds`（2 至 30 秒）显示短气泡。

[房间服务](../../dsh-dafeiyu/packages/dsh-plugin/src/feiyu-room/feiyu-room-service.ts)读取归档最新行号、生活状态、公开工具名、运行中手机任务的简短目标和未读要紧提醒数。活跃事项、我的待办、待审批记忆和积压提醒只投影数量，缓存 15 秒。房间不保存聊天原文、台账标题或手机任务目标。主会话回复截取前 120 字在进程内显示 12 秒，壁纸窗口也能看到。主会话仍按原有机制保存对话。房间不将聊天写入 localStorage，不把互动、留言或聊天自动写入 Hindsight。

[单测](../../dsh-dafeiyu/packages/dsh-plugin/test/feiyu-room.test.mjs)使用合成输入和临时存档。[独立 Edge 回归](../../dsh-dafeiyu/packages/dsh-plugin/test/native-room.mjs)使用隔离宿主。运行 `native.test.mjs` 前将环境变量 `DFY_ROOM_SCREENSHOT` 设为仓外目录，可保存 `bed-rest.png`、`desk-work.png`、`studio-flow.png`、`desk-study.png`、`diary-drawer.png` 和 `settings-living-soul.png`。

[桌面壁纸回归](../../dsh-dafeiyu/packages/dsh-plugin/test/native-wallpaper.mjs)从本地文件打开工程，在首次读房间存档之前检查离线渲染、独立网关和桌面互动。同一截图目录另存 `wallpaper-live-1080p.png` 和 `wallpaper-diary-interact-1080p.png`。
