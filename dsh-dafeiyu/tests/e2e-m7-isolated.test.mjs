import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { withDesktopProfile } from "./support/desktop-profile.mjs";

const host = join(import.meta.dirname, "support", "m7-host.mjs");
const cases = [
  ["T1", "5,001 originals, three interrupted transactions and power loss before notification"],
  ["T2", "six groups, countdown, isolated boards, conflict and ownership"],
  ["T3", "same names, confirmation, forwarded contradiction, OCR replay and visible gap"],
  ["T4", "ledger-first owner chat and six source verification outcomes"],
  ["T5", "aggregated emergency, deadline, timeout, busy response and bounded redelivery"],
  ["T6", "switches, reservation expiry, paused ingestion and backlog controls"],
  ["T7", "confirmed review and read-only active-bank recall"],
  ["T10", "DF-002 archive-only discovery, explicit monitoring, naming and post-enable extraction"],
  ["T8", "six-month physical purge, replay suppression and permanent ledger"],
];
for (const [id, title] of cases) test(id + " · " + title, () => {
  withDesktopProfile("m7", ({ launch, run }) => {
    const phases = id === "T1" ? ["T1-seed", "T1-fault1104", "T1-fault1680", "T1-fault3984", "T1-cut", "T1-recover"] : [id];
    for (const phase of phases) {
      const child = launch(host, phase);
      assert.equal(child.status, phase === "T1-cut" ? 73 : 0, phase + "\n" + child.stdout + child.stderr);
      for (const line of child.stdout.split(/\r?\n/)) {
        if (/^T[15] (busy|startup)/.test(line)) console.log(line);
      }
      console.log(phase + (phase === "T1-cut" ? " exited before delivery" : " OK"));
    }
    if (id === "T5") {
      const repo = resolve(import.meta.dirname, "../..");
      for (const [exe, path, cases] of [
        [process.env.CLAWBOT_PYTHON ?? join(process.env.APPDATA, "uv/tools/astrbot/Scripts/python.exe"),
          "clawbot-adapter/test_conversation.py", ["ConversationTest.test_old_host_silently_backs_off_despite_inbound_wake", "ConversationTest.test_offline_reply_uses_original_private_conversation"]],
        [process.env.WECHAT_PYTHON ?? join(process.env.LOCALAPPDATA, "Dafeiyu/wechat/venv/Scripts/python.exe"),
          "wechat-adapter/test_gateway_compat.py", ["CaptureCompatTest.test_404_and_network_loss_do_not_interrupt_capture"]]
      ]) {
        const r = spawnSync(exe, ["-B", "-X", "utf8", join(repo, path), ...cases], {
          cwd: run, env: { ...process.env, ASTRBOT_ROOT: run },
          windowsHide: true, encoding: "utf8", timeout: 60000
        });
        if (r.error) throw r.error;
        assert.equal(r.status, 0, r.stdout + r.stderr);
        console.log(r.stderr.match(/Ran \d+ tests?[^\n]*/)?.[0]);
      }
    }
  });
});
