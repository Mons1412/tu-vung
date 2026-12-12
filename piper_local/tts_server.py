#!/usr/bin/env python3
"""VocaMini Piper Local TTS sidecar (CPU only, loopback only).

Separate from VocaMini's Vosk/MFA environment. Requires piper-tts==1.9.0 and
both voice models downloaded to a private user directory. No network is used
for inference; CORS grants only the local VocaMini dev origins.
"""
from __future__ import annotations

import argparse
import io
import json
import re
import sys
import threading
import time
import wave
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

HOST = "127.0.0.1"
PORT = 5511
MAX_CHARS = 1200
MAX_REQUEST_BYTES = 8192
MAX_WAV_BYTES = 24 * 1024 * 1024
VOICE_NAMES = {
    "en-US": "en_US-hifi_tts_92-medium",
    "en-GB": "en_GB-alba-medium",
}
ALLOWED_ORIGINS = frozenset(("http://localhost:5500", "http://127.0.0.1:5500"))
ENDPOINT = "/api/reading/tts"
HEALTH = "/api/reading/tts/health"


class InputError(ValueError):
    pass


class PiperBusyError(RuntimeError):
    pass


def clean_input(data: Any) -> tuple[str, str]:
    if not isinstance(data, dict):
        raise InputError("Dữ liệu JSON phải là object.")
    text = data.get("text")
    locale = data.get("locale")
    if not isinstance(text, str):
        raise InputError("Trường text phải là chuỗi.")
    # All C0 control characters, except ordinary whitespace, are invalid.
    if any(ord(ch) < 32 and ch not in "\n\r\t" for ch in text):
        raise InputError("Văn bản có ký tự điều khiển không hợp lệ.")
    text = re.sub(r"\s+", " ", text).strip()
    if not text or len(text) > MAX_CHARS:
        raise InputError(f"Chọn từ 1 đến {MAX_CHARS} ký tự để đọc.")
    if locale not in VOICE_NAMES:
        raise InputError("Giọng đọc chỉ nhận en-US hoặc en-GB.")
    return text, locale


def voice_paths(directory: Path) -> dict[str, Path]:
    paths = {locale: directory / (name + ".onnx") for locale, name in VOICE_NAMES.items()}
    missing = [str(path) for path in paths.values()
               if not path.is_file() or not Path(str(path) + ".json").is_file()]
    if missing:
        raise FileNotFoundError(
            "Thiếu voice model hoặc .onnx.json. Hãy tải bằng piper_tts.download_voices:\n"
            + "\n".join(missing)
        )
    return paths


class PiperEngine:
    """Load US/UK voices once and serialize synthesis on CPU."""

    def __init__(self, voices: dict[str, Any]):
        self.voices = voices
        self.lock = threading.Lock()

    @classmethod
    def load(cls, directory: Path) -> "PiperEngine":
        paths = voice_paths(directory)
        # Current Piper 1.9 API. The compatibility import also handles 1.8.
        try:
            from piper_tts import PiperVoice
        except ImportError:
            from piper import PiperVoice
        return cls({locale: PiperVoice.load(str(path), use_cuda=False)
                    for locale, path in paths.items()})

    def synthesize(self, text: str, locale: str) -> bytes:
        voice = self.voices[locale]
        stream = io.BytesIO()
        if not self.lock.acquire(blocking=False):
            raise PiperBusyError("Piper đang xử lý một yêu cầu khác.")
        try:
            with wave.open(stream, "wb") as writer:
                voice.synthesize_wav(text, writer)
        finally:
            self.lock.release()
        audio = stream.getvalue()
        if (len(audio) < 44 or len(audio) > MAX_WAV_BYTES or
                audio[:4] != b"RIFF" or audio[8:12] != b"WAVE"):
            raise RuntimeError("Piper trả về audio WAV không hợp lệ.")
        return audio


class PiperHttpServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address: tuple[str, int], engine: PiperEngine):
        self.engine = engine
        super().__init__(address, PiperHandler)


