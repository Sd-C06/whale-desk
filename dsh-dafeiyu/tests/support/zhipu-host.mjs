import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { mockProvider, close } from "./mock-provider.mjs";
import { createLlmCaller } from "../../packages/dsh-plugin/dist/llm-bridge.js";
import { loadHostApi } from "../../packages/dsh-plugin/dist/host.js";

const native = createRequire(join(dirname(process.execPath), "resources", "app.asar", "dsh", "package.json"));
const pkg = name => import(pathToFileURL(native.resolve("@deepseek-ai/" + name)));
const root = new (await pkg("cordis")).Context();
const id = "glm-4.5-flash";
const bodies = [];
const mock = await mockProvider(body => {
  bodies.push(body);
  return '{"projects":[]}';
}, undefined, [id]);
try {
  const configured = process.argv[2] === "after";
  const providers = { zhipu: {
    api: "openai-completions", baseURL: mock.origin + "/" + id + "/v1", apiKeyEnv: "M0B_MOCK_KEY",
    reasoning: "off", compat: { thinkingFormat: "zai", supportsDeveloperRole: false,
      supportsStore: false, supportsUsageInStreaming: true },
    models: [{ id, contextWindow: 128000, maxTokens: 4096,
      ...(configured && { reasoningEfforts: { off: null, high: "high" } }) }],
  } };
  for (const [name, config = {}] of [["cordis-plugin-timer"], ["dsh-llm"],
    ["dsh-credentials-local", { dshHome: process.env.DSH_HOME, watch: false }], ["dsh-llm-pi-ai", { providers }]]) {
    const m = await pkg(name);
    await root.plugin(m.default ?? m, config).await();
  }
  const api = await loadHostApi();
  const caller = createLlmCaller(root, api, { group_notes: { provider: "zhipu", model: id } });
  const result = await caller.invoke("group_notes", '{"records":[[0,"10:00","A","测试"]]}');
  assert.equal(result.text, '{"projects":[]}');
  assert.equal(bodies.length, 1);
  const [{ model, thinking }] = bodies;
  console.log(JSON.stringify({ model, configured, thinking: thinking ?? null }));
  assert.deepEqual(thinking, configured ? { type: "disabled" } : undefined);
} finally {
  await root.fiber.dispose();
  await close(mock.server);
}
