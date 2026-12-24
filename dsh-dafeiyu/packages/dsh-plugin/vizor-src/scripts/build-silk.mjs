/**
 * Rebuilds `src/silk-scene.html` from the GPL-3.0 Three.js core sources in `vendor/silk/`.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const silkDir = path.join(root, 'vendor/silk');

const [imports, core, render, motion] = await Promise.all([
  fs.readFile(path.join(silkDir, 'imports.js'), 'utf8'),
  fs.readFile(path.join(silkDir, 'core.js'), 'utf8'),
  fs.readFile(path.join(silkDir, 'render.js'), 'utf8'),
  fs.readFile(path.join(silkDir, 'motion.js'), 'utf8'),
]);

const result = await esbuild.build({
  stdin: {
    contents: [imports, core, render, motion].join('\n'),
    resolveDir: root,
  },
  bundle: true,
  write: false,
  format: 'iife',
  minify: true,
  target: 'es2022',
});

const html =
  '<!doctype html><html><head><meta charset="utf-8"><title>VIZOR · Blue-Gold Neural Silk</title>' +
  '<style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#000104}canvas{display:block;width:100%;height:100%}</style>' +
  '</head><body><canvas id="stage"></canvas><script>' +
  result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script') +
  '</script></body></html>';

await fs.writeFile(path.join(root, 'src/silk-scene.html'), html, 'utf8');
console.log(`Built src/silk-scene.html (${(Buffer.byteLength(html) / 1024).toFixed(1)} KB)`);
