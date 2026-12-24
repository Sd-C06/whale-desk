import { join } from "node:path";
export async function mountDesktopServices(root, pkg, home, mock, coordination) {
  const providers = {};
  for (const model of ["soul", "processor"]) providers["probe-" + model] = {
    api: "openai-completions", baseURL: mock.origin + "/" + model + "/v1", apiKeyEnv: "M0B_MOCK_KEY",
    models: [{ id: model, contextWindow: 200000, maxTokens: 2048 }] };
  const mounts = [
    ["cordis-plugin-timer"], ["dsh-llm"], ["dsh-agent-default-model", coordination],
    ["dsh-credentials-local", { dshHome: home, watch: false }], ["dsh-llm-pi-ai", { providers }],
    ["dsh-session"], ["dsh-session-projection"], ["dsh-session-persistence-jsonl", { root: join(home, "sessions"), compression: "none" }],
    ["dsh-storage"], ["dsh-storage-json", { root: join(home, "storage") }], ["dsh-storage-domain", { backend: "json" }],
    ["dsh-workspace"], ["dsh-system-prompt", { includeHarnessIdentity: false, includeRuntimeContext: false }],
    ["dsh-tools"], ["dsh-agent"], ["dsh-token-meter"], ["dsh-compaction-basic"], ["dsh-agent-loop", { agents: [] }],
    ["dsh-commands"], ["dsh-typert-registry"], ["dsh-api-remote-access"], ["dsh-fs-local"], ["dsh-attachment-local", { dshHome: home }],
    ["dsh-session-query-sqlite", { path: ":memory:", openAt: "never" }], ["dsh-host-webserver", { host: "127.0.0.1", port: 0 }],
    ["dsh-client-connection"], ["dsh-client-file-upload"], ["dsh-api-session-controller"], ["dsh-schedule"]
  ];
  for (const [name, config = {}] of mounts) { const m = await pkg(name); await root.plugin(m.default ?? m, config).await(); }

}
