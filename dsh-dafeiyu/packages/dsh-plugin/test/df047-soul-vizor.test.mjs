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

  const bundle = readFileSync(join(pkgRoot, "dist/vizor-bundle.js"), "utf8");
  const client = readFileSync(join(pkgRoot, "dist/client.js"), "utf8");
  assert.ok(!/VizorMoonhouse/i.test(bundle), "dist/vizor-bundle.js must NOT contain unused VizorMoonhouse font");
  assert.ok(!/VizorMoonhouse/i.test(client), "dist/client.js must NOT contain unused VizorMoonhouse font");
  assert.ok(bundle.includes("data-dafeiyu-soul-vizor"), "VIZOR CSS must be gated behind data-dafeiyu-soul-vizor");
});

test("DF-047: isolated real DSH 0.3.0-rc.5 + headless Edge — Work/Soul isolation, 6 Dafeiyu jellyfish, fused chrome & telemetry", () => {
  withDesktopProfile("df047", ({ launch }) => {
    const child = launch(join(import.meta.dirname, "df047-soul-vizor-host.mjs"), "run", 100000);
    assert.equal(child.status, 0, child.stdout + child.stderr);
    console.log(child.stdout.trim());
  });
});
