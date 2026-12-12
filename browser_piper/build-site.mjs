/** Publish only allowlisted VocaMini static assets, never local models or server code. */
import { existsSync, mkdirSync, cpSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const output = resolve(root, 'netlify_site');
const assets = [
  'index.html', 'style.css', 'app.js', 'manifest.json', 'sw.js',
  'icon-192.jpg', 'icon-512.jpg',
  'reading-selection.js', 'reading-selection.css', 'reading-piper-browser.js',
  'reading-mobile-select.js', 'reading-mobile-select.css',
  'piper-voice-credits.html',
  'pronunciation/recorder.js', 'pronunciation/accent-ipa.js',
  'pronunciation/word-insights.js', 'pronunciation/word-insights.css'
];
for (const name of assets) {
  if (!existsSync(join(root, name))) throw new Error('Missing frontend asset: ' + name);
}
if (!existsSync(join(root, 'browser_piper_dist', 'piper-worker.js')) ||
    !existsSync(join(root, 'browser_piper_dist', 'runtime', 'piper_phonemize.data'))) {
  throw new Error('Piper Browser worker/runtime missing: run npm run build --prefix browser_piper first.');
}
const html = readFileSync(join(root,'index.html'),'utf8');
if (!html.includes('reading-piper-browser.js') || !html.includes('reading-selection.js')) {
  throw new Error('VocaMini HTML missing Piper Browser script.');
}
rmSync(output, {recursive:true, force:true});
mkdirSync(output,{recursive:true});
for (const name of assets) {
  const dst = join(output,name);
  mkdirSync(dirname(dst),{recursive:true});
  cpSync(join(root,name),dst);
}
cpSync(join(root,'browser_piper_dist'),join(output,'browser_piper_dist'),{recursive:true});
console.log('Static Netlify site: '+output);
console.log('Only frontend assets and Piper Browser WASM are included. No Python, .venv, .git or downloaded voice models.');
