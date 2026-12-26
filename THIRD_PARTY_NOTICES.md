# 第三方开源项目、上游代码、视觉素材出处与致谢声明（Third-Party Notices）

本项目（大肥鱼2 / WhaleDesk）整体采用 **GNU General Public License v3.0 only (`GPL-3.0-only`)** 开源发布，完整许可证正文见根目录 [`LICENSE`](LICENSE)。

本项目在代码实现、系统架构、交互设计与视觉风格上吸收了众多优秀开源项目、开放协议与社区创作者的智慧结晶。以下按**直接复用上游代码**、**运行时与外部生态协作**、**设计参考与社区灵感**以及**画面视觉与同人角色署名链**四部分逐一列明出处、许可证与致谢，便于用户、开发者与原作者透明核查。

---

## 一、直接复用或衍生修改的上游开源代码

### 1. VIZOR Neural Workspace UI（`vizor-community-ui`）

- **上游仓库**：[`sjq148632-ai/vizor-community-ui`](https://github.com/sjq148632-ai/vizor-community-ui)（v1.0.0）
- **许可证**：`GPL-3.0-only`
- **仓内位置**：完整源码保留在 `dsh-dafeiyu/packages/dsh-plugin/vizor-src/`，宿主侧回环遥测路由位于 `dsh-dafeiyu/packages/dsh-plugin/src/vizor-system.mjs` 与 `src/vizor-routes.ts`，客户端构建脚本位于 `dsh-dafeiyu/packages/dsh-plugin/scripts/build-vizor.mjs`。
- **相对上游的核心修改说明**：
  1. 剥离 `shell.css` 中残留的未用 base64 内联字体 `VizorMoonhouse`，改用系统无衬线几何字体族；
  2. 通过 PostCSS 将全部全局与宿主样式门控在 `html[data-dafeiyu-soul-vizor="on"]` 之下，并精准覆盖主 Soul 顶部宿主双行对话页头，确保普通工作会话、原生视图与嵌套子会话 100% 保持 DSH 原生观感且零样式泄漏；
  3. 移除了原版地球/天气卡片与 3D 粒子路线模块（当前运行期不再请求 Open-Meteo 或 OpenStreetMap 公共接口），保留 3D 蓝金丝带光球、左侧本机硬件遥测、水母视觉素材（`vizor-src/src/media/{jellyfish.mp4,jellyfish.jpg,orb.jpg}` 及构建产物 `dist/vizor-media/`）与顶栏助手实时状态灯；
  4. 将顶栏收敛为 **01 空间 / 02 对话 / 03 小屋**，在 01 空间落地垂直于屏幕平面的 **3D 左轮弹巢**与**双向对称平滑相机平推**，将 6 枚水母重组并原地深海玻璃化为大肥鱼业务工作区（**收件与待办 / 能力与扩展 / 人脉与频道 / 人格与日记 / 偏好与系统 / 手机与行动**），新增右侧今日日程待办速览、全局 `Ctrl+K` 命令面板与 02 洁净原地毛玻璃对话流。

### 2. GDDXX-Jarvis（3D 丝带光球与粒子核心）

- **上游仓库**：[`shitoudaidi/GDDXX-Jarvis`](https://github.com/shitoudaidi/GDDXX-Jarvis)（经 `vizor-community-ui` 引入）
- **许可证**：`GPL-3.0-only`（见 `dsh-dafeiyu/packages/dsh-plugin/vizor-src/vendor/silk/LICENSE`）
- **仓内位置**：`dsh-dafeiyu/packages/dsh-plugin/vizor-src/vendor/silk/` 及由此构建的 `vizor-src/src/silk-scene.html`（可通过 `vizor-src/scripts/build-silk.mjs` 重建）。

### 3. WeChat-AI-AutoReply（Windows 微信多会话截图、OCR 与切换）

- **上游仓库**：[`Luofeng-Cloud/WeChat-AI-AutoReply`](https://github.com/Luofeng-Cloud/WeChat-AI-AutoReply)
- **复用固定提交**：[`79f0f3374d4d64f47530d2b0610dcdfd9381a7c6`](https://github.com/Luofeng-Cloud/WeChat-AI-AutoReply/tree/79f0f3374d4d64f47530d2b0610dcdfd9381a7c6) 中的 `wechat_ai_bot_dev.py`
- **许可证**：所复用固定提交发布时为 `Apache-2.0`（注：上游主干最新仓库已切换为 `AGPL-3.0`，本项目仅复用上述 `Apache-2.0` 固定提交的只读截图、OCR 与会话导航部分）
- **使用范围**：`wechat-adapter/` 复用其窗口截图、OCR 与聊天切换基础能力，并在其上独立扩展了多接收号隔离、免打扰判定、主屏/虚拟离屏切换、防打断让行、历史锚点回溯与回环去重入库逻辑；仅执行读取与导航，不自动代发回复。

### 4. 基础前端与构建开源库

- **Three.js (`0.160.1`)**：[`mrdoob/three.js`](https://github.com/mrdoob/three.js) — `MIT`（许可全文见 `dsh-dafeiyu/packages/dsh-plugin/vizor-src/licenses/three.txt`）
- **React / React DOM / Scheduler**：[`facebook/react`](https://github.com/facebook/react) — `MIT`（许可全文见 `dsh-dafeiyu/packages/dsh-plugin/vizor-src/licenses/`；运行时复用宿主 DeepSeek Harness Desktop 提供的 React 实例）
- **esbuild**：[`evanw/esbuild`](https://github.com/evanw/esbuild) — `MIT`（客户端插件与 VIZOR 构建打包）
- **PostCSS**：[`postcss/postcss`](https://github.com/postcss/postcss) — `MIT`（客户端 CSS 作用域隔离门控构建）

---

## 二、宿主运行时、协议标准与外部开源协作生态

以下开源项目与协议均由用户独立安装运行，或通过标准本地回环/进程接口与本项目协作，**不包含或随本仓库重新分发其第三方二进制文件**：

| 项目 / 协议 | 仓库地址 | 许可证 | 协作方式 |
| --- | --- | --- | --- |
| **DeepSeek Harness (DSH Desktop)** | [`deepseek-ai/deepseek-harness`](https://github.com/deepseek-ai/deepseek-harness) | `MIT` | 宿主桌面端运行时、内置 Node 24/pnpm、Web 网关、定时调度、会话与 UI 插槽扩展体系 |
| **Cordis** | [`cordiverse/cordis`](https://github.com/cordiverse/cordis) | `MIT` | DSH 底层插件化与可逆副作用微内核 |
| **RapidOCR** | [`RapidAI/RapidOCR`](https://github.com/RapidAI/RapidOCR) | `Apache-2.0` | `wechat-adapter` 默认兜底的离线中文 OCR 引擎（Python `rapidocr-onnxruntime` 按需安装） |
| **wechat-ocr** | [`swigger/wechat-ocr`](https://github.com/swigger/wechat-ocr) | 参见上游声明 | `wechat-adapter` 可选本机微信独立 OCR 桥接方案参考（用户按需外置提供 `wcocr.pyd`，本仓库不分发） |
| **AstrBot** | [`AstrBotDevs/AstrBot`](https://github.com/AstrBotDevs/AstrBot) | `AGPL-3.0` | 独立运行的外部机器人中继平台，通过 `qq-adapter` 与 `clawbot-adapter` 经本机回环 HTTP 网关与 DSH 通信 |
| **SnowLuma** | [`TomyJan/SnowLuma`](https://github.com/TomyJan/SnowLuma) | 参见上游声明 | QQ 协议端互操作框架，通过 OneBot v11 反向 WebSocket 向 AstrBot 提供 QQ 事件与通讯录 |
| **OneBot v11** | [`botuniverse/onebot-11`](https://github.com/botuniverse/onebot-11) | 开放协议标准 | `qq-adapter` 消息解析与通讯录同步遵循的开放协议规范 |
| **Hindsight** | [`hindsightai/hindsight`](https://github.com/hindsightai/hindsight) | `MIT` | `@dafeiyu/memory` 可选外部长期记忆后端契约对接（可与本地 SQLite FTS5 活体记忆并存或切换） |
| **ADBKeyBoard** | [`senzhk/ADBKeyBoard`](https://github.com/senzhk/ADBKeyBoard) | `GPL-2.0` | `phone-adapter` 手机端免 Root 中文输入法适配（`com.android.adbkeyboard/.AdbIME`） |
| **SmsForwarder** | [`pppscn/SmsForwarder`](https://github.com/pppscn/SmsForwarder) | `BSD-2-Clause` | 备用机系统通知 Webhook 入站适配参考（`POST /api/ingest/phone-notifications`） |

---

## 三、架构、交互与工作流设计参考

本项目在核心交互与架构演进中借鉴并致谢以下开源项目与社区分享（均由本项目独立编码实现，未复制其闭源或上游媒体素材）：

| 项目 / 创作者 | 仓库 / 分享链接 | 许可证 / 性质 | 借鉴与启发点 |
| --- | --- | --- | --- |
| **大肥鱼的小屋（fish-house）** | [`jiuchai/fish-house`](https://github.com/jiuchai/fish-house) | `MIT`（Copyright © 2026 `jiuchai`） | 「大肥鱼的家」小屋工坊节点流程图画布、双缓冲无缝视频状态机以及 `.zip`/`.fishtheme` 主题包格式兼容设计（详见 [`room-assets/THIRD_PARTY_NOTICES.md`](dsh-dafeiyu/packages/dsh-plugin/room-assets/THIRD_PARTY_NOTICES.md)） |
| **feiyu-room-template** | [`sh2234113/feiyu-room-template`](https://github.com/sh2234113/feiyu-room-template) | `MIT` | 早期 3D 房间原型探索参考（后已全面重构为独立自研 2.5D 深夜卧室并移出旧 3D 资产） |
| **爱干饭的汐**（社区架构分享） | [Bilibili 主页](https://space.bilibili.com/1847261) · [《活鱼感思路和尝试分享》`BV1pjCczYEsJ`](https://www.bilibili.com/video/BV1pjCczYEsJ) | 社区技术思路分享 | 启发了 [ADR-009](docs/architecture/adr/009-living-soul-and-tagged-memory.md) 的本地标签化活体记忆（半衰期淡忘、原文指针锁死）、人格软硬锚点与五感扩展边界设计 |
| **DSH 社区记忆与五感生态调研** | [`Yuuyuko-uu/dsh-fish-memory`](https://github.com/Yuuyuko-uu/dsh-fish-memory) · [`Yuuyuko-uu/dsh-tts-bridge`](https://github.com/Yuuyuko-uu/dsh-tts-bridge) · [`SAOS-3624/see-on-phone`](https://github.com/SAOS-3624/see-on-phone) | 参见各自仓库（`see-on-phone` 为 `Apache-2.0`） | 记忆架构解耦与外部五感插件工具探测协议的社区生态调研参考 |
| **Set-of-Mark (SoM)** | [`microsoft/SoM`](https://github.com/microsoft/SoM) | `MIT` | `phone-adapter` 基于安卓 UI 树在截图上叠加 `[1][2][3]` 视觉编号实现低 Token 手机界面定位的设计思路 |

---

## 四、「大肥鱼的家」深夜卧室画面出处与蓝色大肥鱼角色署名链

「大肥鱼的家」内置的 2.5D 深夜单间卧室分层场景与 2K 动态循环素材（位于 `dsh-dafeiyu/packages/dsh-plugin/room-assets/` 与 `dsh-dafeiyu/wallpaper-engine/dafeiyu-bedroom/`）属于面向 DeepSeek 社区非商业开源交流的同人二次创作。谨向所有原始创作者与社区整理者致谢并清晰标注署名链：

1. **深夜单间卧室原始画面与氛围出处**：
   - **原作者**：**暮之鸣**（Bilibili 主页：<https://space.bilibili.com/38871361>）
   - **原视频作品**：《或许变成大肥鱼就能无忧无虑...》（<https://www.bilibili.com/video/BV1538w6BEc8>）
   - **说明**：本项目深夜卧室的标志性单间构图（左窗雨夜、靠窗小床与发光手机、右侧书桌台灯笔记本、靠椅搭衣、墙上衣架与软木板、Q 版蓝发女仆大肥鱼）源自该作品的视觉启发与二次重绘延展（补充多姿势分层与动作状态机）。
2. **Steam Wallpaper Engine 动态壁纸与 DSH 皮肤社区参考**：
   - **樱小路露娜** — `[deepseek娘]深夜的大肥鱼`（Steam Workshop ID `3787353838`：<https://steamcommunity.com/sharedfiles/filedetails/?id=3787353838>，系基于 `BV1538w6BEc8` 制作的创意工坊动态壁纸）；
   - [`QWEQ-CELL-DEL/dsh-whale-girl-wallpaper`](https://github.com/QWEQ-CELL-DEL/dsh-whale-girl-wallpaper)（DSH 社区同系列深夜卧室动态壁纸皮肤项目，代码 `MIT`，素材署名见其仓库说明）。
3. **「蓝色大肥鱼 / 鲸鱼娘」角色同人创作署名链**：
   - **角色原型「溟月」原作者**：**上善无形**（Bilibili 主页：<https://space.bilibili.com/4456176>）；
   - **DeepSeek 元素女仆鲸鱼娘二创设计**：**ZipZipPipe**（Bilibili 主页：<https://space.bilibili.com/4168597>），采用 **`CC BY-NC-SA 4.0`**（署名-非商业性使用-相同方式共享 4.0 国际许可协议）；
   - **社区同人档案与署名整理参考**：[`EDMOK/blue-fish-archive`](https://github.com/EDMOK/blue-fish-archive)（蓝色大肥鱼档案馆）、[`Iphsiibl/deepseek-whale-girl-gallery`](https://github.com/Iphsiibl/deepseek-whale-girl-gallery)。

> **非商业使用与版权反馈声明**：
> - 本项目代码遵循 `GPL-3.0-only`；涉及「蓝色大肥鱼 / 鲸鱼娘」角色同人视觉素材的衍生内容严格遵守 **`CC BY-NC-SA 4.0`** 非商业条款，不得将相关角色与卧室视觉素材用于商业用途。
> - 如任何上游代码作者或视觉/同人创作者认为本声明存在署名遗漏、表述不当或希望调整/撤除相关素材，请在 [`Sd-C06/whale-desk/issues`](https://github.com/Sd-C06/whale-desk/issues) 告知，我们将在收到反馈后第一时间核对并处理。
