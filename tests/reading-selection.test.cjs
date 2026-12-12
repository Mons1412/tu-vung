const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const {
  normalizeSelection, parseTranslation, isRangeInside,
  MAX_CHARS, PIPER_URL, PIPER_TIMEOUT_MS, AUTO_DELAY_MS
} = require('../reading-selection.js');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

test('normalizes selected text and parses translated segments', () => {
  assert.equal(normalizeSelection('  I  am\nreading\tEnglish.  '), 'I am reading English.');
  assert.equal(parseTranslation([[['Tôi đang ', 'I am '], ['đọc sách.', 'reading books.']]]), 'Tôi đang đọc sách.');
  assert.equal(parseTranslation({ result: 'wrong format' }), null);
  assert.equal(parseTranslation([[]]), null);
});

test('only accepts ranges fully inside Reading content', () => {
  const a = {}, b = {}, c = {};
  const root = { contains(node) { return node === a || node === b; } };
  assert.equal(isRangeInside({ startContainer: a, endContainer: b }, root), true);
  assert.equal(isRangeInside({ startContainer: a, endContainer: c }, root), false);
  assert.equal(isRangeInside(null, root), false);
});

test('selection and Piper TTS have bounded inputs', () => {
  assert.equal(MAX_CHARS, 1200);
  assert.match(PIPER_URL, /^http:\/\/127\.0\.0\.1:5511\/api\/reading\/tts$/);
  assert.ok(PIPER_TIMEOUT_MS >= 30000);
  assert.ok(AUTO_DELAY_MS >= 180);
});

function makeHarness(initialText = 'Sleep is essential for our health.', options = {}) {
  const handlers = {};
  const elementHandlers = {};
  const elements = {};
  const ids = [
    'reading-content-area', 'reading-translation-panel', 'reading-selected-text',
    'reading-translation-output', 'reading-translation-status',
    'btn-reading-translate-retry', 'reading-tts-accent',
    'btn-reading-speak-selection', 'btn-reading-stop-speech', 'reading-tts-status',
    'btn-reading-translate-close', 'reading-paste-input',
    'btn-reading-back', 'btn-reading-new-session'
  ];
  for (const id of ids) {
    elements[id] = {
      hidden: id === 'reading-translation-panel' || id === 'btn-reading-stop-speech',
      textContent: '', disabled: false, value: '',
      contains: () => true,
      addEventListener(type, fn) { (elementHandlers[id + ':' + type] ||= []).push(fn); },
      insertAdjacentElement(where, el) { elements[el.id] = el; }
    };
  }
  const selection = { value: initialText, isCollapsed: false, rangeCount: 1,
    getRangeAt: () => ({ startContainer: {}, endContainer: {} }),
    toString() { return this.value; }
  };
  const fetchCalls = [];
  const synth = { cancelCalls: 0, spoken: [],
    getVoices() { return [{ lang: 'en-US', name: 'American' }]; },
    cancel() { this.cancelCalls += 1; },
    speak(utterance) { this.spoken.push(utterance); }
  };
  const audios = [];
  function Audio(url) {
    this.url = url; this.pauseCount = 0; this.playCount = 0;
    this.pause = () => { this.pauseCount += 1; };
    this.play = () => { this.playCount += 1; return Promise.resolve(); };
    audios.push(this);
  }
  let nextBlobId = 0;
  const urls = { created: [], revoked: [] };
  const urlMock = {
    createObjectURL(blob) { const id = `blob:mock-${++nextBlobId}`; urls.created.push(id); return id; },
    revokeObjectURL(url) { urls.revoked.push(url); }
  };
  const doc = {
    createElement(tag) { return {
      hidden:false, value:'auto', id:'', className:'', title:'',
      setAttribute() {},
      addEventListener(type, fn) { (elementHandlers[this.id + ':' + type] ||= []).push(fn); }
    }; },
    getElementById(id) { return elements[id]; },
    addEventListener(type, fn) { (handlers[type] ||= []).push(fn); }
  };
  const ctx = {
    document: doc,
    window: { getSelection: () => selection, speechSynthesis: synth,
      location: { hostname: options.hostname || '127.0.0.1' },
      confirm: () => true,
      VocaMiniPiperBrowser: options.browserClient,
      localStorage: { getItem: (key) => key.startsWith('vocamini_piper_browser_consent_') ? 'yes' : 'en-US' } },
    Audio, URL: urlMock,
    fetch(url, opts) {
      fetchCalls.push({ url, opts });
      if (url === PIPER_URL) {
        if (options.piperPending) return new Promise(() => {});
        if (options.piperError) return Promise.reject(new TypeError('network error'));
        if (options.piper500) return Promise.resolve({ok:false, status:500,
          json:async()=>({error:'Piper không tổng hợp được âm thanh.'})});
        return Promise.resolve({ok:true, blob:async()=>({ size:512, type:'audio/wav' })});
      }
      return Promise.resolve({ ok: true,
        json: async () => [[[`VN(${new URL(url).searchParams.get('q')})`]]] });
    },
    setTimeout, clearTimeout, AbortController, MutationObserver: undefined, console
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'reading-selection.js'), 'utf8');
  vm.runInNewContext(source, ctx);
  (handlers.DOMContentLoaded || []).forEach(fn => fn());
  const fireDoc = (event, args = {}) => (handlers[event] || []).forEach(fn => fn(args));
  const fireEl = (id, event, args = {}) => (elementHandlers[id + ':' + event] || []).forEach(fn => fn(args));
  return { elements, selection, fetchCalls, synth, audios, urls, fireDoc, fireEl };
}

