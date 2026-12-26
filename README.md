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
- **开源协议**：本项目采用 **GPL-3.0-only** 许可证开源，详见 [`LICENSE`](LICENSE) 与 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。
