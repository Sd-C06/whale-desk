# WhaleDesk — DeepSeek Harness 活体陪伴中枢与多端消息工作台

**WhaleDesk** 是一款专为 **DeepSeek Harness Desktop（DSH）** 打造的原生插件与多端消息陪伴套件：集成了 **Soul 主会话伴侣、本地活体记忆、主动脉搏、QQ / 微信 / 备用机消息聚合与待办冲突大黑板、2.5D 真 2K 动态深夜卧室，以及 Steam Wallpaper Engine 实时联动桌面壁纸**。

- **零外部 Node 门槛**：直接复用 DeepSeek Harness Desktop 内置 Node 24 与 pnpm；核心 7 包零外部 npm 运行依赖，支持离线压缩包 10 秒一键装入。
- **隐私本地优先**：聊天原话库、待办状态库、活体记忆、自定义供应商 API Key、本机回环凭据全部留在本地用户目录，支持任意 OpenAI 兼容模型供应商热切换。
- **专为 AI Agent 一键代部署优化**：仓库自带完整的 [`AGENT_SETUP.md`](AGENT_SETUP.md)，直接把本仓库丢给你的 DeepSeek Harness / Claude Code / Codex Agent 即可全自动装好并一步步引导配置。

---

## 最省事的用法：直接甩给你的 AI Agent 一键代装

把下面这段话直接发给你的 **DeepSeek Harness / Claude Code / Codex Agent**（替换为你拿到的仓库地址或解压后的本地目录）：

> 请帮我把 WhaleDesk 一键部署到我本机的 DeepSeek Harness Desktop 里。
> 请严格阅读并按顺序执行仓库根目录的 `AGENT_SETUP.md`：
> 1. 先运行 `install.ps1` 把核心插件和 2K 动态卧室装进我的 DSH Profile 并验证 `127.0.0.1:47321/api/health`；
> 2. 引导我在设置中心配好大模型（或自定义 OpenAI 兼容供应商）和我的称呼；
> 3. 再按需一步步带我配好 AstrBot（个人微信 ClawBot 扫码绑定）和 SnowLuma（QQ OneBot 6200/6201 采集），以及可选的 PC 微信采集和 Wallpaper Engine 动态壁纸。

---

## 两种快速安装方式（Windows 10/11）

### 方式 A：下载离线一键安装包（推荐小白 / 直接发给朋友）

