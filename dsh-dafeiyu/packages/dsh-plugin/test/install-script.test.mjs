import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const INSTALL_PS1 = join(REPO_ROOT, "install.ps1");

function runInstall(args) {
  const r = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", INSTALL_PS1, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    windowsHide: true,
    timeout: 60000,
  });
  assert.equal(r.status, 0, `install.ps1 failed (${r.status}):\nSTDOUT:\n${r.stdout}\nSTDERR:\n${r.stderr}`);
  return JSON.parse(r.stdout.trim());
}

test("DF-044 · install.ps1 dry-run, fresh link install, idempotent preserve, portable mode, and safe uninstall", { skip: process.platform !== "win32" }, () => {
  const sandbox = mkdtempSync(join(tmpdir(), "whaledesk-install-test-"));
  try {
    const dshHome = join(sandbox, "dsh-home");
    const localData = join(sandbox, "local-dafeiyu");
    const profileDir = join(dshHome, "profiles", "desktop");
    const portableRoot = join(sandbox, "portable-app");
    mkdirSync(profileDir, { recursive: true });

    // Pre-seed an existing DSH profile with another plugin to prove non-destructive merge
    const existingPkg = {
      name: "dsh-profile-desktop",
      private: true,
      dependencies: { "other-plugin": "^1.0.0" },
      dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "other-plugin"] } },
    };
    const existingYml = [
      "- id: other-plugin",
      "  name: \"other-plugin\"",
      "  config:",
      "    enabled: true",
      "",
    ].join("\n");
    writeFileSync(join(profileDir, "package.json"), JSON.stringify(existingPkg, null, 2) + "\n", "utf8");
    writeFileSync(join(profileDir, "cordis.patch.yml"), existingYml, "utf8");

    // 1. Dry-run writes nothing
    const dry = runInstall(["-Mode", "link", "-SkipBuild", "-DryRun", "-Json", "-DshHome", dshHome, "-LocalDataRoot", localData]);
    assert.equal(dry.dry_run, true);
    assert.equal(existsSync(join(localData, "credentials", "owner.token")), false);
    assert.equal(existsSync(join(profileDir, "node_modules", "@dafeiyu")), false);

    // 2. Fresh link install
    const fresh = runInstall(["-Mode", "link", "-SkipBuild", "-Json", "-DshHome", dshHome, "-LocalDataRoot", localData, "-GatewayPort", "47399"]);
    assert.equal(fresh.action, "install");
    assert.equal(fresh.gateway_url, "http://127.0.0.1:47399");
    assert.ok(fresh.backups.length >= 2, "must back up existing package.json and cordis.patch.yml");

    const ownerTok = readFileSync(join(localData, "credentials", "owner.token"), "utf8").trim();
    const clawTok = readFileSync(join(localData, "credentials", "clawbot.token"), "utf8").trim();
    assert.match(ownerTok, /^[a-f0-9]{64}$/);
    assert.match(clawTok, /^[a-f0-9]{64}$/);
    assert.notEqual(ownerTok, clawTok);

    for (const pkg of ["contracts", "archive", "scheduler", "memory", "brain", "gateway", "dsh-plugin"]) {
      const linkPath = join(profileDir, "node_modules", "@dafeiyu", pkg);
      assert.ok(existsSync(join(linkPath, "dist", "index.js")), `missing linked dist for ${pkg}`);
      assert.ok(lstatSync(linkPath).isSymbolicLink(), `${pkg} should be an NTFS junction`);
    }

    const pkgAfter = JSON.parse(readFileSync(join(profileDir, "package.json"), "utf8"));
    assert.equal(pkgAfter.dependencies["other-plugin"], "^1.0.0");
    assert.ok(pkgAfter.dependencies["@dafeiyu/dsh-plugin"].startsWith("link:"));
    assert.ok(pkgAfter.dsh.profile.bundles.includes("other-plugin"));
    assert.ok(pkgAfter.dsh.profile.bundles.includes("@dafeiyu/dsh-plugin"));

    const ymlAfter = readFileSync(join(profileDir, "cordis.patch.yml"), "utf8");
    assert.match(ymlAfter, /- id: other-plugin/);
    assert.match(ymlAfter, /- id: dafeiyu/);
    assert.match(ymlAfter, /gateway_port: 47399/);
    assert.ok(ymlAfter.includes(`owner_bearer_token: ${ownerTok}`));
    assert.ok(ymlAfter.includes(`clawbot_bearer_token: ${clawTok}`));

    // 3. Idempotent re-install preserves tokens and user-added optional YAML config keys
    const withCustom = ymlAfter.trimEnd() + "\n    group_notes:\n      provider: custom-p\n      model: m1\n";
    writeFileSync(join(profileDir, "cordis.patch.yml"), withCustom, "utf8");
    runInstall(["-Mode", "link", "-SkipBuild", "-Json", "-DshHome", dshHome, "-LocalDataRoot", localData, "-GatewayPort", "47321"]);
    assert.equal(readFileSync(join(localData, "credentials", "owner.token"), "utf8").trim(), ownerTok);
    const ymlRe = readFileSync(join(profileDir, "cordis.patch.yml"), "utf8");
    assert.equal((ymlRe.match(/^- id: dafeiyu$/gm) ?? []).length, 1, "must not duplicate dafeiyu block");
    assert.match(ymlRe, /gateway_port: 47321/);
    assert.match(ymlRe, /provider: custom-p/);
    assert.match(ymlRe, /model: m1/);

    // 4. Portable mode copies app payload and links into profile
    const portRes = runInstall(["-Mode", "portable", "-SkipBuild", "-Json", "-InstallRoot", portableRoot, "-DshHome", dshHome, "-LocalDataRoot", localData]);
    assert.equal(portRes.app_root, portableRoot);
    assert.ok(existsSync(join(portableRoot, "dsh-dafeiyu", "packages", "dsh-plugin", "dist", "wallpaper-engine", "dafeiyu-bedroom", "motion", "manifest.js")));
    assert.ok(existsSync(join(portableRoot, "qq-adapter", "deploy.ps1")));
    const pkgPortable = JSON.parse(readFileSync(join(profileDir, "package.json"), "utf8"));
    assert.ok(pkgPortable.dependencies["@dafeiyu/dsh-plugin"].includes(portableRoot.replace(/\\/g, "/")));

    // Seed fake user data file to verify uninstall never touches user data
    writeFileSync(join(profileDir, "dafeiyu", "state.sqlite3"), "keep-me", "utf8");

    // 5. Uninstall removes plugin hooks cleanly without deleting portable source or user data
    const un = runInstall(["-Uninstall", "-Json", "-DshHome", dshHome, "-LocalDataRoot", localData]);
    assert.equal(un.action, "uninstall");
    assert.equal(existsSync(join(profileDir, "node_modules", "@dafeiyu", "dsh-plugin")), false);
    assert.ok(existsSync(join(portableRoot, "dsh-dafeiyu", "packages", "dsh-plugin", "dist", "index.js")), "uninstall must never delete source target");
    assert.equal(readFileSync(join(profileDir, "dafeiyu", "state.sqlite3"), "utf8"), "keep-me", "uninstall must preserve user data");
    assert.equal(readFileSync(join(localData, "credentials", "owner.token"), "utf8").trim(), ownerTok, "uninstall must preserve tokens");

    const pkgUn = JSON.parse(readFileSync(join(profileDir, "package.json"), "utf8"));
    assert.equal(pkgUn.dependencies["other-plugin"], "^1.0.0");
    assert.equal(pkgUn.dependencies["@dafeiyu/dsh-plugin"], undefined);
    assert.equal(pkgUn.dsh.profile.bundles.includes("@dafeiyu/dsh-plugin"), false);
    assert.equal(pkgUn.dsh.profile.bundles.includes("other-plugin"), true);

    const ymlUn = readFileSync(join(profileDir, "cordis.patch.yml"), "utf8");
    assert.match(ymlUn, /- id: other-plugin/);
    assert.doesNotMatch(ymlUn, /- id: dafeiyu/);
  } finally {
    rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
});
