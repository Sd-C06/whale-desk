import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { withDesktopProfile } from "../../../tests/support/desktop-profile.mjs";

const pkgRoot = resolve(import.meta.dirname, "..");
const repoRoot = resolve(pkgRoot, "../../..");

test("DF-047: GPL-3.0 Corresponding Source & VizorMoonhouse removal compliance", () => {
  assert.ok(existsSync(join(repoRoot, "LICENSE")), "root LICENSE exists");
  assert.match(readFileSync(join(repoRoot, "LICENSE"), "utf8"), /GNU GENERAL PUBLIC LICENSE[\s\S]*Version 3/);
  assert.ok(existsSync(join(repoRoot, "THIRD_PARTY_NOTICES.md")), "THIRD_PARTY_NOTICES.md exists");
  assert.ok(existsSync(join(pkgRoot, "vizor-src/vendor/silk/LICENSE")), "vendor/silk/LICENSE exists");
  assert.ok(existsSync(join(pkgRoot, "vizor-src/vendor/silk/core.js")), "vendor/silk/core.js exists");
  assert.ok(existsSync(join(pkgRoot, "dist/vizor-bundle.js")), "dist/vizor-bundle.js built");
  assert.ok(existsSync(join(pkgRoot, "dist/vizor-media/jellyfish.mp4")), "dist/vizor-media/jellyfish.mp4 built");

  assert.deepEqual(readFileSync(join(pkgRoot, "dist/vizor-media/soul-boot.mp4")),
    readFileSync(join(pkgRoot, "vizor-src/src/media/soul-boot.mp4")));
  const bundle = readFileSync(join(pkgRoot, "dist/vizor-bundle.js"), "utf8");
  const client = readFileSync(join(pkgRoot, "dist/client.js"), "utf8");
  assert.ok(!/VizorMoonhouse/i.test(bundle), "dist/vizor-bundle.js must NOT contain unused VizorMoonhouse font");
  assert.ok(!/VizorMoonhouse/i.test(client), "dist/client.js must NOT contain unused VizorMoonhouse font");
  for (const source of [bundle, client, readFileSync(join(pkgRoot, "dist/vizor-system.mjs"), "utf8")]) {
    assert.doesNotMatch(source, /open-meteo|router\.project-osrm\.org|nominatim|ipwho\.is|geojs\.io|GeoGlobe|RouteParticleView|vz-weather-panel|vz-route-btn/i);
  }
  assert.doesNotMatch(bundle, /stage-tools/);
  assert.doesNotMatch(bundle, /(?<!\[aria-invalid=true\]):focus(?:-visible)?\s*\{[^}]*(?:#ff6b5f|255,\s*107,\s*95)/i, "non-error focus/focus-visible must NOT use red #ff6b5f");
  assert.doesNotMatch(bundle, /html\[data-dafeiyu-soul-vizor="on"\]:root\s*\{[^}]*--dsw-alias-bg-base/, "dark --dsw-alias-* tokens must NOT be applied to global html:root");
  assert.doesNotMatch(bundle, /(?:html\[data-dafeiyu-soul-vizor=['"]on['"]\]|body:has\(\.vizor-shell\))\s*\{[^}]*--dsw-specific-sidebar-(?:fill|tint)/, "sidebar --dsw-specific-sidebar-* tokens must NOT be set on global html or body");
  assert.ok(bundle.includes("data-dafeiyu-soul-frame"));
  assert.ok(bundle.includes("@scope (html[data-dafeiyu-soul-vizor="));
  assert.ok(!bundle.includes("vizor-chat-tokens"));
  const palette = readFileSync(join(pkgRoot,"vizor-src/src/shell.css"),"utf8").split("}")[0];
  const keys = [...palette.matchAll(/(--dsw-[\w-]+):/g)].map(m => m[1]);
  assert.ok(keys.length > 80);
  const chatRuleMatch = bundle.match(/:scope\[data-vizor-mode='chat'\]\s*\[data-conversation-scroll\][\s\S]*?&:not\(:has\(\[data-conversation-content\]\)\)[\s\S]*?\{([\s\S]*?)\}/);
  assert.ok(chatRuleMatch, "dist/vizor-bundle.js must contain the scoped chat dark-token rule block");
  const chatRuleBody = chatRuleMatch[1];
  for (const name of keys) assert.ok(chatRuleBody.includes(name + ":"), "Missing chat token in scoped chat rule: " + name);
  assert.doesNotMatch(chatRuleBody, /--dsw-specific-sidebar-/, "chat rule must NOT receive sidebar-only tokens");
  assert.doesNotMatch(bundle, /#dsh-desktop-window-chrome[^}]*--dsw-specific-sidebar-/, "non-sidebar chrome rule must NOT receive sidebar-only tokens");
  assert.ok(bundle.includes("data-dafeiyu-soul-vizor"), "VIZOR CSS must be gated behind data-dafeiyu-soul-vizor");
  assert.doesNotMatch(bundle, /dfy-tab:/, "DF-055: built vizor-bundle.js must contain ZERO dfy-tab: workbench jumps");
  assert.doesNotMatch(readFileSync(join(pkgRoot, "vizor-src/src/Shell.jsx"), "utf8"), /dfy-tab:/, "DF-055: Shell.jsx must contain ZERO dfy-tab: references");
  assert.doesNotMatch(readFileSync(join(pkgRoot, "vizor-src/src/DevDrawer.jsx"), "utf8"), /dfy-tab:/, "DF-055: DevDrawer.jsx must contain ZERO dfy-tab: references");
  assert.doesNotMatch(readFileSync(join(pkgRoot, "vizor-src/src/CommandPalette.jsx"), "utf8"), /dfy-tab:/, "DF-055: CommandPalette.jsx must contain ZERO dfy-tab: references");
});

for (const dpi of [150, 100]) {
  test("DF-050: isolated DSH 0.3.0-rc.5 + Edge at " + dpi + "% — navigation, fused chat, ledger, assistants and native restoration", () => {
    withDesktopProfile("df047", ({ launch }) => {
      const child = launch(join(import.meta.dirname, "df047-soul-vizor-host.mjs"), String(dpi), 360000);
      assert.equal(child.status, 0, child.stdout + child.stderr);
      const result = JSON.parse(child.stdout.trim().split("\n").at(-1));
      assert.equal(result.device_scale_factor, dpi / 100);
      assert.equal(result.sqlite_decisions_verified, 9);
      assert.equal(result.summary_sessions_observed, 0);
      assert.equal(result.work_isolated, true);
      assert.equal(result.boot_range_verified, true);
      assert.equal(result.telemetry_routes_verified, true);
      assert.deepEqual(result.narrow_heights_verified, [720,533]);
      assert.deepEqual(result.header_widths_verified, [940,1130]);
      for (const key of ["assistant_escape", "room_cancel_and_rollback", "send_guards", "sticky_and_tokens",
        "polling_paused", "native_clearance"]) assert.equal(result[key + "_verified"], true, key);
      assert.equal(result.nested_sessions_verified,5);
      for (const key of ["six_jellyfish","composer","nightstand","tray_cleanup","workbench_jump","palette_and_shortcuts","rail_preferences","dev_modes","voice_preview","room_settings_and_chat","tray_sqlite","inbox_workspace","channels_workspace","chat_clean_and_plugins","revolver_and_compact_stage","unified_three_level","settings_and_system","devices_workspace","zero_old_workbench_jumps","df056_pan_and_crumbs"])
        assert.equal(result[key + "_verified"],true,key);
      assert.equal(result.branch_switch_verified, true);
      assert.equal(result.room_transition_verified, true);
      assert.equal(result.fused_chat_verified, true);
      assert.equal(result.native_tabs_restored, true);
      console.log(child.stdout.trim());
    });
  });
}