test('finishing highlight triggers one automatic translation without clicking translate', async () => {
  const h = makeHarness();
  h.fireEl('reading-content-area', 'mousedown');
  h.fireDoc('mouseup');
  assert.equal(h.elements['reading-translation-panel'].hidden, false);
  await delay(AUTO_DELAY_MS + 80);
  assert.equal(h.fetchCalls.length, 1);
  assert.equal(new URL(h.fetchCalls[0].url).searchParams.get('q'), 'Sleep is essential for our health.');
  assert.equal(h.elements['reading-translation-output'].textContent, 'VN(Sleep is essential for our health.)');
  h.fireDoc('selectionchange');
  await delay(490);
  assert.equal(h.fetchCalls.length, 1, 'do not re-translate same selection repeatedly');
});

test('selection change aborts an in-flight Piper synthesis', async () => {
  const h = makeHarness('first phrase', {piperPending:true});
  h.fireEl('reading-content-area', 'mousedown');
  h.fireDoc('mouseup');
  h.fireEl('btn-reading-speak-selection', 'click');
  assert.equal(h.fetchCalls[0].url, PIPER_URL);
  assert.equal(JSON.parse(h.fetchCalls[0].opts.body).text, 'first phrase');
  assert.equal(h.fetchCalls[0].opts.signal.aborted, false);
  h.selection.value = 'second phrase';
  h.fireEl('reading-content-area', 'mousedown');
  h.fireDoc('mouseup');
  assert.equal(h.fetchCalls[0].opts.signal.aborted, true);
  assert.equal(h.elements['btn-reading-stop-speech'].hidden, true);
  await delay(AUTO_DELAY_MS + 80);
  assert.equal(h.fetchCalls.length, 2);
  assert.equal(new URL(h.fetchCalls[1].url).searchParams.get('q'), 'second phrase');
});

test('Piper audio uses local endpoint, speaks full selection and respects UK/US', async () => {
  const h = makeHarness('Read this entire sentence');
  h.fireEl('reading-content-area', 'mousedown');
  h.fireDoc('mouseup');
  h.fireEl('btn-reading-speak-selection', 'click');
  await delay(10);
  assert.equal(JSON.parse(h.fetchCalls[0].opts.body).locale, 'en-US');
  assert.equal(JSON.parse(h.fetchCalls[0].opts.body).text, 'Read this entire sentence');
  assert.equal(h.audios[0].playCount, 1);
  assert.equal(h.synth.spoken.length, 0, 'No Firefox speechSynthesis fallback');
  assert.match(h.audios[0].url, /^blob:mock-/);
  h.elements['reading-tts-accent'].value = 'en-GB';
  h.fireEl('reading-tts-accent', 'change');
  assert.ok(h.urls.revoked.includes(h.audios[0].url), 'Old blob URL must be revoked');
  h.fireEl('btn-reading-speak-selection', 'click');
  await delay(10);
  assert.equal(JSON.parse(h.fetchCalls[1].opts.body).locale, 'en-GB');
  assert.equal(h.audios[1].playCount, 1);
  assert.ok(h.fetchCalls.every(c => c.url === PIPER_URL), 'Never send speech to Youdao');
});