class PiperHandler(BaseHTTPRequestHandler):
    server_version = "VocaMiniPiper/1.0"
    # Don't reveal underlying Python version.
    sys_version = ""

    def _origin(self) -> str | None:
        return self.headers.get("Origin")

    def _origin_allowed(self) -> bool:
        origin = self._origin()
        return origin is None or origin in ALLOWED_ORIGINS

    def _host_allowed(self) -> bool:
        # Guard against browser DNS rebinding requests.
        host = self.headers.get("Host", "")
        return host in {f"127.0.0.1:{self.server.server_port}",
                        f"localhost:{self.server.server_port}"}

    def _begin(self, status: int, content_type: str, length: int) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(length))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Vary", "Origin")
        origin = self._origin()
        if origin in ALLOWED_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
        self.end_headers()

    def _json(self, status: int, obj: dict[str, Any]) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self._begin(status, "application/json; charset=utf-8", len(body))
        self.wfile.write(body)

    def _gate(self) -> bool:
        if not self._host_allowed() or not self._origin_allowed():
            self._json(HTTPStatus.FORBIDDEN, {"error": "Nguồn gọi API không được phép."})
            return False
        return True

    def do_OPTIONS(self) -> None:
        if not self._gate():
            return
        if self.path != ENDPOINT:
            self._json(HTTPStatus.NOT_FOUND, {"error": "Not found."})
            return
        self.send_response(HTTPStatus.NO_CONTENT)
        self.send_header("Access-Control-Allow-Origin", self._origin() or "http://localhost:5500")
        self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Vary", "Origin")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:
        if not self._gate():
            return
        if self.path != HEALTH:
            self._json(HTTPStatus.NOT_FOUND, {"error": "Not found."})
            return
        self._json(HTTPStatus.OK, {
            "status": "ready",
            "provider": "Piper Local",
            "voices": list(self.server.engine.voices),
            "max_chars": MAX_CHARS,
            "offline": True,
        })

    def do_POST(self) -> None:
        if not self._gate():
            return
        if self.path != ENDPOINT:
            self._json(HTTPStatus.NOT_FOUND, {"error": "Not found."})
            return
        if self.headers.get("Content-Type", "").split(";")[0].strip().lower() != "application/json":
            self._json(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, {"error": "Content-Type phải là application/json."})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_REQUEST_BYTES:
            self._json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": "Kích thước yêu cầu không hợp lệ."})
            return
        try:
            payload = json.loads(self.rfile.read(length))
            text, locale = clean_input(payload)
        except (UnicodeError, json.JSONDecodeError, InputError) as exc:
            msg = str(exc) if isinstance(exc, InputError) else "JSON không hợp lệ."
            self._json(HTTPStatus.BAD_REQUEST, {"error": msg})
            return
        start = time.monotonic()
        try:
            audio = self.server.engine.synthesize(text, locale)
        except PiperBusyError:
            self._json(HTTPStatus.TOO_MANY_REQUESTS,
                       {"error": "Piper đang tạo giọng. Hãy thử lại sau khi yêu cầu hiện tại hoàn thành."})
            return
        except Exception:
            # No raw Piper exception detail or paths in browser response.
            self.log_error("Piper synthesis failed (locale=%s)", locale)
            self._json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Piper không tổng hợp được âm thanh."})
            return
        self._begin(HTTPStatus.OK, "audio/wav", len(audio))
        try:
            self.wfile.write(audio)
        except (BrokenPipeError, ConnectionResetError):
            pass  # User clicked Stop while inference was running.
        self.log_message("Piper %s %d chars generated in %.3f s", locale,
                         len(text), time.monotonic() - start)


def main() -> int:
    parser = argparse.ArgumentParser(description="VocaMini Piper local CPU TTS service")
    parser.add_argument("--port", type=int, default=PORT, help="Local port (default 5511)")
    parser.add_argument("--voices-dir", type=Path,
                        default=Path.home() / "Projects" / "vocamini-piper" / "voices")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("Port phải nằm trong 1..65535.")
    try:
        engine = PiperEngine.load(args.voices_dir.expanduser())
        server = PiperHttpServer((HOST, args.port), engine)
    except (FileNotFoundError, ImportError, OSError, RuntimeError) as exc:
        print(f"Piper Local chưa khởi động: {exc}", file=sys.stderr)
        return 1
    print(f"Piper Local sẵn sàng: http://{HOST}:{args.port}{HEALTH}", flush=True)
    print("Chỉ hỗ trợ trình duyệt VocaMini trên cùng máy (127.0.0.1). Ctrl+C để dừng.", flush=True)
    try:
        server.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
