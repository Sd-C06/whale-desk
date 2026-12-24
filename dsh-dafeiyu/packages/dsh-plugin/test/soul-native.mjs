import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { mountDesktopServices } from "../../../tests/support/native-services.mjs";
import { mockProvider, close } from "../../../tests/support/mock-provider.mjs";
import { fixture_six_groups_tea_party as tea } from "@dafeiyu/contracts/testing";
import { factories, until } from "./support.mjs";

const home = process.env.DSH_HOME;
assert.match(home, /[\\/]dafeiyu-df026-[^\\/]+[\\/]dsh-home$/);
assert.equal(process.cwd(), join(home, "profiles", "df026"));
const runtime = createRequire(join(dirname(process.execPath), "resources", "app.asar", "dsh", "package.json"));
const local = createRequire(join(process.cwd(), "profile.cjs"));
const pkg = name => import(pathToFileURL(runtime.resolve("@deepseek-ai/" + name)));
const installed = name => import(pathToFileURL(local.resolve("@dafeiyu/" + name)));
const plugin = await installed("dsh-plugin");
const { createArchiveService } = await installed("archive");
const { createBrainService } = await installed("brain");
const { createSchedulerService } = await installed("scheduler");
const root = new (await pkg("cordis")).Context();
const wait = Promise.withResolvers();
let stall = false;
const mock = await mockProvider(async () => {
  if (stall) await wait.promise;
  return "隔离测试回执";
});
try {
  await mountDesktopServices(root, pkg, home, mock, { provider: "probe-soul", model: "soul" });
  const state = { windows: [], ticks: 0 };
  const implementation = plugin.createDafeiyuPlugin(() => ({
    ...factories(state), createBrainService,
    createArchiveService: opts => state.archive = createArchiveService(opts),
    createSchedulerService: opts => state.scheduler = createSchedulerService(opts),
    phoneClient: { notificationStatus: async () => ({ running: false }) },
    serviceSupervisor: { inspect: async () => ({ services: [], total_count: 0, running_count: 0 }) },
  }));
  const fiber = root.plugin(implementation, { gateway_port: 0, data_root: process.cwd(), runner_interval_ms: 3600000,
    owner_bearer_token: "synthetic-owner", clawbot_bearer_token: "synthetic-channel" });
  await fiber.await();
  const { bridge } = state;
  const { session_id } = await bridge.openMainSession(false);
  const { agent } = await root.sessionController.resolveAgent(session_id);
  const call = (name, args = {}) => root.tools.get("dafeiyu_" + name).execute(args, { agent });
  assert.deepEqual((await call("search_archive", { hours: 24 })).items, []);
  assert.deepEqual((await call("list_matters")).matters, []);
  assert.equal((await call("manage_todo", { action: "create", title: "隔离待办" })).status, "open");
  assert.equal((await call("conversations", { action: "list" })).total, 0);
  assert.equal((await call("system_health")).unread_gaps_count, 0);
  assert.equal((await call("phone_notifications")).total, 0);
  state.scheduler.upsertGroup(tea.groups[0]);
  state.scheduler.upsertPolicy(tea.policies[0]);
  const { source_ref } = state.archive.ingestMessage({ ...tea.messages[0], occurred_at: new Date().toISOString() });
  state.db.runInTransaction(tx => state.scheduler.syncWatermarksInTx(tx, state.archive.pullChanges({ after_seq: 0, limit: 1 }).items));
  const scheduled = await call("conversations", { action: "run_now", scope_key: source_ref.scope_key });
  assert.equal(scheduled.triggered, true);
  await until(() => state.ticks === 1);
  assert.match((await bridge.sendPanelMessage({ text: "我的待办" })).reply, /隔离待办/);
  assert.equal((await bridge.getSoulChatSnapshot()).can_compact, true);
  assert.equal((await bridge.compactMainSession()).ok, true);
  stall = true;
  const pending = bridge.sendPanelMessage({ text: "等待停止的模拟请求" });
  await until(() => mock.models.length && agent.status !== "idle", 5000);
  assert.equal((await bridge.getSoulChatSnapshot()).can_cancel, true);
  assert.equal((await bridge.cancelChat()).cancelled, true);
  wait.resolve();
  assert.equal((await pending).reply, "已停止本次生成。");
  stall = false;
  const next = await bridge.sendPanelMessage({ text: "继续模拟提问" });
  assert.equal(next.reply, "隔离测试回执");
  assert.equal((await bridge.getSoulChatSnapshot()).queued_count, 0);
} finally {
  wait.resolve();
  try { await root.fiber.dispose(); } finally { await close(mock.server); }
}
