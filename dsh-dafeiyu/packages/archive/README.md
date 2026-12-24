# @dafeiyu/archive

M1 提供同步的 `ArchiveService`。`createArchiveService(opts)` 接收独立的 `archive_db_path`、`search_index_db_path`、`fts5_enabled` 以及可选的 `clock`、`attachments_root`。消息和回执类型来自 `@dafeiyu/contracts`。调用方负责定时触发清理并处理 `expired_refs`。

## 入库与查询

- QQ 与微信沿用稳定 namespace 和[身份哈希](../contracts/src/legacy-hash.ts)。入库、来源版本与变更序号在同一事务提交。调用方每处理完一条变更即可保存其 `seq`，重启从该序号之后续读。采集断档通过 `recordCaptureGap` 持久化，可按会话与断档结束时间筛选。
- 微信 `rapidocr-screen` 的 `observed-*` 消息按会话、发送者和正文指纹防重。近期窗口取相邻观察时间的 5 分钟，延迟上报时仍按采集时间核对。超出窗口可登记同文新消息。记录满期清理后，其内容指纹持续拦截同屏回翻。仅凭这些字段无法区分已清理的旧屏和同一发送者后来发出的完全相同的文字。
- 检索的时间窗为 `[since_iso, until_iso)`，结果按 `occurred_at, record_id` 升序排列。`total_matched` 统计整个查询，`cursor` 标记上页最后一条。FTS5 从连续汉字二字词选取候选，最终使用原文区分大小写、标点与顺序。单汉字或词内英文片段缺少可靠候选词时直接检查原文。关闭 FTS5 后所有查询均使用会话及时间索引过滤。删除检索库后重新打开服务会从权威库重建索引。
- `verifyRecordById` 可以返回同一会话中前后各 `context_window` 条有效原文，保留同一毫秒内按 ID 确定的顺序。已入库的历史记录继续从 `body_json` 读取，沿用原有修订号与删除状态。重开和去重均保留 `records.legacy_body` 原值。

## 清理与兼容

`runRetentionPurge({ older_than_months: 6, dry_run })` 依据归档时间，按 UTC 自然月计算到期边界，包含恰好到期的原文。预演返回完整来源引用。实跑从两库清除正文与检索词，写入墓碑和 `purged` 变更。附件引用取自消息元数据 `attachments` 数组，可使用路径字符串或 `{ local_path }`。只清理已配置附件根目录内、由归档引用过且失去最后引用的文件。删除或 WAL 检查点遇阻时，修复占用后以同一附件根重跑即可取得原清理回执。

现役包保留 `readConversationCatalog` 供 DSH 会话回填使用。通过工作区脚本 `run test:backfill` 核对历史游标和名称，见[调度说明](../../../docs/modules/scheduling.md)。旧工程的离线导入、回滚和当时的验收工具仅保留在 Git 标签 `baseline-pre-slim-2026-12-16`。

## 验收

从仓外隔离副本的项目根运行，所有测试数据库都在操作系统临时目录。工作区初次安装后先构建契约包。

```powershell
$helper = 'dsh-dafeiyu/scripts/run-pnpm.ps1'
powershell -NoProfile -ExecutionPolicy Bypass -File $helper --filter @dafeiyu/contracts build
powershell -NoProfile -ExecutionPolicy Bypass -File $helper --filter @dafeiyu/archive typecheck
powershell -NoProfile -ExecutionPolicy Bypass -File $helper --filter @dafeiyu/archive build
powershell -NoProfile -ExecutionPolicy Bypass -File $helper --filter @dafeiyu/archive test
```

包测试直接注册 `runArchiveContractSuite`，覆盖 M1-AC1 至 AC6、带历史原文的记录重开与去重、变更日志写入失败和附件删除中断。修订和删除样例在测试库内生成，现役服务只提供正常入库入口。
