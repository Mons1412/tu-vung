"""Server contract tests: no Piper models or network needed."""
import http.client
import io
import json
import threading
import unittest
import wave
from pathlib import Path
from tempfile import TemporaryDirectory

from tts_server import (
    ALLOWED_ORIGINS, HEALTH, ENDPOINT, InputError, MAX_CHARS,
    PiperEngine, PiperHttpServer, VOICE_NAMES, clean_input, voice_paths,
)


class FakeVoice:
    def synthesize_wav(self, text, writer):
        writer.setnchannels(1)
        writer.setsampwidth(2)
        writer.setframerate(16000)
        writer.writeframes(b"\0\0" * max(100, len(text) * 40))


class TestPiperLocal(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        engine = PiperEngine({locale: FakeVoice() for locale in VOICE_NAMES})
        cls.server = PiperHttpServer(("127.0.0.1", 0), engine)
        cls.worker = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.worker.start()
        cls.port = cls.server.server_port

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.worker.join(timeout=3)

    def request(self, method, path, data=None, origin="http://localhost:5500", headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=4)
        hdr = {"Origin": origin} if origin is not None else {}
        hdr.update(headers or {})
        if data is not None:
            if isinstance(data, dict):
                data = json.dumps(data).encode("utf-8")
            hdr.setdefault("Content-Type", "application/json")
        try:
            conn.request(method, path, body=data, headers=hdr)
            response = conn.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            conn.close()

    def test_health_reports_voice_map(self):
        status, headers, body = self.request("GET", HEALTH)
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), "http://localhost:5500")
        self.assertEqual(json.loads(body)["voices"], ["en-US", "en-GB"])

    def test_piper_returns_valid_wav(self):
        status, headers, body = self.request("POST", ENDPOINT, {"text": "Sleep is essential.", "locale": "en-GB"})
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "audio/wav")
        with wave.open(io.BytesIO(body), "rb") as wav:
            self.assertEqual(wav.getnchannels(), 1)
            self.assertEqual(wav.getsampwidth(), 2)
            self.assertEqual(wav.getframerate(), 16000)
            self.assertGreater(wav.getnframes(), 0)

    def test_rejects_untrusted_origins_and_host(self):
        status, headers, _ = self.request("POST", ENDPOINT, {"text": "hi", "locale": "en-US"}, "https://bad.example")
        self.assertEqual(status, 403)
        self.assertNotIn("Access-Control-Allow-Origin", headers)
        status, _, _ = self.request("GET", HEALTH, headers={"Host": "evil.example"})
        self.assertEqual(status, 403)

    def test_options_allows_only_local_site(self):
        status, headers, _ = self.request("OPTIONS", ENDPOINT, headers={"Access-Control-Request-Method": "POST"})
        self.assertEqual(status, 204)
        self.assertEqual(headers["Access-Control-Allow-Headers"], "Content-Type")
        status, _, _ = self.request("OPTIONS", ENDPOINT, origin="https://bad.example")
        self.assertEqual(status, 403)

    def test_request_validation(self):
        for body, expected in [
            ({"text": "", "locale": "en-US"}, 400),
            ({"text": "x" * (MAX_CHARS + 1), "locale": "en-US"}, 400),
            ({"text": "Hello", "locale": "en-AU"}, 400),
            ({"text": "A\x00B", "locale": "en-GB"}, 400),
            ({"text": 123, "locale": "en-GB"}, 400),
        ]:
            with self.subTest(body=repr(body)[:40]):
                status, _, _ = self.request("POST", ENDPOINT, body)
                self.assertEqual(status, expected)
        status, _, _ = self.request("POST", ENDPOINT, b"bad json")
        self.assertEqual(status, 400)
        status, _, _ = self.request("POST", ENDPOINT, b"{}", headers={"Content-Type": "text/plain"})
        self.assertEqual(status, 415)
        status, _, _ = self.request("POST", ENDPOINT, b"x" * 9000)
        self.assertEqual(status, 413)

    def test_concurrent_synthesis_returns_busy_without_queue(self):
        self.server.engine.lock.acquire()
        try:
            status, _, body = self.request("POST", ENDPOINT,
                                           {"text": "Hello", "locale": "en-US"})
            self.assertEqual(status, 429)
            self.assertIn("Piper đang tạo giọng", json.loads(body)["error"])
        finally:
            self.server.engine.lock.release()

    def test_no_get_synthesis_endpoint(self):
        status, _, _ = self.request("GET", ENDPOINT + "?text=bad")
        self.assertEqual(status, 404)

    def test_voices_require_model_and_config(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            with self.assertRaises(FileNotFoundError):
                voice_paths(root)
            for name in VOICE_NAMES.values():
                (root / (name + ".onnx")).write_bytes(b"dummy")
                (root / (name + ".onnx.json")).write_text("{}")
            self.assertEqual(len(voice_paths(root)), 2)

    def test_clean_input_trims_and_checks_language(self):
        self.assertEqual(clean_input({"text": " Hello\nWorld ", "locale": "en-US"}), ("Hello World", "en-US"))
        with self.assertRaises(InputError):
            clean_input(None)


if __name__ == "__main__":
    unittest.main()
