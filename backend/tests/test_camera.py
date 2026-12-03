"""Uji otomatis layanan koneksi cepat & StreamHub ESP32-CAM (tanpa perlu perangkat fisik)."""
import http.server
import os
import socketserver
import sys
import threading
import time

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import app as flask_app  # noqa: E402
from services import camera_service as CAM  # noqa: E402

FAKE_JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"


class MockEspState:
    active_streams = 0
    max_concurrent_streams = 0
    stream_requests = 0
    capture_calls = 0
    lock = threading.Lock()


class MockEspHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, format, *args):  # noqa: A002
        return

    def do_GET(self):  # noqa: N802
        path = self.path.split("?")[0]
        if path == "/capture":
            with MockEspState.lock:
                MockEspState.capture_calls += 1
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(FAKE_JPEG)))
            self.end_headers()
            self.wfile.write(FAKE_JPEG)
        elif path == "/stream":
            with MockEspState.lock:
                MockEspState.stream_requests += 1
                MockEspState.active_streams += 1
                MockEspState.max_concurrent_streams = max(
                    MockEspState.max_concurrent_streams, MockEspState.active_streams
                )
            try:
                self.send_response(200)
                self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
                self.end_headers()
                for _ in range(120):
                    part = (
                        b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: "
                        + str(len(FAKE_JPEG)).encode()
                        + b"\r\n\r\n"
                        + FAKE_JPEG
                        + b"\r\n"
                    )
                    self.wfile.write(part)
                    self.wfile.flush()
                    time.sleep(0.05)
            except OSError:
                pass
            finally:
                with MockEspState.lock:
                    MockEspState.active_streams -= 1
        else:
            self.send_response(404)
            self.end_headers()


class ThreadedTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True


def main():
    assert CAM.normalize_host("http://192.168.1.23/stream") == "192.168.1.23"
    assert CAM.normalize_host("192.168.1.23:81") == "192.168.1.23:81"
    assert CAM.normalize_host("esp32-cam.local") == "esp32-cam.local"
    assert CAM.normalize_host("bad host/path") == ""
    assert CAM.normalize_host("") == ""

    srv = ThreadedTCPServer(("127.0.0.1", 0), MockEspHandler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()

    try:
        host = f"127.0.0.1:{port}"
        client = flask_app.app.test_client()

        # 1) /api/health reports local=True
        r = client.get("/api/health")
        assert r.status_code == 200 and r.get_json()["local"] is True

        # 2) Direct zero-probe stream connect: 0 capture calls, 1 upstream stream request
        t0 = time.time()
        ctype, gen1 = CAM.open_stream_generator(host)
        elapsed = time.time() - t0
        assert "multipart/x-mixed-replace" in ctype
        assert elapsed < 1.0, f"Stream connect took too long: {elapsed:.2f}s"
        g1 = gen1()
        c1 = next(g1)
        assert b"\xff\xd8" in c1 and b"\xff\xd9" in c1
        assert MockEspState.capture_calls == 0, "Direct stream should NOT probe /capture"
        assert MockEspState.stream_requests == 1

        # 3) Second concurrent viewer shares the SAME upstream socket (max_concurrent_streams stays 1)
        _, gen2 = CAM.open_stream_generator(host)
        g2 = gen2()
        c2 = next(g2)
        assert b"\xff\xd8" in c2
        assert MockEspState.stream_requests == 1, f"Expected shared upstream stream, got {MockEspState.stream_requests}"
        assert MockEspState.max_concurrent_streams == 1

        # 4) Snapshot while streaming reads from relay cache (0 collision on /capture)
        snap = CAM.get_snapshot(host)
        assert snap[:2] == b"\xff\xd8"
        assert MockEspState.capture_calls == 0

        # 5) Immediate disconnect frees ESP32-CAM socket cleanly
        g1.close()
        g2.close()
        r = client.post(f"/api/camera/disconnect?ip={host}&now=1")
        assert r.status_code == 200 and r.get_json()["disconnected"] is True
        time.sleep(0.2)
        assert MockEspState.active_streams == 0, f"Stream leaked: {MockEspState.active_streams}"

        # 6) Snapshot when stream is stopped fetches /capture directly
        r = client.get(f"/api/camera/snapshot?ip={host}")
        # Clear cache timestamp check by verifying HTTP 200 valid JPEG
        assert r.status_code == 200 and r.data[:2] == b"\xff\xd8"

        # 7) local_lan_ips returns list
        assert isinstance(CAM.local_lan_ips(), list)

        print("ALL CAMERA TESTS PASSED")
    finally:
        srv.shutdown()
        srv.server_close()


if __name__ == "__main__":
    main()
