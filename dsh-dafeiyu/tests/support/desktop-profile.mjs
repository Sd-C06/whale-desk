import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export function withDesktopProfile(name, exercise) {
  const run = mkdtempSync(join(tmpdir(), "dafeiyu-" + name + "-"));
  const home = join(run, "dsh-home"), profile = join(home, "profiles", name);
  const user = join(run, "user"), temp = join(run, "tmp");
  const local = join(user, "AppData", "Local"), roaming = join(user, "AppData", "Roaming");
  for (const path of [profile, local, roaming, temp]) mkdirSync(path, { recursive: true });
  try {
    const packages = resolve(import.meta.dirname, "../..", "packages");
    for (const name of ["contracts", "archive", "scheduler", "memory", "brain", "gateway", "dsh-plugin"]) {
      const dir = join(packages, name);
      const files = name === "dsh-plugin" ? ["dist", "package.json", "cordis.patch.yml", "room-assets"] : ["dist", "package.json"];
      const dest = join(profile, "node_modules", "@dafeiyu", name);
      mkdirSync(dest, { recursive: true });
      for (const file of files) cpSync(join(dir, file), join(dest, file), { recursive: true });
    }
    const system = process.env.SystemRoot;
    const install = process.env.DSH_DESKTOP_INSTALL ?? "D:/Agent/DSH Desktop";
    const env = {
      SystemRoot: system, WINDIR: system, ComSpec: join(system, "System32", "cmd.exe"),
      SystemDrive: process.env.SystemDrive, PATH: join(system, "System32"), PATHEXT: ".COM;.EXE;.BAT;.CMD",
      HOME: user, USERPROFILE: user, LOCALAPPDATA: local, APPDATA: roaming, TMP: temp, TEMP: temp,
      DSH_HOME: home, DSH_PROFILE: name, DSH_AGENTS_HOME: join(user, ".agents"), DSH_TELEMETRY_DISABLED: "1",
      ELECTRON_RUN_AS_NODE: "1", M0B_MOCK_KEY: "local-synthetic", ELECTRON_LOG_FILE: join(run, "electron.log"),
      ...(process.env.DFY_ROOM_SCREENSHOT && { DFY_ROOM_SCREENSHOT: process.env.DFY_ROOM_SCREENSHOT }),
      ...(process.env.DFY_VIZOR_SCREENSHOT && { DFY_VIZOR_SCREENSHOT: process.env.DFY_VIZOR_SCREENSHOT }),
      M6_BROWSER: process.env.M6_BROWSER ?? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
    };
    function launch(host, phase, timeout = 120000) {
      const child = spawnSync(join(install, "DeepSeek Harness.exe"), ["--expose-internals", host, phase], {
        env, cwd: profile, windowsHide: true, encoding: "utf8", timeout, maxBuffer: 4 * 1024 * 1024,
      });
      if (child.error) throw child.error;
      return child;
    }
    return exercise({ launch, profile, run });
  } finally { rmSync(run, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}
