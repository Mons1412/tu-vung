# VocaMini — Piper Local TTS (Reading proof of concept)

**Scope:** Ubuntu 24.04, Intel CPU, Firefox. Piper runs separately from VocaMini's
existing backend/Vosk/MFA, so this integration does **not** touch the microphone,
recognition or forced alignment pipeline. Dictionary word audio remains unchanged.

## Architecture

```text
Firefox Reading (http://127.0.0.1:5500 or http://localhost:5500)
  ├─ select text → existing online EN→VI translation
  └─ click 🔊 → POST http://127.0.0.1:5511/api/reading/tts
                    └─ Piper Local → audio/wav → Firefox HTMLAudioElement
```

Piper runs on loopback **127.0.0.1:5511 only** (NOT LAN), and allows CORS from
`http://localhost:5500` and `http://127.0.0.1:5500`. Requests are POST JSON, size
bounded, cannot choose arbitrary model paths, and generate speech fully offline.
Speech does not automatically fall back to Youdao or Firefox/eSpeak; if Piper is
unavailable a helpful error is shown. Translation is still online, as before.

## 1. Requirements

- Ubuntu 24.04; `python3`, `python3-venv`, `python3 -m pip` inside venv.
- A working VocaMini Reading v2.0 on port **5500**. **No commit/push** required.
- First installation needs Internet to install Piper and download two model files.
- CPU only: NVIDIA GPU is neither used nor required.
- Sufficient disk for Piper dependencies plus two medium ONNX voices (sizes vary).

## 2. Install in a separate virtual environment

```bash
cd ~/Projects/tu-vung
python3 -m venv "$HOME/Projects/vocamini-piper/.venv"
"$HOME/Projects/vocamini-piper/.venv/bin/python" -m pip install --upgrade pip
"$HOME/Projects/vocamini-piper/.venv/bin/python" -m pip install 'piper-tts==1.9.0'
```

If `venv` is unavailable, install the distribution's python3-venv through your
usual system administration process after reviewing what it will change. Do not
install Piper into VocaMini's existing `.venv` or `vocamini-aligner` conda env.

## 3. Download two voice models once

```bash
PIPER_PY="$HOME/Projects/vocamini-piper/.venv/bin/python"
VOICE_DIR="$HOME/Projects/vocamini-piper/voices"
mkdir -p "$VOICE_DIR"
"$PIPER_PY" -m piper_tts.download_voices --data-dir "$VOICE_DIR" \
  en_US-hifi_tts_92-medium en_GB-alba-medium
```

Each voice requires BOTH `.onnx` and `.onnx.json` files in `VOICE_DIR`. Before
redistributing any model, download/read its `MODEL_CARD` and comply with its
attribution and dataset-specific terms:

- US: https://huggingface.co/rhasspy/piper-voices/tree/main/en/en_US/hifi_tts_92/medium
- UK: https://huggingface.co/rhasspy/piper-voices/tree/main/en/en_GB/alba/medium
- Licensing: https://github.com/OHF-Voice/piper1-gpl/blob/main/docs/LICENSING.md

This patch includes **no voice model** and no bundled Piper binary. The Piper
runtime is GPL-3.0-or-later; check obligations before redistribution.

## 4. Start the local Piper service in terminal 2

Your existing VocaMini backend stays running on port **5500**.

```bash
cd ~/Projects/tu-vung
"$HOME/Projects/vocamini-piper/.venv/bin/python" piper_local/tts_server.py
```

Expected readiness message:

```text
Piper Local sẵn sàng: http://127.0.0.1:5511/api/reading/tts/health
```

Test health:

```bash
curl -fsS http://127.0.0.1:5511/api/reading/tts/health
```

Synthesize a sample (do not guess performance; run this on your laptop):

```bash
curl --fail-with-body -sS -X POST \
  -H 'Content-Type: application/json' \
  --data '{"text":"Sleep is essential for our health.","locale":"en-US"}' \
  -o /tmp/vocamini-piper-us.wav \
  -w '\nHTTP %{http_code}; transfer %{time_total}s; bytes %{size_download}\n' \
  http://127.0.0.1:5511/api/reading/tts
file /tmp/vocamini-piper-us.wav
```

Playback via a local audio player (e.g. `aplay` if installed) or the default
Ubuntu GUI player. Avoid assuming the CPU generation time equals audio duration.

Repeat with `"locale":"en-GB"` and a different `-o` WAV path.

## 5. Reading UI

1. Open VocaMini in Firefox **on the same computer** at `http://localhost:5500`.
2. Close old tabs / refresh after Service Worker advances to cache v19.
3. In **Reading**, highlight a sentence; translation starts automatically.
4. Choose 🇺🇸/🇬🇧 in the existing locale selector, then click **🔊**.
5. Piper returns WAV locally; Firefox only plays the file, avoiding eSpeak's
   synthetic voice. **■ Dừng** cancels the browser request or stops playback.
6. Click a single dictionary word; previous single-word speech should remain.

**Phone note:** `127.0.0.1` on a phone means the phone itself. This setup does
NOT serve mobile devices, and does not expose the TTS service to your LAN. Do
not change binding to `0.0.0.0` merely to make it reachable from a phone.

## 6. Tests

```bash
cd ~/Projects/tu-vung
node --check reading-selection.js
node --test tests/reading-selection.test.cjs
python3 -m unittest discover -s piper_local -p 'test_*.py' -v
node --test tests/*.test.cjs
./.venv/bin/python -m unittest discover -s tests -p 'test_*.py' -v
```

`piper_local` unit tests mock voice synthesis and do **not** test the real voice
quality or latency. Run the curl and listening acceptance tests after model
installation. For performance, record wall-clock synthesis time and WAV duration
for the same paragraph in US/UK. Do not claim the audio is clear without listening.

## Troubleshooting and rollback

- **Missing `.onnx` / `.onnx.json`:** download the voice again; verify `VOICE_DIR`.
- **Connection refused 5511:** start `tts_server.py` and verify the health URL.
- **CORS:** use only `http://localhost:5500` or `http://127.0.0.1:5500` for
  VocaMini. Do not open `index.html` directly with `file://`.
- **Loading slow:** Piper loads two voices on startup and synthesizes one request
  at a time to limit CPU contention. A concurrent request receives HTTP 429;
  if you click Stop during synthesis, the browser cancels waiting for the WAV,
  but the already-started CPU calculation is not forcibly interrupted.
  Shorter selections may respond faster.
- **Audio output still crackles:** compare a saved WAV in the Ubuntu system
  player; if that WAV itself crackles, inspect Piper voice/input/output. If only
  Firefox crackles, inspect volume, audio system and browser decoding.
- **Rollback:** stop terminal 2 with Ctrl+C. To revert this patch, use
  `git apply --reverse --check <patch>` then `git apply --reverse <patch>` **only
  if no later changes overlap**. Keep the original VocaMini backend and models.

## Design limitations (v1)

- No local TTS on mobile yet; no network service publishing.
- CPU inference may be slow for 1,200 characters. This version creates one WAV
  per selection. Streaming/chunked playback is future work.
- No training or pronunciation quality scores; this is a **reference voice** only.
- TTS engine and two voices require a one-time download. The automatic
  translation feature is still provided by a separate online service.
