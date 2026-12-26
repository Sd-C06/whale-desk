# WhaleDesk — AI Agent 一键代部署与全链路配置指南

> **本文档专为 AI Agent（DeepSeek Harness / Claude Code / Codex 等）编写。**
> 当用户把本仓库或离线安装包交给你、请你帮忙部署到他的 **DeepSeek Harness Desktop (DSH)** 时，请严格按下方阶段顺序执行，并跑通每一阶段的验收命令。

---

## 0. 执行红线（Agent 必读）

1. **只走官方文档与脚本入口**：优先调用本仓库自带的 `install.ps1`、`qq-adapter/deploy.ps1`、`install-wallpaper-engine.ps1`，不要手写破坏宿主结构的配置。
2. **保护用户隐私与数据**：
   - 切勿把 API Key、OneBot Token、个人 QQ/微信号、聊天记录写入仓库文件或打印到公共日志。
   - **停止微信采集器时绝不要结束 `Weixin.exe`**。
   - 除非用户明确要求，**不要开启 QQ 群自动回复**（保持 `allow_astrbot_replies: false`，只做静默采集与待办梳理）。
3. **何时向用户提问**：
   - 以下 4 类信息必须向用户确认，不可猜测：
     1. 自动探测不到 `DeepSeek Harness.exe` 时的安装路径；
     2. 速记/统筹/对话要用的大模型 API Key（或直接选用宿主已有模型）；
     3. QQ / 微信扫码登录或手机确认；
     4. 用户想接入哪些可选模块（AstrBot + ClawBot / SnowLuma QQ / PC 微信 OCR / 备用机 / Wallpaper Engine 动态壁纸）。
4. **运行环境要求**：Windows 10 / 11，已安装 **DeepSeek Harness Desktop（已实测兼容 `0.2.1-rc.2` – `0.3.0-rc.5`）**。无需单独安装 Node.js（安装脚本自动复用 DSH 内置 Node 24.x 与 pnpm）。

---

## 1. 全系统端口与目录总览

| 组件 | 端口 / 地址 | 运行目录 / 配置路径 | 作用 | 是否必需 |
| --- | --- | --- | --- | --- |
| **DSH 核心插件网关** | `http://127.0.0.1:47321` | `~/.dsh/profiles/desktop/dafeiyu/` | 台账/归档 SQLite、Soul 主会话、面板 API、壁纸联动接口 | **必需** |
| **本机分离凭据** | — | `%LOCALAPPDATA%\Dafeiyu\credentials\{owner,clawbot}.token` | 网关鉴权（`install.ps1` 自动生成 64 位随机十六进制令牌） | **必需（自动生成）** |
| **AstrBot 专用实例** | `ws://127.0.0.1:6200/ws`（QQ 接收号）<br>`ws://127.0.0.1:6201/ws`（QQ 主号） | `%LOCALAPPDATA%\Dafeiyu\qq-astrbot\` | 托管 QQ 采集插件与个人微信 ClawBot 双向聊天/提醒 | 按需（推荐） |
| **SnowLuma** | 反向连接 `6200` / `6201` | 用户自定义（设环境变量 `DAFEIYU_SNOWLOMA_DIR`） | 将本机 QQ 客户端转为标准 OneBot v11 协议 | 接 QQ 时必需 |
| **微信 PC OCR 采集器** | 调用 `47321` | `%LOCALAPPDATA%\Dafeiyu\wechat\` | 读取 Windows 微信 4.x 窗口入站文字与自动转文字语音 | 接 PC 微信时必需 |
| **免 Root 手机适配器** | `http://127.0.0.1:47325` | `%LOCALAPPDATA%\Dafeiyu\phone\` | ADB + UI 树控制安卓/鸿蒙备用机与系统通知监听 | 可选 |
| **Wallpaper Engine 壁纸** | 轮询 `47321/api/wallpaper/state` | `<Steam>\steamapps\common\wallpaper_engine\projects\myprojects\dafeiyu-bedroom` | 真 2K 32fps 动态深夜卧室桌面壁纸（断网自动安睡） | 可选（强烈推荐） |

---

## 2. 阶段一：一键安装核心插件到 DeepSeek Harness Desktop

