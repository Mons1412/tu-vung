const test = require('node:test');
const assert = require('node:assert/strict');
const {
  BrowserPiperClient, voiceIdForLocale, defaultProvider,
  normalizedText, MAX_CHARS, modelDownloadMessage
} = require('../reading-piper-browser.js');

function makeClient() {
  const workers = [];
  class FakeWorker {
    constructor(url) { this.url = url; this.listeners = {}; this.messages = []; this.terminated = 0; workers.push(this); }
    addEventListener(type, handler) { (this.listeners[type] ||= new Set()).add(handler); }
    removeEventListener(type, handler) { this.listeners[type]?.delete(handler); }
    postMessage(value) { this.messages.push(value); }
    terminate() { this.terminated++; }
    emit(type, data) { for (const fn of this.listeners[type] || []) fn(type === 'message' ? {data} : {}); }
  }
  const fakeContext = {
    state: 'running', destination: {}, resumes: 0,
    resume() { this.resumes++; return Promise.resolve(); },
    decodeAudioData() { return Promise.resolve({valid:true}); },
    createBufferSource() { return {
      connect() {}, disconnect() {}, start() {this.started = true;},
      stop() { this.onended?.(); }
    }; },
    close() { return Promise.resolve(); }
  };
  const client = new BrowserPiperClient({
    workerFactory: url => new FakeWorker(url),
    workerUrl: () => 'https://vocamini.test/browser_piper_dist/piper-worker.js',
    contextFactory: () => fakeContext
  });
  return { workers, client, fakeContext };
}
// Worker code receives runtime URL derived from website baseURI.
global.document = { baseURI: 'https://vocamini.test/' };

test('Netlify chooses browser but loopback preserves existing Piper Local', () => {
  assert.equal(defaultProvider({ hostname:'aquamarine-crepe-8d5904.netlify.app' }), 'browser');
  assert.equal(defaultProvider({ hostname:'127.0.0.1' }), 'local');
  assert.equal(defaultProvider({ hostname:'localhost' }), 'local');
});
test('US/UK use isolated explicit Piper voice IDs', () => {
  assert.equal(voiceIdForLocale('en-US'), 'en_US-kristin-medium');
  assert.equal(voiceIdForLocale('en-GB'), 'en_GB-alba-medium');
  assert.throws(() => voiceIdForLocale('en-AU'));
});
test('text bounds and first-use network consent are explicit', () => {
  assert.equal(MAX_CHARS, 1200);
  assert.equal(normalizedText('A  B\n C'), 'A B C');
  assert.throws(() => normalizedText('x'.repeat(1201)));
  assert.match(modelDownloadMessage('en-GB'), /Hugging Face/);
});
test('worker synthesis returns WAV and reuses same-accent session', async () => {
  const { workers, client } = makeClient();
  const p = client.synthesize('Hello world', 'en-US');
  assert.equal(workers.length,1);
  assert.equal(workers[0].messages[0].locale,'en-US');
  assert.equal(workers[0].messages[0].text,'Hello world');
  assert.match(workers[0].messages[0].runtimeBase,/^https:\/\/vocamini\.test\/browser_piper_dist\/runtime\/$/);
  const blob = new Blob([Buffer.alloc(100)], { type:'audio/x-wav' });
  workers[0].emit('message',{type:'result',id:1,audio:blob});
  assert.equal(await p,blob);
  const p2 = client.synthesize('Next', 'en-US');
  assert.equal(workers.length,1);
  workers[0].emit('message',{type:'result',id:2,audio:blob});
  assert.equal(await p2,blob);
  client.dispose();
});
test('switching accent terminates previous worker, avoiding wrong voice', async () => {
  const { workers, client } = makeClient();
  const blob = new Blob([Buffer.alloc(100)],{type:'audio/x-wav'});
  const a = client.synthesize('Hello','en-US');
  workers[0].emit('message',{type:'result',id:1,audio:blob});
  await a;
  const b = client.synthesize('Hello','en-GB');
  assert.equal(workers.length,2);
  assert.equal(workers[0].terminated,1);
  workers[1].emit('message',{type:'result',id:2,audio:blob});
  await b;
  client.dispose();
});
test('aborting heavy inference terminates worker and rejects stale WAV', async () => {
  const {workers,client}=makeClient();
  const abort=new AbortController();
  const p=client.synthesize('Hello','en-US',{signal:abort.signal});
  abort.abort();
  await assert.rejects(p, e => e.name === 'AbortError');
  assert.equal(workers[0].terminated,1);
  client.dispose();
});
test('invalid worker WAV rejected; does not switch to noisy Web Speech', async()=>{
  const {workers,client}=makeClient();
  const p=client.synthesize('Hello','en-US');
  workers[0].emit('message',{type:'result',id:1,audio:new Blob([Buffer.alloc(50)],{type:'text/plain'})});
  await assert.rejects(p,/WAV/);
  client.dispose();
});
test('AudioContext unlocked synchronously and used for delayed playback',async()=>{
  const {client,fakeContext}=makeClient();
  client.unlock();
  assert.equal(fakeContext.resumes,1);
  const blob=new Blob([Buffer.alloc(70)],{type:'audio/x-wav'});
  const promise=client.play(blob);
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.ok(client.activeSource?.started);
  client.activeSource.onended();
  await promise;
  client.dispose();
});
