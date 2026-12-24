import { cpSync, rmSync } from "node:fs";
import { join } from "node:path";

// Installed desktop profiles carry dist and room-assets, without the workspace root.
const project = "wallpaper-engine/dafeiyu-bedroom";
const dest = join(import.meta.dirname, "../dist", project);
rmSync(dest, { recursive: true, force: true });
cpSync(join(import.meta.dirname, "../../..", project), dest, { recursive:true });
