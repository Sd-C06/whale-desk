# M3 精选记忆验收

2026-12-09，Windows，DSH Desktop Node 24.21.0、pnpm 11.28.5。契约使用本工作树的 `@dafeiyu/contracts` v1.0.0 源码编译。测试使用合成材料、内存库和临时文件库。

| 编号 | 操作与结果 |
| --- | --- |
| M3-AC1 | 从 `@dafeiyu/contracts/testing` 直接注册 `runMemoryContractSuite`，通过。旧库样例通过同一个提供方写入 Mock，再切换新库。 |
| M3-AC2 | 拒绝 8888、非回环地址、HTTPS、缺失或非法端口、带路径或用户信息的地址。无迁移或 HTTP 请求。 |
| M3-AC3 | 两个召回入口各向新 bank 发一次召回，旧 bank 请求数为 0。缺失来源、缺失理由及非法类别均在发请求前拒收。旧库第 8 版、新库第 1 版同号文档分别读写。 |
| M3-AC4 | 重放相同版本只投递一次，递增版本使用 `replace`。503 后重开数据库，保留操作编号；模拟上游成功但回执丢失，按号读回相符后恢复成功。DELETE 失败可重试，成功后 Mock 远端文档数为 0。过期更新随共享事务回滚或提交，保留结论和来源引用。 |
| M3-AC5 | 本机实测 2 通过。新 bank 使用 `chunks` 写入及更正，中文改写召回命中新值、旧值 0 条，物理删除后远端文档和事实均为空。`default` 首次投递达到客户端 180 秒超时。[实机报告](../../../docs/process/history/m3-ac5-live-hindsight-report.md) |

历史 M3 阶段 memory 离线测试 14/14 通过。Mock 覆盖首次投递与并发初始化、已有配置与升级兼容、PATCH 回执丢失后的重试，以及旧值留在无文档号召回结果时验收失败。当前离线结果见[分波日志](../../../docs/process/logs/2026-12-16.md)。

## 复跑

在已安装依赖、已构建 contracts 的工作区，从仓外隔离副本根执行。

```powershell
$env:pnpm_config_verify_deps_before_run = 'false'
$helper = 'dsh-dafeiyu/scripts/run-pnpm.ps1'
powershell -NoProfile -ExecutionPolicy Bypass -File $helper --filter @dafeiyu/memory typecheck
powershell -NoProfile -ExecutionPolicy Bypass -File $helper --filter @dafeiyu/memory build
powershell -NoProfile -ExecutionPolicy Bypass -File $helper --filter @dafeiyu/memory test
```

实机验收另需授权和独立测试 bank。确认[专用服务](../../../docs/modules/services.md)及模型条件后才执行下列命令。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File $helper --filter @dafeiyu/memory test:live
```

`test:live` 先查健康和版本，在未占用的验收 bank 运行 `chunks`。仅在附加 `--compare-default` 时，再用新 bank 和同一份中文合成材料测试服务端默认抽取。每版均用不含答案的改写问题检索，核对按号原文、远端事实及外挂只读结果。更正后检查各类事实中是否残留旧教室，删除后核对远端 GET 404、空召回和本地计数。输出包含 bank、模式、逐版耗时、记忆单元数和只读命中数。服务拒绝连接退出 2，断言或协议失败退出 1，完整通过退出 0。[验收脚本](test/live-hindsight.mjs)

## 接入与恢复

- 工厂和七个服务方法使用冻结的 `MemoryService` 契约。每个实例绑定一个活动 bank。切换时把原活动 bank 加入旧库清单，持有旧配置的服务再次调用会报错。
- 正式工厂另接受可选的 `extraction_mode`。新选中的 bank 默认在第一次精选投递之前准备 `chunks`，也可显式调用 `ensureActiveBankReady()`。`default` 继承 Hindsight 的设置。升级前已登记的活动 bank 沿用原配置。远端已显式指定模式或有文档、记忆单元或操作记录时同样保留原设置。回环只读召回不会触发配置写入。
- `mem_bank_state` 表的 `chunks_setup_pending` 键记录待初始化状态。客户端核对 PATCH 返回的 bank、有效模式及 bank 级覆盖后再解除待办。配置失败会阻止本次 retain。重试时先读回远端配置，已生效的 PATCH 可以直接确认。重开同一状态库继续先前的初始化选择。
- `getBankStatus().document_count` 统计活动库已确认投递的精选文档。按号读回另行 GET，校验远端 bank、编号和正文哈希。语义召回按远端事实排序，按本地版本、类别和来源还原精选文档，单份文档最多返回一次。
- 三张核心表和 `mem_expired_sources` 由 `state_db.applyModuleMigrations("memory", ...)` 创建。后者只存命名空间、记录号，让稍晚到达的精选结论也能识别已清理的来源。清理标记与调用方共用同一事务。
- 操作按 bank、文档、版本、操作类型去重。处理中断留下的 `running` 操作最多持有四分钟租期。其他实例在租期内收到可重试的 `SESSION_BUSY`。重放时检查远端同号文档，已匹配或已删除即可补记回执；需要再次投递时发送完整文档。接口请求超时为三分钟。HTTP 在 SQLite 事务外执行。
- HTTP 请求及响应字段依据本机安装的 1.1.0 服务定义与[同版本 OpenAPI](https://raw.githubusercontent.com/vectorize-io/hindsight/v1.1.0/hindsight-docs/static/openapi.json)。精选服务使用同步 `replace`，客户端另支持 `append` 和 `chunks` 配置回执校验。
