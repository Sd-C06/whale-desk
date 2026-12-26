# ADR-009：本地标签化活体记忆、人格锚点与五感扩展协议

日期：2026-12-23
状态：已采纳（与 Hindsight 并存过渡）

## 背景与问题

1. **原文已可随时按需回查**：DF-026 上线 `dafeiyu_search_archive` 与三层自主查证阶梯后，所有 QQ/微信/手机归档原话均保留在 `archive.sqlite3` 中并可按群、发言人、时段与关键词快速翻查。继续把外部重型 Hindsight 服务（依赖额外端口 `:18965` 与独立进程）作为长期记忆的唯一后端，既增加运维与离线报错成本，又与“轻标签、按需唤起、会自然淡忘”的陪伴体验不匹配。
2. **需要稳定而有呼吸感的 Soul 人格与生活节律**：仅靠简短系统提示词容易流于“客服腔”或跨会话失去连贯个性；同时需要为未来外接摄像头、麦克风与语音朗读（如 `dsh-see-world`、`dsh-camera-bridge`、`dsh-tts-bridge`）预留清晰的权限与桥接边界，避免原始画面或闲聊污染长期记忆。

## 已选方案

1. **在 `state.sqlite3` 新增本地标签化活体记忆层（`mem_living_*`）**：
   - 沿用 [ADR-002](0002-source-records.md) 的「原文归 `archive.sqlite3`、派生归 `state.sqlite3`」分层。
   - 每条活体记忆不超过 160 字，包含结构化类型（`anchor|preference|episode|promise|lesson|diary|fact`）、固定 7 个一级标签（`#人格锚点` `#主人偏好` `#相处经历` `#重要约定` `#鱼的日记` `#踩坑教训` `#待核对`）与自由二级标签、`salience`、`recall_count`、以及**仅保存指针**的 `mem_living_sources`（`source_ref` 与版本号，严禁存储原始聊天段落或超过 20 字原话摘录）。
   - 使用 SQLite FTS5（优先 `trigram` 分词支持中文，低版本回退 `unicode61` + 子串匹配）配合半衰期鲜活度公式：
     - 清醒（`vivid >= 0.35`）：允许按需轻注入（每轮最多 5 条、≤ 400 字，未达阈值则注入 0 条）。
     - 迷糊（`0.08 <= vivid < 0.35`）：仅在标签或关键词精确命中时唤起。
     - 沉睡（`vivid < 0.08`）：仅 `deep: true` 检索时唤起；**永不物理删除**，仅主人可标为 `retracted`。
   - 仅当记忆实际被引用（`used=1`）且超过 `0.5 * H` 冷却期时才强化一次，防止自循环刷高。
2. **与 Hindsight 可配置并存，支持零破坏换芯**：
   - 在 `settings.soul` 新增 `memory_backend: "living" | "both" | "hindsight"`，默认 `"both"`：写入优先落本地活体记忆，读取时自动合并 Hindsight（若 Hindsight 离线则静默降级不阻塞主会话）；切至 `"living"` 后可完全脱离 Hindsight 服务独立运行。
3. **分离「核心人格锚点」与「生长软锚点」（`soul-anchors.json` v2）**：
   - `core`（身份、关系边界、原文锁死与外发原则、禁忌）仅主人可修改；`expression.avoid` 禁用客服腔词表由单测校验；`soft`（手动钉住项 + 活体记忆中鲜活度最高的前 N 条锚点/惦记，限 240 字）随日常自然演化；保留原 `evidenceRule` 与 `toolGuidance`。
4. **零 Token 生活心跳、每日短日记与五感桥接协议**：
   - 每 5 分钟无模型推进 `LifeState { energy, mood, phase }` 并驱动卧室姿势、情绪雨量与零 Token 模板自言自语。
   - 每日短日记（≤ 120 字）只读取聚合数量、台账事项标题、天气与姿势时间线，不读原始聊天，写入 `kind='diary'` 供卧室床头柜翻阅；晨间/晚安节律默认仅在房间内展示，对外推送渠道默认关闭。
   - 五感桥接（`see | hear | voice`）仅探测 DSH 运行时工具表，默认授权 `consent = "off"`，未来感知摘要仅入 30 分钟过期环形缓冲且不自动入长期记忆。

## 采用依据

- 零新增 npm 与外部服务依赖，桌面端冷启动更快，断网或未启 Hindsight 时记忆召回与写入依然可用。
- 严格守住「原文层锁死」与「房间事件/闲聊不自动写入长期记忆」两条底线。
- 面向未来社区记忆插件（如 `dsh-fish-memory`、`dsh-living-memory`）与五感插件保持清晰解耦，用户可随时组合或切换。

## 付出的代价与限制

- 本地 FTS5 侧重标签与中文词法检索，缺少重型图谱/云端向量语义推理；复杂隐含关联仍依赖标签设计与 `dafeiyu_search_archive` 原文回查。
- `both` 模式下需要维护本地表与 Hindsight 的去重合并逻辑，两周观察稳定后可将默认模式评估切换为 `living`。

## 验证方式

- 单测覆盖：表迁移幂等、标签写入与原文超长摘录/房间闲聊拒写、鲜活度半衰期三档状态与冷却防循环、中文 FTS5 检索与 `deep` 深挖、`both`/`living` 在 Hindsight 离线时无报错回退、`soul-anchors.json` 去客服腔词表校验、生活心跳与每日日记零原话聚合生成、五感探测默认 `absent`/`off`。
- 无头 Edge 回归覆盖：设置中心记忆后端与五感扩展展示、卧室 `desk_study`、床头柜日记本、新消息手机光晕、渐进台词与长按摸头。

## 与旧决策的关系

- 延续并细化 [ADR-002](0002-source-records.md) 的归档/派生边界。
- 补充 [ADR-004](004-dsh-plugin-architecture.md) 中的长期记忆选型，将 Hindsight 从唯一强依赖调整为可并存、可退出的可选后端。

## 社区灵感与参考

- **爱干饭的汐**（[Bilibili 主页](https://space.bilibili.com/1847261)）：《活鱼感思路和尝试分享 浅谈大肥鱼的记忆架构、人格锚点、五感插件和生存现状》（[`BV1pjCczYEsJ`](https://www.bilibili.com/video/BV1pjCczYEsJ)），启发了本方案的轻标签活体记忆、半衰期淡忘、原文锁死与人格锚点分层设计。
- **DSH 社区记忆与五感生态调研**：[`hindsightai/hindsight`](https://github.com/hindsightai/hindsight)（MIT）、[`Yuuyuko-uu/dsh-fish-memory`](https://github.com/Yuuyuko-uu/dsh-fish-memory)、[`Yuuyuko-uu/dsh-tts-bridge`](https://github.com/Yuuyuko-uu/dsh-tts-bridge)、[`SAOS-3624/see-on-phone`](https://github.com/SAOS-3624/see-on-phone)（Apache-2.0）。完整致谢见根目录 [THIRD_PARTY_NOTICES.md](../../../THIRD_PARTY_NOTICES.md)。