1. 从 [GitHub Releases](https://github.com/Sd-C06/whale-desk/releases/latest) 下载 **`whale-desk-installer.zip`** 并解压到任意文件夹。
2. 双击根目录的 **`一键安装.cmd`**（自动执行便携安装至 `%LOCALAPPDATA%\WhaleDesk\app`、生成随机本机凭据、安全备份并注册到 DeepSeek Harness Desktop、自动检测安装 Wallpaper Engine 壁纸）。
3. 重启 **DeepSeek Harness Desktop**，点击左侧栏鲸鱼图标即可使用！安装完成后原解压文件夹可安全删除。

### 方式 B：从 GitHub 源码安装（推荐开发者 / 交给 AI Agent）

```powershell
git clone https://github.com/Sd-C06/whale-desk.git
cd whale-desk
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Mode link -InstallWallpaper
```

重装或卸载（保留所有聊天记录与记忆）：
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall
```

---

## 核心功能一览

| 模块 | 说明 |
| --- | --- |
| **大肥鱼沉浸式 Soul 空间（VIZOR 3D + 原生融合对话）** | 在 DSH `0.3.0+` 原生对话窗口打造独立沉浸式 Soul 空间（支持蓝金启动动画与自动收起侧栏，自动隐藏主 Soul 顶部双行宿主对话页头实现窗口栏下满高覆盖）：顶栏收敛为 **01 空间 / 02 对话 / 03 小屋**；01 空间以垂直于屏幕平面的 **3D 左轮弹巢**与**双向对称平滑相机平推**统一串联全部 **6 枚原地深海玻璃工作区**（收件与待办 / 能力与扩展 / 人脉与频道 / 人格与日记 / 偏好与系统 / 手机与行动，全站零旧工作台跳转），配左侧本机硬件遥测、右侧今日日程待办速览与全局 `Ctrl+K` 命令面板；02 对话原地融合深海蓝金毛玻璃流（自动隐藏上下文注入与系统提示词、保留 `dsh-cost-meter` 等原生插件底栏、支持 `/today` `/todo` `/health` 0-Token 命令与 `dafeiyu-soul` 会话级隔离）；**普通工作会话、原生视图与嵌套子会话 100% 保持 DSH 原生界面零样式泄漏** |
| **工作台对话 & 多端统一记忆** | 工作台对话页、DSH 原生 Soul 窗口与个人微信 ClawBot 三端共享同一条主会话与活体记忆；支持多模态发图/附文本、记忆引用溯源筹码、工具轨迹折叠、0 费用台账秒回、浏览器原生语音朗读、受控外发拟稿（绝不未经确认自动代发） |
| **活体记忆与主动脉搏** | 内置本地 SQLite FTS5 活体记忆（清醒/迷糊/沉睡自然衰减、回合自动提炼进 `#待核对`、过期约定与重复项一键巡检合并）；可选定时晨报、晚间复盘与克制跟进 |
| **活动大黑板 & 会话采集** | 自动汇总跨群事项、改期冲突（附双方原话证据一键拍板）与个人/团队待办；支持 QQ（SnowLuma + AstrBot）、Windows 微信 4.x OCR、免 Root 安卓/鸿蒙备用机通知与活动控制 |
| **设置中心与自定义模型** | 亮暗双色自适应 UI；支持直接选用 DSH 宿主模型，也可添加任意 OpenAI 兼容供应商（DeepSeek / 智谱 / 硅基流动 / OpenRouter / Ollama 等），分槽位调温度/超时/思考模式并一键测连通 |
| **2.5D 真 2K 动态卧室 & 壁纸** | 内置 13 张分层场景 + 29 条真 2K 32fps VP9 `.webm` 动态素材（两层原子动作与多任务状态机）；支持一键导出与安装到 **Steam Wallpaper Engine**，桌面 60fps 实时联动 |

---

## 进阶通道配置文档

- **AI Agent 全流程代部署手册（含 SnowLuma & AstrBot & ClawBot 详细图文级步骤）**：[`AGENT_SETUP.md`](AGENT_SETUP.md)
- **架构与回环接口规范**：[`docs/architecture/architecture.md`](docs/architecture/architecture.md)
- **模块文档总索引**：[`docs/index.md`](docs/index.md)
- **分适配器说明**：[`qq-adapter/README.md`](qq-adapter/README.md) · [`wechat-adapter/README.md`](wechat-adapter/README.md) · [`phone-adapter/README.md`](phone-adapter/README.md)
- **自己打包离线一键安装包**：`powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-release-bundle.ps1`
- **开源协议与第三方声明**：本项目采用 **GPL-3.0-only** 许可证开源，详见 [`LICENSE`](LICENSE) 与 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。

---

## 致谢与开源项目参考

WhaleDesk（大肥鱼2）的诞生离不开 DeepSeek Harness 开源社区与众多优秀开源项目、协议标准及同人创作者的启发、支撑与无私分享。在此向以下所有项目、作者与社区致以最诚挚的感谢（完整代码复用边界、许可证与衍生署名链详见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)）：

### 宿主底座与插件框架

