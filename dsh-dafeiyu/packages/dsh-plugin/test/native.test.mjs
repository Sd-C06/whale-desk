import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { withDesktopProfile } from "../../../tests/support/desktop-profile.mjs";

test("isolated Desktop 0.2.1-rc.2 ? M6-AC1 to AC5", () => {
  withDesktopProfile("m6", ({launch}) => {
    for (const phase of ["seed", "exercise"]) {
      const child = launch(join(import.meta.dirname, "native-host.mjs"), phase, 70000);
      assert.equal(child.status, 0, child.stdout + child.stderr);
      console.log(child.stdout.trim());
    }
  });
});
