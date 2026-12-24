import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createArchiveService } from "@dafeiyu/archive";
import { registerPanel } from "../dist/panel-api.js";
import { createPhoneClient } from "../dist/phone-client.js";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "dfy-monitor-"));
  const archive = createArchiveService({ archive_db_path: join(dir, "a.db"), search_index_db_path: join(dir, "s.db"),
    attachments_root: dir, fts5_enabled: false });
  t.after(() => { archive.close(); rmSync(dir, { recursive: true, force: true }); });
  const stamp = new Date().toISOString();
  writeFileSync(join(dir, "config.status.json"), JSON.stringify({ at: stamp, account_id: "fixture-primary",
    window_control: { mode: "primary", updated_at: stamp } }));
  const routes = new Map();
  let monitor = { enabled: false, running: false };
  const phone = createPhoneClient({ fetchImpl: async (url, options) => {
    assert.equal(url, "http://127.0.0.1:47325/notifications/status");
    assert.equal(options.redirect, "error");
    if (!monitor) throw new Error("offline");
    return Response.json(monitor);
  } });
  registerPanel({ connection: { fetch: { register(r) { routes.set(r.path, r); } } } }, { archive },
    {}, {}, {}, undefined, dir, { phone });
  const get = async (suffix = "", status = 200) => {
    const path = "/api/dafeiyu/phone/notifications" + suffix;
    const route = routes.get(path.split("?")[0]);
    assert.deepEqual(route.methods, ["GET"]);
    const response = await route.fetch(new Request("http://127.0.0.1" + path));
    assert.equal(response.status, status);
    if (status === 200) assert.equal(response.headers.get("cache-control"), "no-store");
    return response.json();
  };
  return { get, archive, set: value => { monitor = value; } };
}

test("read-only workbench notification filters use opaque exact receiver keys even for zero rows", async t => {
  const { get, archive } = fixture(t);
  const empty = await get();
  assert.equal(empty.total, 0);
  assert.equal(empty.accounts[0].pc_receiver, true);
  const n = { receiver_account_ref: "fixture-secondary", device_ref: "fixture-device", title: "fixture-title",
    text: "fixture-body", parsed_body: "fixture-body", parsed_sender: null, notification_key: "fixture-key",
    observed_at: new Date().toISOString(), notification_when_ms: null, notification_updated_ms: 1000,
    source: "adb-notification", unread_count: 3, truncated: false };
  archive.ingestPhoneNotification(n);
  archive.ingestPhoneNotification({ ...n, notification_updated_ms: 1001, truncated: true, source: "webhook-notification" });
  const all = await get("?limit=1");
  assert.doesNotMatch(JSON.stringify(all), /fixture-|notification_key|content_hash/);
  assert.deepEqual(all.accounts.map(a => [a.pc_receiver,a.total,a.linked,a.truncated_pending,a.unmatched]),
    [[true,0,0,0,0],[false,2,0,1,1]]);
  assert.equal(all.items.length, 1);
  assert.equal(all.items[0].truncated, true);
  assert.equal(all.items[0].source, "webhook-notification");
  const [main, second] = all.accounts.map(a => "?receiver_account_ref=" + a.receiver_account_ref);
  assert.equal((await get(main)).total, 0);
  assert.equal((await get(second + "&status=linked")).total, 0);
  assert.equal((await get(second + "&status=truncated_pending")).total, 1);
  assert.equal((await get(second + "&status=unmatched")).total, 1);
  assert.equal((await get(second + "&offset=1")).items[0].source, "adb-notification");
  for (const suffix of ["?receiver_account_ref=absent", "?limit=51", "?status=unknown", "?offset=-1"])
    await get(suffix, 400);
  assert.equal(archive.phoneNotificationStats().total, 2);
});

test("monitor remains independent of archived history and exposes only status fields", async t => {
  const { get, set } = fixture(t);
  assert.equal((await get("/status")).monitor.enabled, false);
  set({ enabled: true, running: true, persistent_shell: true, consecutive_adb_errors: 2,
    next_interval_ms: 1000, poll_mode: "backoff", pending: 1, delivery_error: "private", serial: "private" });
  const { monitor } = await get("/status");
  assert.equal(monitor.poll_mode, "backoff");
  assert.equal(monitor.pending, 1);
  assert.equal(monitor.consecutive_adb_errors, 2);
  assert.equal(monitor.last_success_at, null);
  assert.doesNotMatch(JSON.stringify(monitor), /private/);
  set(null);
  assert.equal((await get("/status")).monitor, null);
  assert.deepEqual((await get()).items, []);
});