| 项目 / 创作者 | 地址 | 许可证 | 在本项目中的作用 |
| --- | --- | --- | --- |
| **DeepSeek Harness** | [`deepseek-ai/deepseek-harness`](https://github.com/deepseek-ai/deepseek-harness) | `MIT` | DSH Desktop 宿主运行时、内置 Node 24/pnpm、Web 服务、定时调度、会话与 UI 插槽体系 |
| **Cordis** | [`cordiverse/cordis`](https://github.com/cordiverse/cordis) | `MIT` | DSH 底层插件化与可逆副作用微内核 |

### 沉浸式 Soul 3D 主界面

| 项目 / 创作者 | 地址 | 许可证 | 在本项目中的作用 |
| --- | --- | --- | --- |
| **VIZOR Neural Workspace UI** | [`sjq148632-ai/vizor-community-ui`](https://github.com/sjq148632-ai/vizor-community-ui) | `GPL-3.0-only` | Soul 专属 3D 空间壳层、悬浮水母、硬件遥测与视觉语言上游源码（本项目在此基础上完成 Soul 会话级样式隔离、3D 垂直左轮弹巢、双向对称平推与全 6 水母原地深海玻璃工作区重构） |
| **GDDXX-Jarvis** | [`shitoudaidi/GDDXX-Jarvis`](https://github.com/shitoudaidi/GDDXX-Jarvis) | `GPL-3.0-only` | 3D 蓝金丝带光球与粒子核心 Three.js 源码源头（随 `vizor-community-ui` 引入） |
| **Three.js / React / esbuild / PostCSS** | [`three.js`](https://github.com/mrdoob/three.js) · [`esbuild`](https://github.com/evanw/esbuild) · [`postcss`](https://github.com/postcss/postcss) | `MIT` | 3D 渲染、宿主复用 UI 框架、客户端打包与 CSS 作用域门控构建工具 |

### 「大肥鱼的家」2.5D 动态卧室、画面视觉与同人角色致谢

| 项目 / 创作者 | 地址 | 许可 / 说明 | 在本项目中的作用 |
| --- | --- | --- | --- |
| **大肥鱼的小屋（fish-house）** | [`jiuchai/fish-house`](https://github.com/jiuchai/fish-house) | `MIT` | 小屋工坊节点流程图画布、双缓冲无缝视频状态机与 `.zip`/`.fishtheme` 主题包格式兼容的设计参考 |
| **暮之鸣**（深夜卧室原画面 / 原视频作者） | [Bilibili 主页](https://space.bilibili.com/38871361) · [原视频 `BV1538w6BEc8`](https://www.bilibili.com/video/BV1538w6BEc8) | 视觉构图灵感与重绘参考 | 《或许变成大肥鱼就能无忧无虑...》为本项目深夜单间卧室（左窗雨夜、靠窗小床、书桌台灯、软木板与 Q 版蓝发女仆大肥鱼）的原始画面与氛围出处 |
| **樱小路露娜**（Wallpaper Engine 壁纸制作） | [Steam 创意工坊 `3787353838`](https://steamcommunity.com/sharedfiles/filedetails/?id=3787353838) | 社区动态壁纸参考 | `[deepseek娘]深夜的大肥鱼`（基于 `BV1538w6BEc8` 制作的 Steam 动态壁纸） |
| **dsh-whale-girl-wallpaper** | [`QWEQ-CELL-DEL/dsh-whale-girl-wallpaper`](https://github.com/QWEQ-CELL-DEL/dsh-whale-girl-wallpaper) | 代码 `MIT` / 素材见上游声明 | DSH 社区同系列深夜卧室动态壁纸皮肤参考 |
| **feiyu-room-template** | [`sh2234113/feiyu-room-template`](https://github.com/sh2234113/feiyu-room-template) | `MIT` | 早期 3D 房间原型探索参考（后已全面重构为独立自研 2.5D 深夜卧室并移出旧 3D 资产） |
| **上善无形** · **ZipZipPipe**（蓝色大肥鱼 / 鲸鱼娘角色署名链） | [上善无形](https://space.bilibili.com/4456176) · [ZipZipPipe](https://space.bilibili.com/4168597) · [`blue-fish-archive`](https://github.com/EDMOK/blue-fish-archive) · [`deepseek-whale-girl-gallery`](https://github.com/Iphsiibl/deepseek-whale-girl-gallery) | `CC BY-NC-SA 4.0`（非商业 / 署名 / 相同方式共享） | 角色原型「溟月」（上善无形）与 DeepSeek 女仆鲸鱼娘二创设计（ZipZipPipe）及社区同人档案参考 |

### Windows 微信、QQ、ClawBot 多端消息采集生态

| 项目 / 创作者 | 地址 | 许可证 | 在本项目中的作用 |
| --- | --- | --- | --- |
| **WeChat-AI-AutoReply** | [`Luofeng-Cloud/WeChat-AI-AutoReply`](https://github.com/Luofeng-Cloud/WeChat-AI-AutoReply)（[固定版本 `79f0f33`](https://github.com/Luofeng-Cloud/WeChat-AI-AutoReply/tree/79f0f3374d4d64f47530d2b0610dcdfd9381a7c6)） | 固定版本 `Apache-2.0`（上游最新 `AGPL-3.0`） | `wechat-adapter` 直接复用该固定提交 `wechat_ai_bot_dev.py` 中的窗口截图、OCR 与会话切换代码 |
| **wechat-ocr** | [`swigger/wechat-ocr`](https://github.com/swigger/wechat-ocr) | 见上游声明 | 本机微信独立 OCR 桥接方案参考（按需外置加载，本仓库不分发第三方二进制） |
| **RapidOCR** | [`RapidAI/RapidOCR`](https://github.com/RapidAI/RapidOCR) | `Apache-2.0` | `wechat-adapter` 默认兜底的离线中文 OCR 引擎（`rapidocr-onnxruntime`） |
| **AstrBot** | [`AstrBotDevs/AstrBot`](https://github.com/AstrBotDevs/AstrBot) | `AGPL-3.0` | 独立运行的外部消息中继底座，承载 `qq-adapter` 与个人微信 `clawbot-adapter` |
| **SnowLuma** | [`TomyJan/SnowLuma`](https://github.com/TomyJan/SnowLuma) | 见上游声明 | QQ 协议端互操作框架，提供 OneBot v11 反向 WebSocket 事件流 |
| **OneBot v11** | [`botuniverse/onebot-11`](https://github.com/botuniverse/onebot-11) | 开放协议标准 | QQ 消息采集与通讯录同步遵循的开放协议标准 |

### 长期记忆、活鱼感人格与免 Root 手机行动

| 项目 / 创作者 | 地址 | 许可证 | 在本项目中的作用 |
| --- | --- | --- | --- |
| **Hindsight** | [`hindsightai/hindsight`](https://github.com/hindsightai/hindsight) | `MIT` | `@dafeiyu/memory` 可选外部长期记忆后端契约对接（与本地 SQLite FTS5 活体记忆可并存或热切） |
| **爱干饭的汐** & DSH 社区活鱼生态 | [Bilibili 主页](https://space.bilibili.com/1847261) · [分享视频 `BV1pjCczYEsJ`](https://www.bilibili.com/video/BV1pjCczYEsJ) · [`dsh-fish-memory`](https://github.com/Yuuyuko-uu/dsh-fish-memory) · [`dsh-tts-bridge`](https://github.com/Yuuyuko-uu/dsh-tts-bridge) · [`see-on-phone`](https://github.com/SAOS-3624/see-on-phone) | 架构设计启发与社区生态参考 | 启发了 [ADR-009](docs/architecture/adr/009-living-soul-and-tagged-memory.md) 本地标签化活体记忆（半衰期淡忘、原文指针锁死）、人格软硬锚点与五感扩展协议 |
| **Set-of-Mark (SoM)** | [`microsoft/SoM`](https://github.com/microsoft/SoM) | `MIT` | `phone-adapter` 在安卓 UI 树截图叠加 `[1][2][3]` 编号实现低 Token 视觉定位的设计思想参考 |
| **ADBKeyBoard** | [`senzhk/ADBKeyBoard`](https://github.com/senzhk/ADBKeyBoard) | `GPL-2.0` | `phone-adapter` 免 Root 安卓/鸿蒙手机端中文输入法适配 |
| **SmsForwarder** | [`pppscn/SmsForwarder`](https://github.com/pppscn/SmsForwarder) | `BSD-2-Clause` | 备用机通知 Webhook 入站对接参考（`POST /api/ingest/phone-notifications`） |

> 如果你是上述任一项目或视觉/角色作品的原作者，对署名方式、协议说明或衍生素材有任何建议或关切，欢迎随时在本仓库提交 [Issue](https://github.com/Sd-C06/whale-desk/issues)，我们会第一时间响应与修正。
