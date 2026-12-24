import { join } from "node:path";
export async function mountDesktopServices(root, pkg, home, mock, coordination) {
  const providers = {};
  for (const model of ["soul", "processor"]) providers["probe-" + model] = {
    api: "openai-completions", baseURL: mock.origin + "/" + model + "/v1", apiKeyEnv: "M0B_MOCK_KEY",
    models: [{ id: model, contextWindow: 200000, maxTokens: 2048 }] };
  const mounts = [
    ["cordis-plugin-timer"], ["dsh-llm"], ["dsh-agent-default-model", coordination],
    ["dsh-credentials-local", { dshHome: home, watch: false }], ["dsh-llm-pi-ai", { providers }],
    ["dsh-session-store"], ["dsh-session-persistence-jsonl", { root: join(home, "sessions"), compression: "none" }],
    ["dsh-session-data-persisted", {}, true], ["dsh-session-projection"],
    ["dsh-storage"], ["dsh-storage-json", { root: join(home, "storage") }], ["dsh-storage-domain", { backend: "json" }],
    ["dsh-workspace"], ["dsh-system-prompt", { includeHarnessIdentity: false, includeRuntimeContext: false }],
    ["dsh-tools"], ["dsh-tool-registry-native", {}, true], ["dsh-agent"], ["dsh-token-meter"], ["dsh-compaction-basic"], ["dsh-agent-loop", { agents: [] }],
    ["dsh-commands"], ["dsh-typert-registry"], ["dsh-api-remote-access"], ["dsh-api-gateway", {}, true],
    ["dsh-fs-local"], ["dsh-attachment-local", { dshHome: home }],
    ["dsh-session-query-sqlite", { path: ":memory:", openAt: "never" }], ["dsh-host-webserver", { host: "127.0.0.1", port: 0 }],
    ["dsh-client-connection"], ["dsh-host-authentication-token", { logoutRealm: "isolated-test" }, true],
    ["dsh-client-file-upload"], ["dsh-api-session-controller"], ["dsh-schedule"]
  ];
  for (const [name, config = {}, optional = false] of mounts) {
    let m;
    try { m = await pkg(name); } catch (e) {
      if (name === "dsh-session-store") m = await pkg("dsh-session");
      else if (optional) continue;
      else throw e;
    }
    await root.plugin(m.default ?? m, config).await();
  }
}

export async function exchangeAuthCookie(root, base) {
  let url;
  if (typeof root.connection.authenticatedUrl === "function") {
    url = root.connection.authenticatedUrl(base + "/connect");
  } else {
    const entries = [];
    root.emit("webserver/entry-url", base + "/connect", entries);
    url = entries[0]?.url;
  }
  if (!url) throw new Error("Unable to resolve DSH authenticated /connect URL");
  const exchange = await fetch(url, { redirect: "manual" });
  if (exchange.status !== 302 && exchange.status !== 303) {
    throw new Error("Unexpected /connect auth status: " + exchange.status);
  }
  return { status: exchange.status, cookie: exchange.headers.getSetCookie()[0].split(";")[0] };
}
