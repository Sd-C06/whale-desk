import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { fixture_six_groups_tea_party as tea } from "@dafeiyu/contracts/testing";
import { processingSystemPrompts } from "@dafeiyu/brain";
import { fixtureModel, parseFixturePrompt } from "./support.mjs";

async function benchmark(t, transform = (reply) => reply, expectedExit = 0) {
  const fake = fixtureModel(),
    server = createServer(async (req, res) => {
      try {
        const bytes = [];
        for await (const piece of req) bytes.push(piece);
        const body = JSON.parse(Buffer.concat(bytes));
        assert.deepEqual(body.response_format, { type: "json_object" });
        assert.equal(body.messages[0].role, "system");
        assert.equal(body.messages[0].content, processingSystemPrompts[body.model]);
        const prompt = body.messages.at(-1).content;
        const reply = transform(await fake.invoke(body.model, prompt), body.model, parseFixturePrompt(prompt));
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            model: body.model,
            usage: reply.usage,
            choices: [{ message: { content: reply.text }, finish_reason: "stop" }],
          }),
        );
      } catch (e) {
        res.writeHead(500).end(String(e));
      }
    });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const script = fileURLToPath(new URL("./live-benchmark.mjs", import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [script], {
    env: {
      SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
      DAFEIYU_BENCH_URL: "http://127.0.0.1:" + server.address().port + "/chat/completions",
      DAFEIYU_BENCH_API_KEY: "synthetic",
      DAFEIYU_BENCH_GROUP_MODEL: "group_notes",
      DAFEIYU_BENCH_COORD_MODEL: "coordination",
    },
  }).then((result) => {
    assert.equal(expectedExit, 0);
    return result;
  }, (error) => {
    if (error.code !== expectedExit) throw error;
    return error;
  });
  const split = stdout.lastIndexOf("\n{\n");
  return {
    summary: JSON.parse(stdout.slice(split + 1)),
    runs: stdout.slice(0, split).trim().split(/\r?\n/).map((line) => JSON.parse(line)),
  };
}

test("benchmark reports provider usage per slot and twice the highest scope-day across both fixtures", async (t) => {
  let firstGroupCall = true;
  const { summary, runs } = await benchmark(t, (reply, slot, prompt) => {
    if (slot === "coordination") {
      return { ...reply, usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19,
        prompt_cache_hit_tokens: 3, prompt_cache_miss_tokens: 9 } };
    }
    Object.assign(reply.usage, firstGroupCall
      ? { prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 5 }
      : { prompt_cache_hit_tokens: 4, prompt_cache_miss_tokens: 1 });
    firstGroupCall = false;
    if (prompt.group === tea.policies[1].display_name) {
      // A second disputed field triggers the coordination slot on this fixture.
      const result = JSON.parse(reply.text);
      result.projects[0].fields.push({ source: 0, field_name: "location", value: "报告厅", confidence: "group_confirmed" });
      return { ...reply, text: JSON.stringify(result) };
    }
    return reply;
  });
  assert.equal(summary.status, "PASS");
  assert.equal(summary.rounds_completed, 3);
  assert.equal(summary.core_conflict_rate, 1);
  assert.equal(summary.old_notice_alert_rate, 1);
  assert.equal(summary.t2_pass_rate, 1);
  assert.equal(summary.t3_pass_rate, 1);
  assert.equal(summary.needle_captured_rate, 1);
  assert.equal(runs.length, 6);
  for (const slot of ["group_notes", "coordination"]) {
    const count = runs.reduce((n, run) => n + run.by_slot[slot].calls, 0);
    const [input, output] = slot === "group_notes" ? [5, 3] : [12, 7];
    assert.ok(count > 0);
    const hits = slot === "group_notes" ? 4 * (count - 1) : 3 * count;
    assert.deepEqual(summary.by_slot[slot], {
      calls: count, prompt_tokens: count * input, completion_tokens: count * output, total_tokens: count * (input + output),
      prompt_cache_hit_tokens: hits, prompt_cache_miss_tokens: count * input - hits,
      cache_hit_rate: hits / (count * input),
    });
  }
  const messages = runs.reduce((n, run) => n + run.messages, 0);
  const miss = runs.reduce((n, run) => n + run.calls + 8 * run.coordination_calls, 0) + 4;
  const hit = runs.reduce((n, run) => n + 4 * run.calls - run.coordination_calls, 0) - 4;
  assert.equal(summary.prompt_cache_hit_tokens, hit);
  assert.equal(summary.prompt_cache_miss_tokens, miss);
  assert.equal(summary.cache_hit_rate, hit / (hit + miss));
  assert.equal(summary.miss_tokens_per_1000_messages, Math.round(1000 * miss / messages));
  assert.equal(summary.first_round_usage.prompt_cache_hit_tokens,
    runs.filter(r => r.round === 1).reduce((n, r) => n + r.prompt_cache_hit_tokens, 0));
  const cohorts = summary.group_notes_cache_by_cohort;
  assert.equal(cohorts.first_request.calls, 1);
  assert.equal(cohorts.first_request.cache_hit_rate, 0);
  assert.ok(cohorts.cross_group.calls > 0);
  assert.ok(cohorts.same_group.calls > 0);
  assert.ok(cohorts.new_prefix.calls > 0);
  assert.equal(cohorts.cross_group.cache_hit_rate, 4 / 5);
  assert.equal(Object.values(cohorts).reduce((n, c) => n + c.calls, 0), summary.by_slot.group_notes.calls);
  const tokens = runs.reduce((n, run) => n + (run.calls - run.coordination_calls) * 8 + run.coordination_calls * 19, 0);
  assert.equal(summary.tokens_per_1000_messages, Math.round(1000 * tokens / messages));
  assert.equal(summary.proposed_daily_tokens_per_scope, 2 * Math.max(...runs.map((run) => run.max_scope_tokens)));
  assert.ok(summary.proposed_daily_tokens_per_scope > 0);
});

