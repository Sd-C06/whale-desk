import assert from "node:assert/strict";
import test from "node:test";
import { evaluatePersonaTone, runSoulEvalSuite } from "../../../scripts/eval-soul.mjs";

test("DF-042 · offline 8-scenario Soul behavioral eval suite passes with 0 external calls and refuses unconfirmed live mode", async () => {
  assert.equal(evaluatePersonaTone("今天下雨啦，先把最重要的事处理完吧。").ok, true);
  assert.deepEqual(evaluatePersonaTone("您好，很高兴为你服务！").avoid_hits, ["您", "很高兴为你服务"]);

  await assert.rejects(
    () => runSoulEvalSuite({ mode: "live", confirmPaid: false }),
    /--confirm-paid/,
  );

  const report = await runSoulEvalSuite({ mode: "offline" });
  assert.equal(report.mode, "offline");
  assert.equal(report.total, 8);
  assert.equal(report.failed, 0, JSON.stringify(report.checks.filter(c => !c.passed), null, 2));
  assert.equal(report.passed, 8);
});
