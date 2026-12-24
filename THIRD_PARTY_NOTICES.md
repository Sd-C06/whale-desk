# 第三方开源组件与素材声明（Third-Party Notices）

本项目（大肥鱼2 / WhaleDesk）整体采用 **GNU General Public License v3.0 only (`GPL-3.0-only`)** 开源发布，完整许可证正文见根目录 [LICENSE](LICENSE)。

## 1. VIZOR Neural Workspace UI（`vizor-community-ui`）

- **来源**：[`sjq148632-ai/vizor-community-ui`](https://github.com/sjq148632-ai/vizor-community-ui)（v1.0.0）
- **许可证**：`GPL-3.0-only`
- **使用范围与修改说明**：
  - 完整源码保留在 `dsh-dafeiyu/packages/dsh-plugin/vizor-src/`，宿主侧回环遥测路由位于 `dsh-dafeiyu/packages/dsh-plugin/src/vizor-system.mjs` 与 `src/vizor-routes.ts`，客户端构建脚本位于 `dsh-dafeiyu/packages/dsh-plugin/scripts/build-vizor.mjs`。
  - 相对上游的核心修改：
    1. 剥离 `shell.css` 中残留的未用 base64 内联字体 `VizorMoonhouse`，改用系统无衬线几何字体族；
    2. 通过 PostCSS 将全部全局与宿主边框样式门控在 `html[data-dafeiyu-soul-vizor="on"]` 之下，仅在进入大肥鱼 Soul 会话时激活，确保普通工作会话 100% 保持 DSH 原生观感且零样式泄漏；
    3. 将 6 枚悬浮水母节点定制映射至大肥鱼中枢（活动大黑板、活体记忆、2K 卧室、消息采集、插件与技能、设置中心），并保留 VIZOR 3D 蓝金丝带光球、硬件/天气遥测、多智能体实时图谱与悬浮原生输入框。

## 2. GDDXX-Jarvis HUD 3D 丝带光球核心

- **来源**：GDDXX-Jarvis HUD Three.js 光球与粒子代码片段（随 `vizor-community-ui` 引入）
- **位置**：`dsh-dafeiyu/packages/dsh-plugin/vizor-src/vendor/silk/` 及由此构建的 `vizor-src/src/silk-scene.html`
- **许可证**：`GPL-3.0-only`（见 `vizor-src/vendor/silk/LICENSE`），可通过 `vizor-src/scripts/build-silk.mjs` 重建。

## 3. 媒体与开源依赖库

- **Three.js (`0.160.1`)**：MIT 许可证（见 `dsh-dafeiyu/packages/dsh-plugin/vizor-src/licenses/three.txt`）。
- **React / React DOM / Scheduler**：MIT 许可证（见 `dsh-dafeiyu/packages/dsh-plugin/vizor-src/licenses/`），运行时复用宿主 DeepSeek Harness Desktop 提供的 React 实例。
- **水母与光球视觉素材**：`vizor-src/src/media/{jellyfish.mp4,jellyfish.jpg,orb.jpg}`（及构建产物 `dist/vizor-media/`）源自 `vizor-community-ui` v1.0.0。
- **公开数据服务（仅 Soul 空间内用户查看天气或主动路线查询时按需请求）**：Open-Meteo、OpenStreetMap Nominatim & OSRM 公共路由接口。
- **DeepSeek Harness Desktop（DSH）**：宿主运行时与扩展槽协议，独立安装与分发，不包含于本仓库。