test("core conflict survives a missing survey project; a date needs the correct matter, value and citation", async (t) => {
  let round = 0;
  const { summary, runs } = await benchmark(t, (reply, slot, prompt) => {
    if (slot !== "group_notes") return reply;
    if (prompt.group_id === "gp_survey" && prompt.records.some((r) => r.text.includes("测绘实验室"))) {
      return { ...reply, text: '{"projects":[]}' };
    }
    if (prompt.records.some((r) => r.text === "改到周日")) {
      const result = JSON.parse(reply.text);
      const project = result.projects.find((p) => p.fields.some((f) => f.field_name === "date"));
      const [field] = project.fields;
      round++;
      if (round === 1) {
        result.projects.push({ ...project, title: "志愿者例会", aliases: [] });
        project.fields = [{ ...field, field_name: "status", value: "active" }];
        project.summary = "改到周日";
      } else if (round === 2) {
        field.source = prompt.records.find((r) => r.text.includes("定在哪天")).source;
      } else {
        field.value = "周六";
      }
      return { ...reply, text: JSON.stringify(result) };
    }
    return reply;
  }, 1);
  assert.equal(summary.status, "FAIL");
  assert.ok(summary.prompt_tokens > 0);
  assert.equal(summary.cache_hit_rate, null);
  assert.equal(summary.miss_tokens_per_1000_messages, null);
  assert.equal(summary.core_conflict_rate, 1);
  assert.equal(summary.t2_pass_rate, 1);
  assert.equal(summary.needle_captured_rate, 0);
  assert.equal(summary.t3_pass_rate, 0);
  for (const run of runs.filter((r) => r.fixture === "six_groups")) {
    assert.equal(run.ambiguous, false);
    assert.equal(run.needle_captured, null);
  }
  for (const run of runs.filter((r) => r.fixture === "collision_and_needle")) {
    assert.equal(run.ambiguous, true);
    assert.equal(run.needle_captured, false);
    assert.equal(run.old_notice_alert, true);
  }
});

test("benchmark keeps unreported usage and the uncalibrated budget null", async (t) => {
  const { summary } = await benchmark(t, (reply) => ({ ...reply, usage: null }));
  assert.equal(summary.status, "PASS");
  assert.equal(summary.by_slot.group_notes.total_tokens, null);
  assert.equal(summary.tokens_per_1000_messages, null);
  assert.equal(summary.proposed_daily_tokens_per_scope, null);
  assert.equal(summary.cache_hit_rate, null);
  assert.equal(summary.miss_tokens_per_1000_messages, null);
});

test("collision benchmark rejects a missing map assignment, a duplicate poster task or the other namesake", async (t) => {
  let round = 0;
  const { summary } = await benchmark(t, (reply, slot, prompt) => {
    if (slot !== "group_notes" || !prompt.records.some((r) => r.text.includes("负责地图"))) return reply;
    const result = JSON.parse(reply.text);
    const project = result.projects[0];
    round++;
    if (round === 1) project.todos = [];
    else if (round === 2) project.todos[0].title = "制作海报";
    else project.todos[0].assignee = "ps_fixture-lin-tea";
    return { ...reply, text: JSON.stringify(result) };
  }, 1);
  assert.equal(summary.t3_pass_rate, 0);
  assert.equal(summary.needle_captured_rate, 1);
  assert.equal(summary.old_notice_alert_rate, 1);
});

test("benchmark failure exposes only structured diagnostics from a malformed model reply", async (t) => {
  await assert.rejects(benchmark(t, (reply) => ({ ...reply, text: '{"projects": synthetic-private-payload}' })), (error) => {
    assert.equal(error.code, 1);
    assert.doesNotMatch(error.stdout + error.stderr, /synthetic|Bearer|Authorization/i);
    const diagnostic = JSON.parse(error.stderr.trim().split(/\r?\n/).find((line) => line.startsWith("{")));
    assert.deepEqual(diagnostic, {
      // The five independent conversations now finish their own attempt before the all-failed error.
      status: "ERROR", fixture: "six_groups", round: 1, calls: 5, last_slot: "group_notes",
      phase: "validation", http_status: 200, finish: "stop", reason: "invalid_json",
    });
    return true;
  });
});