test('Stop pauses audio and releases blob URLs', async () => {
  const h = makeHarness('Read and stop');
  h.fireEl('reading-content-area', 'mousedown');
  h.fireDoc('mouseup');
  h.fireEl('btn-reading-speak-selection', 'click');
  await delay(10);
  const url = h.audios[0].url;
  h.fireEl('btn-reading-stop-speech', 'click');
  assert.ok(h.audios[0].pauseCount >= 1);
  assert.ok(h.urls.revoked.includes(url));
  assert.equal(h.elements['btn-reading-stop-speech'].hidden, true);
});

test('Piper unreachable is reported clearly without noisy online or browser fallback', async () => {
  const h = makeHarness('Try local TTS', {piperError:true});
  h.fireEl('reading-content-area', 'mousedown');
  h.fireDoc('mouseup');
  h.fireEl('btn-reading-speak-selection', 'click');
  await delay(10);
  assert.match(h.elements['reading-tts-status'].textContent, /Không kết nối được Piper Local/);
  assert.equal(h.audios.length, 0);
  assert.equal(h.synth.spoken.length, 0);
  assert.equal(h.elements['btn-reading-speak-selection'].disabled, false);
});

test('Piper 500 response produces an error and never guesses success', async () => {
  const h = makeHarness('Try local TTS', {piper500:true});
  h.fireEl('reading-content-area', 'mousedown');
  h.fireDoc('mouseup');
  h.fireEl('btn-reading-speak-selection', 'click');
  await delay(10);
  assert.match(h.elements['reading-tts-status'].textContent, /Lỗi Piper Local/);
  assert.equal(h.audios.length, 0);
});

test('long selection is not sent to translator or Piper', async () => {
  const h = makeHarness('A'.repeat(MAX_CHARS + 1));
  h.fireEl('reading-content-area', 'mousedown');
  h.fireDoc('mouseup');
  await delay(AUTO_DELAY_MS + 80);
  assert.equal(h.fetchCalls.length, 0);
  assert.equal(h.elements['btn-reading-speak-selection'].disabled, true);
});

test('Reading v4 keeps translation, adds Piper Browser and retains local TTS', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'reading-selection.js'), 'utf8');
  assert.match(html, /id="btn-reading-speak-selection"/);
  assert.match(html, /id="reading-tts-accent"/);
  assert.match(html, /id="btn-reading-stop-speech"/);
  assert.match(html, /id="reading-tts-status"/);
  assert.doesNotMatch(html, /id="btn-reading-translate-selection"/);
  assert.match(sw, /const CACHE_NAME = "vocamini-cache-v24";/);
  assert.match(sw, /\.\/reading-selection\.js/);
  assert.match(js, /PIPER_URL/);
  assert.match(js, /speakPiperBrowser/);
  assert.match(html, /reading-piper-browser\.js/);
  assert.match(sw, /reading-piper-browser\.js/);
  assert.doesNotMatch(js, /dict\.youdao\.com/);
  assert.doesNotMatch(js, /new SpeechSynthesisUtterance/);
});


test('provider auto selects Browser on Netlify, Local on loopback', () => {
  const { preferredProvider } = require('../reading-selection.js');
  assert.equal(preferredProvider({ hostname:'aquamarine-crepe-8d5904.netlify.app' }), 'browser');
  assert.equal(preferredProvider({ hostname:'localhost' }), 'local');
  assert.equal(preferredProvider({ hostname:'127.0.0.1' }), 'local');
});


test('Netlify Reading invokes on-device Piper instead of localhost API', async () => {
  const calls = [];
  const browserClient = {
    unlock() { calls.push('unlock'); },
    stop() { calls.push('stop'); },
    synthesize(text, locale) { calls.push(['synth',text,locale]); return Promise.resolve({size: 128, type:'audio/wav'}); },
    play(blob) { calls.push(['play',blob.type]); return Promise.resolve(); }
  };
  const h = makeHarness('Sleep is important.', {
    hostname:'aquamarine-crepe-8d5904.netlify.app', browserClient
  });
  h.fireEl('reading-content-area','mousedown');
  h.fireDoc('mouseup');
  h.fireEl('btn-reading-speak-selection','click');
  await delay(20);
  assert.ok(calls.some(call => Array.isArray(call) && call[0] === 'synth'));
  assert.ok(calls.some(call => Array.isArray(call) && call[0] === 'play'));
  assert.equal(h.fetchCalls.filter(x => x.url === PIPER_URL).length,0,
    'Netlify must not fetch the laptop loopback Piper endpoint');
});
