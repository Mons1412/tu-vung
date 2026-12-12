import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, '../browser_piper_dist');
const target = join(dist, 'runtime');
const modules = join(here, 'node_modules');
const ort = join(modules, 'onnxruntime-web', 'dist');
const phon = join(modules, '@diffusionstudio', 'piper-wasm', 'build');
if (!existsSync(join(dist, 'piper-worker.js'))) throw new Error('Vite worker bundle missing.');
if (!existsSync(ort) || !existsSync(phon)) throw new Error('WASM packages missing: run npm install in browser_piper.');
mkdirSync(target, { recursive: true });
for (const name of readdirSync(ort).filter(x => /^ort-.*\.wasm$/.test(x))) copyFileSync(join(ort, name), join(target, name));
for (const name of ['piper_phonemize.data', 'piper_phonemize.wasm']) {
  const src = join(phon, name);
  if (!existsSync(src) || statSync(src).size < 10000) throw new Error(`Missing phonemizer runtime: ${src}`);
  copyFileSync(src, join(target, name));
}
const count = readdirSync(target).filter(x => x.endsWith('.wasm')).length;
if (count < 2) throw new Error('Missing ONNX Runtime wasm binaries.');
console.log(`Browser Piper build ready: ${dist}; ${count} WASM files plus phonemizer data.`);
