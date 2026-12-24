import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { withDesktopProfile } from "./support/desktop-profile.mjs";

test("Desktop pi-ai emits ZAI thinking.disabled for the configured group notes model", () =>
  withDesktopProfile("zai", ({ launch }) => {
    for (const phase of ["before", "after"]) {
      const child = launch(join(import.meta.dirname, "support", "zhipu-host.mjs"), phase, 30000);
      assert.equal(child.status, 0, child.stdout + child.stderr);
      console.log(child.stdout);
    }
  }));
