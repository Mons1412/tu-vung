/**
 * VocaMini Reading: auto-translate a settled text selection and play the
 * selected English passage using Piper Local (desktop) or Piper Browser (Netlify).
 * No microphone/Vosk/MFA/Youdao or browser speechSynthesis changes.
 * Selected text is sent to online translation automatically (existing behavior).
 * Piper speech is triggered only by an explicit 🔊 click.
 */
(function () {
  'use strict';

  const MAX_CHARS = 1200;
  const PIPER_URL = 'http://127.0.0.1:5511/api/reading/tts';
  const PIPER_TIMEOUT_MS = 60000;
  const TIMEOUT_MS = 15000;
  const AUTO_DELAY_MS = 280;
  const ACCENT_KEY = 'vocamini_pron_accent_v1';
  const BROWSER_MODEL_CONSENT_KEY = 'vocamini_piper_browser_consent_v1_';

  function normalizeSelection(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function parseTranslation(data) {
    if (!Array.isArray(data) || !Array.isArray(data[0])) return null;
    const translated = data[0]
      .filter(part => Array.isArray(part) && typeof part[0] === 'string')
      .map(part => part[0]).join('').trim();
    return translated || null;
  }

  function isRangeInside(range, root) {
    return !!(range && root &&
      root.contains(range.startContainer) &&
      root.contains(range.endContainer));
  }

  function initialAccent(storage) {
    try { return storage?.getItem(ACCENT_KEY) === 'en-GB' ? 'en-GB' : 'en-US'; }
    catch (_) { return 'en-US'; }
  }

  function preferredProvider(location) {
    if (!location) return 'local';
    return location?.hostname === 'localhost' || location?.hostname === '127.0.0.1' ? 'local' : 'browser';
  }

  function init() {
    const content = document.getElementById('reading-content-area');
    const panel = document.getElementById('reading-translation-panel');
    const original = document.getElementById('reading-selected-text');
    const output = document.getElementById('reading-translation-output');
    const status = document.getElementById('reading-translation-status');
    const retry = document.getElementById('btn-reading-translate-retry');
    const accent = document.getElementById('reading-tts-accent');
    const speakButton = document.getElementById('btn-reading-speak-selection');
    const stopButton = document.getElementById('btn-reading-stop-speech');
    const voiceStatus = document.getElementById('reading-tts-status');
    const close = document.getElementById('btn-reading-translate-close');
    const input = document.getElementById('reading-paste-input');
    if (!content || !panel || !original || !output || !status || !speakButton || !voiceStatus) return;
    // Insert provider switch without modifying the user's Reading HTML layout.
    // Auto picks Piper Local on loopback, Piper Browser on Netlify/HTTPS.
    const providerSelect = document.createElement?.('select');
    const provider = providerSelect || { value: 'local' };
    if (providerSelect && accent) {
      provider.id = 'reading-tts-provider';
      provider.className = 'form-select';
      provider.setAttribute('aria-label', 'Nguồn phát âm cho Reading');
      provider.title = 'Chọn nơi Piper chạy';
      provider.innerHTML = '<option value="auto">Tự chọn Local / Browser</option>'
        + '<option value="local">Piper Local (laptop)</option>'
        + '<option value="browser">Piper Browser (thiết bị này)</option>';
      provider.value = 'auto';
      accent.insertAdjacentElement?.('afterend', provider);
    }
    const privacyNote = panel.querySelector?.('small.reading-translation-status');
    if (privacyNote) privacyNote.textContent =
      'Khi bôi đen, đoạn được gửi tới dịch vụ dịch trực tuyến. '
      + 'Chỉ khi nhấn 🔊, Piper mới tạo tiếng: Local trên laptop, hoặc Browser ngay trên thiết bị. '
      + 'Piper Browser tải voice model từ Hugging Face lần đầu; nội dung câu không gửi lên máy chủ TTS.';
    if (privacyNote && document.createElement) {
      const credits = document.createElement('a');
      credits.href = './piper-voice-credits.html';
      credits.rel = 'noopener noreferrer';
      credits.target = '_blank';
      credits.textContent = ' Thông tin giọng đọc & giấy phép.';
      privacyNote.append?.(credits);
    }

    let selectedText = '';
    let controller = null;
    let requestSequence = 0;
    let autoTimer = null;
    let selectionTimer = null;
    let pointerDown = false;
    let speechSequence = 0;
    let speechAudio = null;
    let speechRequest = null;
    let speechTimeout = null;
    let speechAudioUrl = null;
    accent.value = initialAccent(window.localStorage);

    function abortTranslation() {
      requestSequence += 1;
      if (autoTimer !== null) clearTimeout(autoTimer);
      autoTimer = null;
      if (controller) controller.abort();
      controller = null;
    }

    function clearAudio() {
      if (speechAudio) {
        try { speechAudio.pause(); speechAudio.currentTime = 0; } catch (_) {}
        speechAudio = null;
      }
      if (speechAudioUrl) {
        URL.revokeObjectURL(speechAudioUrl);
        speechAudioUrl = null;
      }
    }

    function stopSpeech(clearMessage = true) {
      speechSequence += 1;
      if (speechRequest) {
        speechRequest.abort();
        speechRequest = null;
      }
      if (speechTimeout !== null) {
        clearTimeout(speechTimeout);
        speechTimeout = null;
      }
      clearAudio();
      window.VocaMiniPiperBrowser?.stop?.();
      if (stopButton) stopButton.hidden = true;
      speakButton.disabled = false;
      if (clearMessage) voiceStatus.textContent = '';
    }

    function clearPanel() {
      abortTranslation();
      stopSpeech();
      selectedText = '';
      panel.hidden = true;
      original.textContent = '';
      output.textContent = '';
      status.textContent = '';
      if (retry) retry.hidden = true;
      speakButton.disabled = false;
    }

    function getSelectedText() {
      const selection = window.getSelection?.();
      if (!selection || selection.isCollapsed || !selection.rangeCount) return '';
      const range = selection.getRangeAt(0);
      if (!isRangeInside(range, content)) return '';
      return normalizeSelection(selection.toString());
    }

    async function translate(text, sequence) {
      if (sequence !== requestSequence || text !== selectedText) return;
      controller = new AbortController();
      const activeController = controller;
      const timeout = setTimeout(() => activeController.abort(), TIMEOUT_MS);
      status.textContent = 'Đang dịch tự động…';
      output.textContent = '';
      if (retry) retry.hidden = true;
      try {
        const url = 'https://translate.googleapis.com/translate_a/single'
          + '?client=gtx&sl=en&tl=vi&dt=t&q=' + encodeURIComponent(text);
        const response = await fetch(url, {
          signal: activeController.signal, credentials: 'omit', cache: 'no-store'
        });
        if (!response.ok) throw new Error('translation request failed');
        const translated = parseTranslation(await response.json());
        if (!translated) throw new Error('invalid translation response');
        if (sequence !== requestSequence) return;
        output.textContent = translated;
        status.textContent = 'Bản dịch tham khảo (EN → VI). Hãy đối chiếu ngữ cảnh khi học.';
      } catch (_) {
        if (sequence !== requestSequence) return;
        status.textContent = activeController.signal.aborted
          ? 'Dịch quá thời gian. Bạn có thể thử lại.'
          : 'Không dịch được. Hãy kiểm tra mạng hoặc thử lại.';
        if (retry) retry.hidden = false;
      } finally {
        clearTimeout(timeout);
        if (sequence === requestSequence) controller = null;
      }
    }

    function requestAutoTranslation() {
      if (!selectedText || selectedText.length > MAX_CHARS) return;
      abortTranslation();
      const sequence = requestSequence;
      const text = selectedText;
      status.textContent = 'Đang chuẩn bị bản dịch…';
      autoTimer = setTimeout(() => {
        autoTimer = null;
        void translate(text, sequence);
      }, AUTO_DELAY_MS);
    }

    function updateSelection() {
      const next = getSelectedText();
      if (!next || next === selectedText) return;
      abortTranslation();
      stopSpeech();
      selectedText = next;
      panel.hidden = false;
      original.textContent = next;
      output.textContent = '';
      voiceStatus.textContent = '';
      if (retry) retry.hidden = true;
      speakButton.disabled = false;
      if (next.length > MAX_CHARS) {
        status.textContent = `Đã chọn ${next.length} ký tự. Hãy chọn tối đa ${MAX_CHARS} ký tự.`;
        speakButton.disabled = true;
      } else {
        requestAutoTranslation();
      }
    }

    // Allow drag selection without accidentally opening the old word-lookup popup.
    content.addEventListener('click', event => {
      if (getSelectedText()) {
        event.stopImmediatePropagation();
        event.stopPropagation();
      } else if (selectedText) {
        clearPanel();
      }
    }, true);

    content.addEventListener('mousedown', () => { pointerDown = true; });
    document.addEventListener('mouseup', () => {
      if (!pointerDown) return;
      pointerDown = false;
      updateSelection();
    });
    content.addEventListener('keyup', updateSelection);
    content.addEventListener('touchend', () => setTimeout(updateSelection, 50), { passive: true });
    document.addEventListener('selectionchange', () => {
      if (pointerDown) return;
      if (selectionTimer !== null) clearTimeout(selectionTimer);
      selectionTimer = setTimeout(() => {
        selectionTimer = null;
        if (!pointerDown) updateSelection();
      }, 450);
    });

    close?.addEventListener('click', clearPanel);
    retry?.addEventListener('click', () => {
      if (selectedText.length <= MAX_CHARS) requestAutoTranslation();
    });

    function finishPlayback(sequence, message) {
      if (sequence !== speechSequence) return;
      clearAudio();
      if (stopButton) stopButton.hidden = true;
      speakButton.disabled = false;
      if (message) voiceStatus.textContent = message;
    }

    async function speakPiper(text, locale, sequence) {
      const activeRequest = new AbortController();
      speechRequest = activeRequest;
      const timeout = setTimeout(() => activeRequest.abort(), PIPER_TIMEOUT_MS);
      speechTimeout = timeout;
      speakButton.disabled = true;
      if (stopButton) stopButton.hidden = false;
      voiceStatus.textContent = `Piper Local đang tạo giọng ${locale} trên CPU…`;
      try {
        const response = await fetch(PIPER_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'omit',
          cache: 'no-store',
          signal: activeRequest.signal,
          body: JSON.stringify({ text, locale })
        });
        if (sequence !== speechSequence) return;
        if (!response.ok) {
          let data = null;
          try { data = await response.json(); } catch (_) {}
          throw new Error(data?.error || `Piper HTTP ${response.status}`);
        }
        const blob = await response.blob();
        if (sequence !== speechSequence) return;
        if (blob.size < 44 || !/^audio\/(?:x-)?wav(?:;|$)/i.test(blob.type)) {
          throw new Error('Piper không trả về WAV hợp lệ.');
        }
        const objectUrl = URL.createObjectURL(blob);
        if (sequence !== speechSequence) {
          URL.revokeObjectURL(objectUrl);
          return;
        }
        speechAudioUrl = objectUrl;
        const audio = new Audio(objectUrl);
        speechAudio = audio;
        audio.volume = 0.85;
        audio.onended = () => finishPlayback(sequence, `Đã phát xong bằng Piper Local (${locale}).`);
        audio.onerror = () => finishPlayback(sequence, 'Không phát được WAV do Piper tạo.');
        voiceStatus.textContent = `Đang phát Piper Local (${locale}) — offline.`;
        await audio.play();
      } catch (error) {
        if (sequence !== speechSequence) return;
        if (activeRequest.signal.aborted) {
          finishPlayback(sequence, 'Piper tạo giọng quá lâu. Thử chọn câu ngắn hơn.');
        } else if (error?.name === 'TypeError') {
          finishPlayback(sequence,
            'Không kết nối được Piper Local tại 127.0.0.1:5511. Hãy chạy Piper trên cùng máy với Firefox.');
        } else {
          finishPlayback(sequence, `Lỗi Piper Local: ${error.message || 'không rõ nguyên nhân'}`);
        }
      } finally {
        clearTimeout(timeout);
        if (speechTimeout === timeout) speechTimeout = null;
        if (speechRequest === activeRequest) speechRequest = null;
      }
    }

    async function speakPiperBrowser(text, locale, sequence, client, activeRequest) {
      speechRequest = activeRequest;
      speakButton.disabled = true;
      if (stopButton) stopButton.hidden = false;
      voiceStatus.textContent = `Piper Browser đang tạo giọng ${locale} trên thiết bị…`;
      try {
        const wav = await client.synthesize(text, locale, {
          signal: activeRequest.signal,
          onProgress: ({ loaded, total }) => {
            if (sequence !== speechSequence) return;
            const amount = total > 0 ? `${Math.round(100 * loaded / total)}%` : `${(loaded / 1048576).toFixed(1)} MB`;
            voiceStatus.textContent = `Đang tải voice Piper Browser (${amount}) — lần đầu có thể khá lâu…`;
          }
        });
        if (sequence !== speechSequence) return;
        voiceStatus.textContent = `Đang phát Piper Browser (${locale}) — chạy trên thiết bị này.`;
        await client.play(wav, { signal: activeRequest.signal });
        finishPlayback(sequence, `Đã phát xong bằng Piper Browser (${locale}).`);
      } catch (error) {
        if (sequence !== speechSequence) return;
        if (error?.name === 'AbortError') {
          finishPlayback(sequence, 'Đã dừng Piper Browser.');
        } else {
          finishPlayback(sequence, `Piper Browser chưa phát được: ${error?.message || error}. `
            + 'Kiểm tra file build, dung lượng RAM và quyền tải model.');
        }
      } finally {
        if (speechRequest === activeRequest) speechRequest = null;
      }
    }

    speakButton.addEventListener('click', () => {
      if (!selectedText || selectedText.length > MAX_CHARS) return;
      const text = selectedText;
      const locale = accent.value === 'en-GB' ? 'en-GB' : 'en-US';
      stopSpeech();
      const sequence = speechSequence;
      const chosen = provider.value === 'auto' || !provider.value
        ? preferredProvider(window.location) : provider.value;
      if (chosen === 'browser') {
        const client = window.VocaMiniPiperBrowser;
        if (!client) {
          finishPlayback(sequence, 'Thiếu reading-piper-browser.js; hãy tải lại trang.');
          return;
        }
        try { client.unlock(); }
        catch (error) {
          finishPlayback(sequence, `Không mở được AudioContext: ${error.message}`);
          return;
        }
        // First download can be tens of MB over mobile data; require opt-in.
        const consentKey = BROWSER_MODEL_CONSENT_KEY + locale;
        let permitted = false;
        try { permitted = window.localStorage?.getItem(consentKey) === 'yes'; } catch (_) {}
        if (!permitted) {
          const message = `Piper Browser cần tải model ${locale} (hàng chục MB) từ Hugging Face lần đầu. `
            + 'Dữ liệu có thể tốn dung lượng 4G/5G. Tải và lưu trong trình duyệt?';
          if (!window.confirm?.(message)) {
            finishPlayback(sequence, 'Đã hủy tải voice Piper Browser.');
            return;
          }
          try { window.localStorage?.setItem(consentKey, 'yes'); } catch (_) {}
        }
        const request = new AbortController();
        void speakPiperBrowser(text, locale, sequence, client, request);
      } else {
        void speakPiper(text, locale, sequence);
      }
    });
    stopButton?.addEventListener('click', () => stopSpeech());
    accent?.addEventListener('change', () => stopSpeech());
    provider?.addEventListener?.('change', () => stopSpeech());

    // New articles and navigation discard stale requests and playback.
    if (typeof MutationObserver !== 'undefined') {
      const observer = new MutationObserver(() => clearPanel());
      observer.observe(content, { childList: true });
    }
    for (const id of ['btn-reading-back', 'btn-reading-new-session']) {
      document.getElementById(id)?.addEventListener('click', clearPanel);
    }

    // Keep v1's explicit plain-text drag-and-drop support.
    if (input) {
      input.addEventListener('dragover', event => {
        if (Array.from(event.dataTransfer?.types || []).includes('text/plain')) {
          event.preventDefault();
        }
      });
      input.addEventListener('drop', event => {
        const dropped = event.dataTransfer?.getData('text/plain');
        if (!dropped) return;
        event.preventDefault();
        input.setRangeText(dropped, input.selectionStart, input.selectionEnd, 'end');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
      });
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      normalizeSelection, parseTranslation, isRangeInside,
      MAX_CHARS, PIPER_URL, PIPER_TIMEOUT_MS, AUTO_DELAY_MS, preferredProvider
    };
  }
  if (typeof document !== 'undefined') document.addEventListener('DOMContentLoaded', init);
})();
