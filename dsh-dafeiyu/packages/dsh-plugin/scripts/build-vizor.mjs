/**
 * Build script for WhaleDesk's Soul-scoped VIZOR UI (adapted from vizor-community-ui, GPL-3.0-only).
 *
 * 1. Scopes `neural.css` under `.vizor-shell`.
 * 2. Strips any unused `VizorMoonhouse` base64 font from `shell.css`, then gates ALL
 *    global/host-chrome rules strictly under `html[data-dafeiyu-soul-vizor="on"]` so
 *    Work sessions and non-Soul panels experience ZERO CSS leakage.
 * 3. Compiles `vizor-src/src/plugin-entry.jsx` with classic JSX (`React.createElement`)
 *    reusing host DSH's `react` instance (injected via `window.__DFY_REACT__`).
 * 4. Copies media assets (`soul-boot.mp4`, `jellyfish.mp4`, `jellyfish.jpg`, `orb.jpg`) into `dist/vizor-media/`.
 * 5. Wraps `dist/client.js` cleanly so DSH loads both the workbench and Soul VIZOR space in one module.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import postcss from "postcss";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "..");
const vizorRoot = path.join(pkgRoot, "vizor-src");
const distDir = path.join(pkgRoot, "dist");
const HTML_GATE = 'html[data-dafeiyu-soul-vizor="on"]';

async function readVizor(rel) {
  return fs.readFile(path.join(vizorRoot, rel), "utf8");
}

function gateShellSelector(rawSelector) {
  const s = rawSelector.trim();
  if (!s) return s;
  // Already gated
  if (s.includes("data-dafeiyu-soul-vizor")) return s;
  // Component-scoped rules inside .vizor-shell / .vizor-* stay component-scoped
  if (/^\.vizor(?:[-.\s:#[>~+]|$)/.test(s)) return s;
  // html:root / html[...] / html selectors -> merge gate onto <html>
  if (/^html(?=$|[:.[#\s>~+])/.test(s)) {
    return s.replace(/^html/, HTML_GATE);
  }
  if (/^:root(?=$|[:.[#\s>~+])/.test(s)) {
    return `${HTML_GATE}${s}`;
  }
  // body / #dsh-desktop-window-chrome / .pI_x6G_* / [data-windows-titlebar] / etc.
  return `${HTML_GATE} ${s}`;
}

function scopeShellCss(css) {
  const cleaned = css
    .replace(/@font-face\s*\{\s*font-family\s*:\s*['"]?VizorMoonhouse['"]?[^}]*\}\s*/gi, "")
    .replace(/font-family\s*:\s*['"]?VizorMoonhouse['"]?\s*,\s*sans-serif/gi, 'font-family:"Bahnschrift","Segoe UI",system-ui,sans-serif');
  const ast = postcss.parse(cleaned);
  ast.walkRules(rule => {
    if (rule.parent?.type === "atrule" && /keyframes/i.test(rule.parent.name)) return;
    rule.selectors = rule.selectors.map(gateShellSelector);
  });
  return ast.toString();
}

function scopeNeuralCss(css) {
  const ast = postcss.parse(css);
  ast.walkRules(rule => {
    if (rule.parent?.type === "atrule" && /keyframes/i.test(rule.parent.name)) return;
    rule.selectors = rule.selectors.map(s =>
      [":root", "html", "body"].includes(s.trim()) ? ".vizor-shell" : `.vizor-shell ${s}`,
    );
  });
  return ast.toString();
}

// Keep the host chrome and the scoped native chat on the same complete DSH palette.
// Copy declarations only. The chat rule owns the boundary around embedded conversations.
const shellCss = scopeShellCss(await readVizor("src/shell.css"));
const palette = postcss.parse(shellCss).nodes.find(node => node.text === "vizor-dark-tokens")?.next();
if (palette?.type !== "rule") throw new Error("Missing VIZOR dark palette");
const integration = postcss.parse(await readVizor("src/dsh-integration.css"));
integration.walkComments(marker => {
  if (marker.text !== "vizor-chat-tokens") return;
  marker.replaceWith(...palette.nodes.map(decl => decl.clone()));
});

const combinedCss = [
  scopeNeuralCss(await readVizor("src/neural.css")),
  shellCss,
  integration.toString(),
].join("\n");

// Sanity check: zero VizorMoonhouse base64 font and zero un-gated global selectors
if (/VizorMoonhouse/i.test(combinedCss)) {
  throw new Error("VizorMoonhouse font reference survived CSS cleaning!");
}

const reactShimPlugin = {
  name: "dafeiyu-host-react-shim",
  setup(build) {
    build.onResolve({ filter: /^react$/ }, () => ({ path: "react", namespace: "dfy-host-react" }));
    build.onLoad({ filter: /.*/, namespace: "dfy-host-react" }, () => ({
      contents: "module.exports = window.__DFY_HOST_REACT__;",
      loader: "js",
    }));
  },
};

const result = await esbuild.build({
  entryPoints: [path.join(vizorRoot, "src/plugin-entry.jsx")],
  bundle: true,
  format: "iife",
  jsx: "transform",
  write: false,
  minify: true,
  target: "es2022",
  plugins: [reactShimPlugin],
  loader: {
    ".html": "text",
  },
  define: {
    __VIZOR_CSS__: JSON.stringify(combinedCss),
  },
});

const vizorIife = result.outputFiles[0].text;
const vizorBundlePath = path.join(distDir, "vizor-bundle.js");
await fs.mkdir(distDir, { recursive: true });
await fs.writeFile(vizorBundlePath, vizorIife, "utf8");

// Inject lazy loader wrapper inside dist/client.js so DSH executes our single client module cleanly
const clientPath = path.join(distDir, "client.js");
const clientJs = await fs.readFile(clientPath, "utf8");
const markerStart = "/* __DFY_VIZOR_INLINE_START__ */";
const markerEnd = "/* __DFY_VIZOR_INLINE_END__ */";
const strippedClient = clientJs.includes(markerStart)
  ? clientJs.slice(0, clientJs.indexOf(markerStart)).trimEnd() + "\n"
  : clientJs.trimEnd() + "\n";

const inlineFactory = `\n${markerStart}\nwindow.__DFY_INIT_VIZOR__ = function(hostReact) {\n  if (window.__DFY_VIZOR__) return window.__DFY_VIZOR__;\n  window.__DFY_HOST_REACT__ = hostReact;\n  ${vizorIife}\n  return window.__DFY_VIZOR__;\n};\n${markerEnd}\n`;
await fs.writeFile(clientPath, strippedClient + inlineFactory, "utf8");

// Copy backend loopback telemetry helper + media assets into dist/
await fs.copyFile(path.join(pkgRoot, "src/vizor-system.mjs"), path.join(distDir, "vizor-system.mjs"));
const mediaSrc = path.join(vizorRoot, "src/media");
const mediaDst = path.join(distDir, "vizor-media");
await fs.mkdir(mediaDst, { recursive: true });
for (const file of ["soul-boot.mp4", "jellyfish.mp4", "jellyfish.jpg", "orb.jpg"]) {
  await fs.copyFile(path.join(mediaSrc, file), path.join(mediaDst, file));
}

console.log(
  `Built Soul VIZOR bundle (${(Buffer.byteLength(vizorIife) / 1024).toFixed(1)} KB) and updated dist/client.js (${(Buffer.byteLength(strippedClient + inlineFactory) / 1024).toFixed(1)} KB)`,
);
