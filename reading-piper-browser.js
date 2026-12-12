/**
 * VocaMini Reading — optional on-device Piper for Netlify/mobile.
 * No phonemization or model inference runs on the main thread.
 * Only worker downloads voice/model assets; text stays in this browser.
 * MIT library build is placed in ./browser_piper_dist/ by build steps.
 */
(function (root, create) {
  const api = create();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root && typeof document !== 'undefined') root.VocaMiniPiperBrowser = new api.BrowserPiperClient();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const MAX_CHARS = 1200;
  const DEFAULT_TIMEOUT_MS = 120000;
  const VOICES = Object.freeze({
    'en-US': 'en_US-kristin-medium',
    'en-GB': 'en_GB-alba-medium'
  });

  function isLocalVocaMini(hostname) {
    return hostname === 'localhost' || hostname === '127.0.0.1';
  }
  function defaultProvider(location) {
    return isLocalVocaMini(location?.hostname) ? 'local' : 'browser';
  }
  function voiceIdForLocale(locale) {
    if (!Object.prototype.hasOwnProperty.call(VOICES, locale)) throw new Error('Giọng đọc không được hỗ trợ.');
    return VOICES[locale];
  }
  function modelDownloadMessage(locale) {
    return `Piper Browser cần tải voice ${locale} (hàng chục MB) từ Hugging Face lần đầu. `
      + 'Thiết bị sẽ dùng dung lượng mạng và lưu model trong trình duyệt. Tiếp tục?';
  }
  function normalizedText(text) {
    const result = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (!result || result.length > MAX_CHARS) throw new Error(`Hãy chọn đoạn từ 1 đến ${MAX_CHARS} ký tự.`);
    return result;
  }
  function abortError() {
    const err = new Error('Đã hủy tạo giọng.');
    err.name = 'AbortError';
    return err;
  }

  class BrowserPiperClient {
    constructor(opts = {}) {
      this.workerFactory = opts.workerFactory || ((url) => new Worker(url, { type: 'module' }));
      this.workerUrl = opts.workerUrl || (() => new URL('browser_piper_dist/piper-worker.js', document.baseURI).href);
      this.contextFactory = opts.contextFactory || (() => {
        const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextCtor) throw new Error('Trình duyệt không hỗ trợ AudioContext.');
        return new AudioContextCtor();
      });
      this.worker = null;
      this.workerLocale = null;
      this.pending = null;
      this.requestId = 0;
      this.audioContext = null;
      this.activeSource = null;
      this.activePlayback = null;
    }

    /** Call synchronously from click handler to unlock audio on iOS Safari. */
    unlock() {
      if (!this.audioContext) this.audioContext = this.contextFactory();
      // resume() must be called during the user's gesture, not after inference.
      const pendingResume = this.audioContext.resume?.();
      pendingResume?.catch?.(() => {});
    }

    async synthesize(text, locale, { signal, onProgress, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
      const clean = normalizedText(text);
      voiceIdForLocale(locale);
      if (signal?.aborted) throw abortError();
      if (this.pending) throw new Error('Piper Browser đang xử lý một câu khác.');
      if (this.worker && this.workerLocale !== locale) this.resetWorker();
      if (!this.worker) {
        this.workerLocale = locale;
        this.worker = this.workerFactory(this.workerUrl());
      }
      const worker = this.worker;
      const id = ++this.requestId;
      return new Promise((resolve, reject) => {
        let done = false;
        let timer = null;
        const finish = (err, audio) => {
          if (done) return;
          done = true;
          if (timer !== null) clearTimeout(timer);
          signal?.removeEventListener?.('abort', onAbort);
          worker.removeEventListener('message', onMessage);
          worker.removeEventListener('error', onWorkerError);
          this.pending = null;
          if (err) reject(err); else resolve(audio);
        };
        const onAbort = () => {
          this.resetWorker();
          finish(abortError());
        };
        const onWorkerError = (event) => {
          this.resetWorker();
          finish(new Error('Piper Browser Worker bị lỗi. Kiểm tra assets, WASM và Console.'));
        };
        const onMessage = (event) => {
          const data = event?.data || {};
          if (data.id !== id) return;
          if (data.type === 'progress') {
            onProgress?.(data);
          } else if (data.type === 'error') {
            this.resetWorker();
            finish(new Error(String(data.message || 'Không tạo được giọng Piper Browser.')));
          } else if (data.type === 'result') {
            const blob = data.audio;
            if (!blob || !/^audio\/(?:x-)?wav(?:;|$)/i.test(blob.type || '') || blob.size < 44) {
              this.resetWorker();
              finish(new Error('Piper Browser không trả về WAV hợp lệ.'));
            } else finish(null, blob);
          }
        };
        this.pending = { id, abort: onAbort };
        worker.addEventListener('message', onMessage);
        worker.addEventListener('error', onWorkerError);
        signal?.addEventListener?.('abort', onAbort, { once: true });
        timer = setTimeout(() => {
          this.resetWorker();
          finish(new Error('Piper Browser xử lý quá lâu; hãy thử đoạn ngắn hơn.'));
        }, timeoutMs);
        try {
          worker.postMessage({ type: 'synthesize', id, text: clean, locale,
            runtimeBase: new URL('browser_piper_dist/runtime/', document.baseURI).href });
        } catch (error) {
          this.resetWorker();
          finish(error);
        }
      });
    }

    async play(blob, { signal } = {}) {
      if (!this.audioContext) throw new Error('Hãy bấm nút Nghe để cấp quyền phát âm thanh.');
      this.stopPlayback();
      if (signal?.aborted) throw abortError();
      const wav = await blob.arrayBuffer();
      const buffer = await this.audioContext.decodeAudioData(wav);
      if (signal?.aborted) throw abortError();
      if (this.audioContext.state !== 'running') await this.audioContext.resume();
      if (signal?.aborted) throw abortError();
      const source = this.audioContext.createBufferSource();
      source.buffer = buffer;
      source.connect(this.audioContext.destination);
      this.activeSource = source;
      return new Promise((resolve, reject) => {
        let finished = false;
        const finish = err => {
          if (finished) return;
          finished = true;
          signal?.removeEventListener?.('abort', onAbort);
          source.onended = null;
          try { source.disconnect(); } catch (_) {}
          if (this.activeSource === source) this.activeSource = null;
          if (this.activePlayback === finish) this.activePlayback = null;
          if (err) reject(err); else resolve();
        };
        const onAbort = () => {
          try { source.stop(); } catch (_) {}
          finish(abortError());
        };
        signal?.addEventListener?.('abort', onAbort, { once: true });
        source.onended = () => finish();
        this.activePlayback = finish;
        try { source.start(); }
        catch (error) { finish(error); }
      });
    }

    stopPlayback() {
      if (this.activeSource) {
        const source = this.activeSource;
        try { source.stop(); } catch (_) {}
        if (this.activePlayback) this.activePlayback(abortError());
      }
    }
    resetWorker() {
      const worker = this.worker;
      this.worker = null;
      this.workerLocale = null;
      try { worker?.terminate(); } catch (_) {}
    }
    stop() {
      this.pending?.abort?.();
      this.stopPlayback();
    }
    dispose() {
      this.stop();
      this.resetWorker();
      this.audioContext?.close?.().catch?.(() => {});
      this.audioContext = null;
    }
  }

  return {
    BrowserPiperClient, MAX_CHARS, VOICES, DEFAULT_TIMEOUT_MS,
    defaultProvider, voiceIdForLocale, modelDownloadMessage, normalizedText
  };
});
