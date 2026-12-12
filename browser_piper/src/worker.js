/** Browser Piper isolated worker; bundled by Vite. No backend service is contacted. */
import { TtsSession } from '@mintplex-labs/piper-tts-web';

const VOICES = Object.freeze({
  'en-US': 'en_US-kristin-medium',
  'en-GB': 'en_GB-alba-medium'
});
let session = null;
let sessionLocale = null;
let busy = false;

self.addEventListener('message', async ({ data }) => {
  if (!data || data.type !== 'synthesize') return;
  const { id, text, locale, runtimeBase } = data;
  if (busy) {
    self.postMessage({ type: 'error', id, message: 'Piper Browser đang bận.' });
    return;
  }
  if (typeof text !== 'string' || !text.trim() || text.length > 1200 || !Object.hasOwn(VOICES, locale)) {
    self.postMessage({ type: 'error', id, message: 'Yêu cầu đọc không hợp lệ.' });
    return;
  }
  busy = true;
  try {
    if (session && sessionLocale !== locale) throw new Error('Phải khởi tạo lại Worker khi đổi giọng.');
    if (!session) {
      const base = new URL(runtimeBase);
      // Never allow user-provided arbitrary external asset paths.
      if (base.origin !== self.location.origin || !base.pathname.endsWith('/browser_piper_dist/runtime/')) {
        throw new Error('Đường dẫn WASM không hợp lệ.');
      }
      const onProgress = e => {
        const loaded = Number(e?.loaded) || 0;
        const total = Number(e?.total) || 0;
        self.postMessage({ type: 'progress', id, loaded, total });
      };
      session = await TtsSession.create({
        voiceId: VOICES[locale],
        progress: onProgress,
        wasmPaths: {
          onnxWasm: base.href,
          piperData: new URL('piper_phonemize.data', base).href,
          piperWasm: new URL('piper_phonemize.wasm', base).href
        }
      });
      sessionLocale = locale;
    }
    const audio = await session.predict(text);
    self.postMessage({ type: 'result', id, audio });
  } catch (error) {
    self.postMessage({ type: 'error', id, message: String(error?.message || error) });
  } finally {
    busy = false;
  }
});