### 2.1 判断来源方式并执行安装脚本

- **情况 A（通过 `git clone` 克隆到永久目录，例如 `D:\Apps\whale-desk`）**：
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Mode link -InstallWallpaper -Json
  ```
- **情况 B（用户下载了离线预编译压缩包 `whale-desk-installer.zip` 解压在临时/下载目录）**：
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Mode portable -InstallWallpaper -Json
  ```
  > `-Mode portable` 会将完整预编译程序复制到 `%LOCALAPPDATA%\WhaleDesk\app` 再挂接进 DSH Profile，安装完后原解压目录可安全删除；离线包自带 7 包 `dist/`，无需联网编译，10 秒完成。
- **如自动找不到 DSH Desktop 路径**，附加 `-DshInstall "你的\DSH Desktop\目录"`。
- **想先预览不改动文件**，附加 `-DryRun`。

`install.ps1` 会自动完成：
1. 检测或使用 DSH 内置 Node 24/pnpm 构建 7 个 `@dafeiyu/*` 核心包，并同步 29 条真 2K 动态卧室 `.webm` 素材；
2. 在 `%LOCALAPPDATA%\Dafeiyu\credentials\` 自动生成（或复用已有）`owner.token` 与 `clawbot.token`；
3. 自动备份 `~/.dsh/profiles/desktop/package.json` 和 `cordis.patch.yml`（后缀 `.bak-pre-whaledesk-*`）；
4. 通过 NTFS 目录联接将 7 个包挂入 `~/.dsh/profiles/desktop/node_modules/@dafeiyu/*`，并幂等注册 `@dafeiyu/dsh-plugin` bundle 与网关配置（不会覆盖用户已安装的其他 DSH 插件）。

### 2.2 阶段一验收

1. 提示用户**关闭并重新打开 DeepSeek Harness Desktop**（或双击根目录 `打开大肥鱼.cmd`）。
2. 等待 5–15 秒后执行探活命令：
   ```powershell
   Invoke-RestMethod http://127.0.0.1:47321/api/health
   ```
   **通过标准**：返回 JSON 中包含 `"service": "bf65-console"` 与当前进程 `pid`。
3. 在 DSH Desktop 侧栏点击鲸鱼图标进入大肥鱼沉浸式 Soul 空间（自动播放蓝金启动动画并收起侧栏），确认顶栏呈现 `01 空间 / 02 对话 / 03 小屋` 与右侧本机状态/今日速览，点击 6 枚水母均可经 3D 垂直左轮与双向对称平推原地进入深海玻璃工作区（按 `Ctrl+K` 可全局搜索跳转），且支持 `/today` `/todo` `/health` 0-Token 原生命令；点左上角「← 返回 DSH」切回任何普通工作会话时 100% 还原 DSH 原生界面与侧栏、零样式污染（如需挂载仅对 Soul 生效的扩展插件，可在 `~/.dsh/profiles/desktop/dafeiyu/soul-preset-plugins.json` 中配置）。

---

## 3. 阶段二：配置模型、自定义供应商与主人身份

安装完核心插件后，引导用户在工作台内完成 3 项基础设置（无需手改 YAML）：

1. **模型与自定义供应商**（`设置 → 模型与路由`）：
   - **直接用宿主模型**：下拉选择 DeepSeek Harness 里已配好的供应商与模型，分别指定给「Soul 对话」「群聊速记（`group_notes`）」「跨群统筹（`coordination`）」。
   - **添加自定义 OpenAI 兼容供应商**：点击「新增自定义供应商」，可一键套用 DeepSeek 官方 / 智谱 BigModel / 硅基流动 / OpenRouter / 本地 Ollama 等预设，填入 Base URL 和 API Key（**密钥独立存于 `~/.dsh/profiles/desktop/dafeiyu/llm-providers.json`，不进数据库与仓库**），点击「拉取模型」并点每槽位的「测试连通性」确认返回绿色「连通正常」。
   - *性价比推荐*：速记与统筹用便宜快速的模型（如 `deepseek-chat` / `glm-4.5-flash`），Soul 主对话用你最顺手的强模型。
2. **我是谁（主人身份）**（`设置 → 我是谁（主人身份）`）：
   - 填写常用称呼、群内常用别名、个人 QQ 号和微信标识，点「保存主人身份并同步名册」，系统才能准确分辨“你发的”和“别人 @ 你的”。
3. **Soul 与活体记忆**（`设置 → Soul 对话与工具`）：
   - 记忆引擎默认使用 **本地 SQLite FTS5 活体记忆（`living`）**，零外部数据库依赖即可开箱即用；
   - 按需开启「主动脉搏（晨报/晚间复盘/轻跟进，默认关闭）」「新回复自动语音朗读（默认静音）」「Wallpaper Engine 壁纸联动（默认开启）」。

---

## 4. 阶段三：安装与配置 AstrBot（承载 QQ 采集 + 个人微信 ClawBot）

> **AstrBot 是统一的消息中继底座**：同一个独立实例（`%LOCALAPPDATA%\Dafeiyu\qq-astrbot`）同时运行 `astrbot_plugin_dafeiyu_qq`（收 QQ 消息）和 `astrbot_plugin_dafeiyu_clawbot`（让你直接在个人微信里和 Soul 聊天并接收要紧提醒）。

### 4.1 安装 AstrBot（Windows）

优先使用官方一键脚本（自动通过 `uv` 装好独立 Python 3.12 环境）：
```powershell
irm https://docs.astrbot.app/install.ps1 | iex
```
或已装 `uv` 时直接运行：
```powershell
uv tool install astrbot --python 3.12
```
**验证安装成功**：
```powershell
Test-Path "$env:USERPROFILE\.local\bin\astrbot.exe"
Test-Path "$env:APPDATA\uv\tools\astrbot\Scripts\python.exe"
```
两项均需返回 `True`。

### 4.2 部署 WhaleDesk 的 QQ 与 ClawBot 插件

在项目根目录（若使用 `-Mode portable`，则为 `%LOCALAPPDATA%\WhaleDesk\app`）执行：
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\qq-adapter\deploy.ps1
```
该脚本会自动：
- 将 `qq-adapter` 与 `clawbot-adapter` 安装到 `%LOCALAPPDATA%\Dafeiyu\qq-astrbot\data\plugins\`；
- 自动生成初始化的 `data\cmd_config.json`（默认关闭 AstrBot 内置命令、空 @ 回复、日志降为 WARNING，保证静默采集绝不在群里乱说话）；
- 自动生成两份插件配置文件（自动指向 `install.ps1` 生成的 `owner.token` 和 `clawbot.token`）：
  - `%LOCALAPPDATA%\Dafeiyu\qq-astrbot\data\config\astrbot_plugin_dafeiyu_qq_config.json`
  - `%LOCALAPPDATA%\Dafeiyu\qq-astrbot\data\config\astrbot_plugin_dafeiyu_clawbot_config.json`

### 4.3 绑定个人微信 ClawBot（出门也能在微信跟大肥鱼聊天、收提醒）

> 不接 QQ 只想接个人微信 ClawBot 也可以直接走这步！

1. 确认 DSH Desktop 已运行（`http://127.0.0.1:47321/api/health` 正常）。
2. 运行绑定向导：
   ```powershell
   .\clawbot-adapter\绑定个人微信.cmd
   ```
   （或在终端直接调用：`& "$env:APPDATA\uv\tools\astrbot\Scripts\python.exe" .\clawbot-adapter\bind.py`）
3. 让用户用**本人手机微信**扫描弹出的二维码并确认授权。
4. 绑定成功后，脚本会自动将 `dafeiyu_clawbot`（`type: "weixin_oc"`）写入 `cmd_config.json`，并向本机 `127.0.0.1:47321/api/clawbot/binding` 注册绑定版本。
5. 在 DSH 工作台顶部「后台服务」点击启动 **AstrBot**（或运行 `.\qq-adapter\start.ps1`）。
6. **验收**：用户在手机微信给绑定好的 ClawBot 发一句「你好」，应收到大肥鱼 Soul 回复，且该对话同步出现在 DSH 工作台「大肥鱼对话」中。

---

## 5. 阶段四：安装与配置 SnowLuma（QQ OneBot v11 协议桥）

> **SnowLuma**（开源地址：`https://github.com/TomyJan/SnowLuma`）负责把本机登录的 QQ 桌面端消息通过标准 **OneBot v11 反向 WebSocket** 推送给 AstrBot。支持**单 QQ 号**或**主号 + 接收号双 QQ 号**两种方案。

### 5.1 下载并固定安装 SnowLuma

1. 前往 [TomyJan/SnowLuma Releases](https://github.com/TomyJan/SnowLuma/releases) 下载对应 Windows 完整发行包（自带 Node 运行时）。
2. 解压到一个**不会随便删掉的固定目录**（例如 `D:\QQBot\SnowLuma` 或 `%LOCALAPPDATA%\SnowLuma`）。
3. 将该路径登记为用户环境变量 `DAFEIYU_SNOWLOMA_DIR`，让工作台顶部「后台服务」能自动识别并一键启停 SnowLuma：
   ```powershell
   [Environment]::SetEnvironmentVariable('DAFEIYU_SNOWLOMA_DIR', '你的\SnowLuma\绝对路径', 'User')
   ```
   *(如 QQ 客户端不在默认路径，可顺手登记 `DAFEIYU_QQ_EXE` 指向 `QQ.exe`。建议在 QQ 设置中关闭自动更新以免协议偏移。)*

### 5.2 启动 SnowLuma 并配置反向 WebSocket

1. 进入 SnowLuma 目录双击 `launcher.bat`，根据终端提示打开 WebUI（通常为 `http://127.0.0.1:5099` 或 `3100`）并关联本机已登录的 QQ 账号。
2. 生成 1–2 个随机鉴权 Token（可用 PowerShell 生成）：
   ```powershell
   -join ((1..24) | ForEach-Object { '{0:x2}' -f (Get-Random -Max 256) })
   ```
3. **配置端口 `6200`（必配：接收号 / 单 QQ 模式的主通道）**：
   - **在 SnowLuma WebUI 中**：为该 QQ 账号新增 **OneBot v11 反向 WebSocket 客户端（Reverse WS）**：
     - 连接地址（URL）：`ws://127.0.0.1:6200/ws`
     - 消息上报格式：`array`
     - Access Token：填入 `<RECEIVER_WS_TOKEN>`
     - **重要**：在 SnowLuma 账号配置里将内置状态命令 `statusCommand.enabled` 设为 `false`，避免在群里误触发状态回复。
   - **在 AstrBot 配置文件中**：打开 `%LOCALAPPDATA%\Dafeiyu\qq-astrbot\data\cmd_config.json`，找到 `platform` 里 `id` 为 `"dafeiyu_qq"` 的一项，修改为：
     ```json
     {
       "id": "dafeiyu_qq",
       "type": "aiocqhttp",
       "enable": true,
       "ws_reverse_host": "127.0.0.1",
       "ws_reverse_port": 6200,
       "ws_reverse_token": "<RECEIVER_WS_TOKEN>"
     }
     ```
4. **配置端口 `6201`（可选：双 QQ 号模式下的主号直连通道）**：
   - 如果用户同时挂着一个“主号 QQ”和一个“接收/副号 QQ”：
     - **在 SnowLuma WebUI 中**：为主号 QQ 新增 **OneBot v11 反向 WebSocket 客户端**：
       - 连接地址（URL）：`ws://127.0.0.1:6201/ws`
       - 消息上报格式：`array`
       - 关闭自身消息上报（`reportSelfMessage`: `false`）
       - Access Token：填入 `<MAIN_WS_TOKEN>`
       - 同样关闭 `statusCommand.enabled` (`false`)。
     - **在插件配置文件中**：打开 `%LOCALAPPDATA%\Dafeiyu\qq-astrbot\data\config\astrbot_plugin_dafeiyu_qq_config.json`，填入：
       ```json
       {
         "base_url": "http://127.0.0.1:47321",
         "token_file": "%LOCALAPPDATA%\\Dafeiyu\\credentials\\owner.token",
         "group_ids": [],
         "allow_astrbot_replies": false,
         "main_account_id": "<可选：主号QQ数字>",
         "main_ws_token": "<MAIN_WS_TOKEN>"
       }
       ```

### 5.3 阶段四验收（QQ 全链路通车）

1. 在 DSH 工作台顶部「后台服务」依次启动（或重启）**AstrBot** 与 **QQ OneBot (SnowLuma)**。
2. 在 PowerShell 验证反向 WebSocket 连接已建立：
   ```powershell
   Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 6200,6201 -State Established -ErrorAction SilentlyContinue |
     Select-Object LocalPort, RemotePort, State, OwningProcess
   ```
3. 打开工作台「会话与采集」：
   - 5 秒内可同步通讯录群聊/好友目录（默认**仅归档 · 0 Token**，不会乱扣费）；
   - 新消息到达时会进入「待处理新发现」，用户按需点「开启监控」并选档位（5m / 30m / 每日 21:30）或「扔进垃圾桶」。

---

## 6. 阶段五：可选模块配置

### 6.1 Steam Wallpaper Engine 真 2K 动态深夜卧室壁纸

1. 执行安装脚本（自动扫描 Steam 库目录，也可加 `-TargetDir "你的\wallpaper_engine"`）：
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\dsh-dafeiyu\scripts\install-wallpaper-engine.ps1
   ```
2. 打开 Steam Wallpaper Engine → 「已安装」→ 选用 **「大肥鱼的深夜卧室 · 实时联动」**。
3. 无需保持 DSH 房间页签打开，桌面壁纸会自动轮询 `http://127.0.0.1:47321/api/wallpaper/state`；DSH 关闭时自动进入柔和安睡模式。

### 6.2 Windows 微信 PC 4.x 文字/语音采集器（`wechat-adapter`）

1. 引导用户在 Windows 微信 4.x 打开设置并确认开启：
   - `通用 → 聊天中的语音消息自动转成文字`（开启后语音自动转出气泡文字供采集）
   - `账号与存储 → 自动下载小于 20 MB 的文件`（开启）
   - `通用 → 演示屏幕时隐藏微信主窗口`（保持关闭，否则无法读图）
2. 确保本机有 Python 3.12，登录微信并打开一个含左侧入站消息的私聊，执行交互校准（首次自动创建虚拟环境并安装 RapidOCR 依赖）：
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\wechat-adapter\start.ps1 -Action calibrate
   ```
3. 校准完成后在工作台顶部「后台服务」启动微信采集器，可在「会话与采集」一键将微信窗移至虚拟离屏后台静默采集。

### 6.3 免 Root 安卓/鸿蒙备用机控制与通知监听（`phone-adapter`）

1. 手机开启 USB 调试连上电脑（中文输入建议装免 Root `ADBKeyboard`）。
2. 初始化并启动服务：
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\phone-adapter\start.ps1 -Action setup
   powershell -NoProfile -ExecutionPolicy Bypass -File .\phone-adapter\start.ps1 -Action ensure
   ```
3. 验收：`Invoke-RestMethod http://127.0.0.1:47325/health` 返回设备在线状态；在工作台「手机与活动」可实时查看预览与通知统计。

---

## 7. 最终验收清单与卸载回滚

全部部署完成后，Agent 应逐项核实并向用户汇报结果（分列「已完成」与「用户暂未启用的可选模块」）：

- [ ] `GET http://127.0.0.1:47321/api/health` 返回 `service: "bf65-console"`
- [ ] DSH Desktop 侧栏可见工作台 8 页签，且「大肥鱼的家」2K 卧室可正常显示与互动
- [ ] 「设置 → 模型与路由」至少有一路模型通过「测试连通性」，「我是谁」已填写
- [ ] （如启用）AstrBot + 个人微信 ClawBot 扫码绑定完成，微信对话与工作台互通
- [ ] （如启用）SnowLuma 反向 WS `6200`（及可选 `6201`）显示 `Established`，工作台收到 QQ 会话
- [ ] （如启用）Steam Wallpaper Engine 已加载「大肥鱼的深夜卧室 · 实时联动」

**一键无痕卸载（保留所有聊天记录、记忆与凭据）**：
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall
```
卸载后重启 DeepSeek Harness Desktop 即可恢复原状，备份文件保留在 `~/.dsh/profiles/desktop/*.bak-pre-whaledesk-*`。
