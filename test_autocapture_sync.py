"""Uji otomatis fitur sinkronisasi real-time 10 menit (600 detik), persistensi Cloud+Lokal, anti-duplikasi, & keamanan Vercel."""
import json
import os
import shutil
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlparse

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import config as C  # noqa: E402
import app as flask_app  # noqa: E402
from services import backup_service as BK  # noqa: E402
from utils import preprocessing as PP  # noqa: E402


class _MockFirebaseState:
    def __init__(self):
        self.sensor = {}
        self.permanen = {}


class _MockHandler(BaseHTTPRequestHandler):
    state = None

    def log_message(self, fmt, *args):  # noqa: ARG002
        return

    def _send_json(self, code, payload):
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):  # noqa: N802
        parsed = urlparse(self.path)
        if parsed.path == "/kelompok2.json":
            if "shallow=true" in (parsed.query or ""):
                self._send_json(200, {k: True for k in self.state.sensor})
            else:
                self._send_json(200, self.state.sensor)
        elif parsed.path.startswith("/kelompok2/") and parsed.path.endswith(".json"):
            key = parsed.path[len("/kelompok2/"):-5]
            self._send_json(200, self.state.sensor.get(key))
        elif parsed.path == "/kelompok6_permanen.json":
            self._send_json(200, self.state.permanen)
        else:
            self._send_json(404, {"error": "not_found"})

    def do_PUT(self):  # noqa: N802
        parsed = urlparse(self.path)
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length).decode("utf-8")) if length else None
        if parsed.path.startswith("/kelompok6_permanen/") and parsed.path.endswith(".json"):
            key = parsed.path[len("/kelompok6_permanen/"):-5]
            self.state.permanen[key] = body
            self._send_json(200, body)
        else:
            self._send_json(404, {"error": "not_found"})


def main():
    tmp_dir = tempfile.mkdtemp(prefix="selada-autocap-test-")
    orig_cache = C.CACHE_DIR
    orig_cap_file = flask_app.CAPTURED_FILE
    orig_bk_latest = BK.BACKUP_LATEST
    orig_bk_dir = BK.BACKUP_DIR

    state = _MockFirebaseState()
    t1_ms = int(time.time() * 1000) - 5000
    k1 = PP.encode_push_time(t1_ms) + "abcdefghijkl"
    state.sensor[k1] = {"suhu": 29.4, "kelembapan_udara": 72.0, "kelembapan_tanah": 63.0, "pompa": 1}

    _MockHandler.state = state
    httpd = HTTPServer(("127.0.0.1", 0), _MockHandler)
    port = httpd.server_address[1]
    srv_thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    srv_thread.start()
    mock_fb_url = f"http://127.0.0.1:{port}/kelompok2.json"

    try:
        C.CACHE_DIR = tmp_dir
        flask_app.CAPTURED_FILE = os.path.join(tmp_dir, "captured_permanen.json")
        BK.BACKUP_LATEST = os.path.join(tmp_dir, "web_backup_latest.json")
        BK.BACKUP_DIR = os.path.join(tmp_dir, "backups")
        flask_app._sync_state.update({"last_sync_ms": 0, "last_sync_wib": None, "next_sync_ms": 0, "last_status": "standby", "last_error": None})

        client = flask_app.app.test_client()

        # 0) Default Auto-Sync harus OFF saat pertama kali dibuka, lalu aktifkan via /api/sync-status
        r0 = client.get("/api/sync-status")
        assert r0.status_code == 200 and r0.get_json()["enabled"] is False
        r0_on = client.post("/api/sync-status", json={"enabled": True})
        assert r0_on.status_code == 200 and r0_on.get_json()["enabled"] is True

        # 0b) Uji endpoint multi-device heartbeat
        rhb = client.post("/api/devices/heartbeat", json={"deviceId": "dev_test_1", "label": "Chrome · Windows", "page": "dashboard"})
        assert rhb.status_code == 200 and rhb.get_json()["count"] >= 1
        rdev = client.get("/api/devices")
        assert rdev.status_code == 200 and rdev.get_json()["count"] >= 1

        # 1) Siklus otomatis pertama (auto_10m) menarik data asli dari Firebase -> simpan ke Cloud + Lokal
        r1 = client.post("/api/captured/sync", json={"firebase_url": mock_fb_url, "trigger": "auto_10m", "force": False})
        j1 = r1.get_json()
        assert r1.status_code == 200 and j1["ok"] is True and j1["skipped"] is False, j1
        assert j1["cloud_saved"] is True and j1["local_saved"] is True
        assert j1["count"] == 1
        assert j1["sync"]["interval_sec"] == 600 and j1["sync"]["interval_ms"] == 600000
        assert j1["row"]["tanah"] == 63.0 and j1["row"]["pump"] is True and j1["row"]["kondisi"] == "Kering"
        assert j1["row"]["data_baru"] == 1
        assert "Siklus Otomatis 10 Menit" in j1["row"]["keterangan"]
        assert os.path.isfile(flask_app.CAPTURED_FILE)
        assert len(state.permanen) == 1

        # 2) Siklus otomatis kedua sebelum 10 menit berlalu -> harus di-skip (anti-duplikasi siklus)
        r2 = client.post("/api/captured/sync", json={"firebase_url": mock_fb_url, "trigger": "auto_10m", "force": False})
        j2 = r2.get_json()
        assert r2.status_code == 200 and j2["ok"] is True and j2["skipped"] is True, j2
        assert j2["reason"] == "already_captured_in_cycle"
        assert j2["count"] == 1 and len(state.permanen) == 1

        # 3) Tombol manual "Ambil Sekarang" (force=True) saat sensor belum berubah -> data_baru == 0 ("Sensor Tetap")
        time.sleep(1.1)
        r3 = client.post("/api/captured/sync", json={"firebase_url": mock_fb_url, "trigger": "manual", "force": True})
        j3 = r3.get_json()
        assert r3.status_code == 200 and j3["ok"] is True and j3["skipped"] is False, j3
        assert j3["count"] == 2 and len(state.permanen) == 2
        assert j3["row"]["data_baru"] == 0
        assert "Sensor Tetap" in j3["row"]["keterangan"]

        # 4) Sensor di Firebase berubah -> Ambil Sekarang -> data_baru == 1 ("Data Sensor Baru")
        time.sleep(1.1)
        t2_ms = int(time.time() * 1000)
        k2 = PP.encode_push_time(t2_ms) + "mnopqrstuvwx"
        state.sensor[k2] = {"suhu": 27.8, "kelembapan_udara": 75.0, "kelembapan_tanah": 71.5, "pompa": 0}
        r4 = client.post("/api/captured/sync", json={"firebase_url": mock_fb_url, "trigger": "manual", "force": True})
        j4 = r4.get_json()
        assert r4.status_code == 200 and j4["skipped"] is False and j4["count"] == 3
        assert j4["row"]["data_baru"] == 1 and j4["row"]["kondisi"] == "Normal" and j4["row"]["pump"] is False
        assert "Data Sensor Baru" in j4["row"]["keterangan"]

        # 5) Simulasi cold-start Vercel (file lokal hilang, hidrasi otomatis dari Firebase Cloud)
        os.remove(flask_app.CAPTURED_FILE)
        os.remove(BK.BACKUP_LATEST)
        shutil.rmtree(BK.BACKUP_DIR, ignore_errors=True)
        r5 = client.get(f"/api/captured?hydrate=1&firebase_url={mock_fb_url}")
        j5 = r5.get_json()
        assert r5.status_code == 200 and j5["count"] == 3
        assert os.path.isfile(flask_app.CAPTURED_FILE)

        # 6) Simulasi error koneksi Firebase -> mengembalikan 502 terstruktur, data lama aman, next_sync_ms tetap jalan
        r6 = client.post("/api/captured/sync", json={"firebase_url": "http://127.0.0.1:1/mati.json", "trigger": "manual", "force": True})
        j6 = r6.get_json()
        assert r6.status_code == 502 and j6["error"]["code"] == "firebase_unreachable"
        assert j6["error"]["data"]["sync"]["next_sync_ms"] > int(time.time() * 1000) - 5000
        r7 = client.get("/api/captured")
        assert r7.get_json()["count"] == 3

        # 7) Keamanan serverless Vercel -> scheduler background tidak boleh menyala saat IS_SERVERLESS=True
        orig_serverless = C.IS_SERVERLESS
        try:
            C.IS_SERVERLESS = True
            assert flask_app.start_auto_capture_scheduler() is False
        finally:
            C.IS_SERVERLESS = orig_serverless

        # 8) Uji Toggle Auto-Sync ON/OFF lewat GET/POST /api/sync-status
        gs = client.get("/api/sync-status")
        assert gs.status_code == 200 and gs.get_json()["enabled"] is True

        ps_off = client.post("/api/sync-status", json={"enabled": False})
        j_off = ps_off.get_json()
        assert ps_off.status_code == 200 and j_off["enabled"] is False and j_off["persisted"] is True
        assert os.path.isfile(os.path.join(tmp_dir, "sync_state.json"))

        # Saat Auto-Sync OFF, sync otomatis 10 menit, backup otomatis, dan kamera otomatis harus ditolak/dilewati
        t3_ms = int(time.time() * 1000)
        k3 = PP.encode_push_time(t3_ms) + "zzzzzzzzzzzz"
        state.sensor[k3] = {"suhu": 26.5, "kelembapan_udara": 70.0, "kelembapan_tanah": 72.0, "pompa": 0}
        r_skip = client.post("/api/captured/sync", json={"firebase_url": mock_fb_url, "trigger": "auto_10m", "force": False})
        j_skip = r_skip.get_json()
        assert r_skip.status_code == 200 and j_skip["skipped"] is True and j_skip["reason"] == "auto_sync_off"
        assert j_skip["count"] == 3, "Jumlah baris tidak boleh bertambah saat Auto-Sync OFF"

        bk_before = len(BK.list_rolling_backups())
        r_bk_skip = client.post("/api/backup", json={"reason": "sensor", "backup": {"capturedRows": []}})
        assert r_bk_skip.status_code == 200 and r_bk_skip.get_json().get("skipped") is True
        assert len(BK.list_rolling_backups()) == bk_before

        r_cam_snap = client.get("/api/camera/snapshot?ip=127.0.0.1:9999&auto=1")
        assert r_cam_snap.status_code == 409 and r_cam_snap.get_json()["error"]["code"] == "auto_sync_off"
        r_cam_disc = client.get("/api/camera/discover?auto=1")
        assert r_cam_disc.status_code == 200 and r_cam_disc.get_json().get("skipped") is True

        # 9) Proteksi Anti-Dummy: data standby (0,0,0) atau berpenanda dummy tidak boleh masuk ke cache/backup
        r_dummy_cap = client.post("/api/captured", json={"row": {"id": "cap_dummy", "t": int(time.time() * 1000), "tanah": 0, "suhu": 0, "udara": 0}})
        assert r_dummy_cap.status_code == 422 and r_dummy_cap.get_json()["error"]["code"] == "invalid_sensor_data"
        r_dummy_flag = client.post("/api/captured", json={"row": {"id": "cap_dummy2", "t": int(time.time() * 1000), "tanah": 70, "suhu": 28, "udara": 72, "is_dummy": True}})
        assert r_dummy_flag.status_code == 422 and r_dummy_flag.get_json()["error"]["code"] == "invalid_sensor_data"

        r_dummy_bk = client.post("/api/backup", json={"reason": "manual", "backup": {"isDummy": True, "capturedRows": [{"id": "d1", "t": 1700000009000, "tanah": 0, "suhu": 0, "udara": 0}]}})
        assert r_dummy_bk.status_code == 200 and r_dummy_bk.get_json().get("skipped") is True

        # Validasi file captured_permanen.json & web_backup_latest.json bebas dari entri dummy
        with open(flask_app.CAPTURED_FILE, encoding="utf-8") as cf:
            saved_rows = json.load(cf)
        assert len(saved_rows) == 3 and all(r["id"] not in ("cap_dummy", "cap_dummy2", "d1") for r in saved_rows)

        # 10) Kembalikan Auto-Sync ke ON dan pastikan status kembali aktif
        ps_on = client.post("/api/sync-status", json={"enabled": True})
        assert ps_on.status_code == 200 and ps_on.get_json()["enabled"] is True

        print("ALL AUTOCAPTURE 10M SYNC TESTS PASSED")
    finally:
        httpd.shutdown()
        C.CACHE_DIR = orig_cache
        flask_app.CAPTURED_FILE = orig_cap_file
        BK.BACKUP_LATEST = orig_bk_latest
        BK.BACKUP_DIR = orig_bk_dir
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_autocapture_sync_and_toggle():
    main()


if __name__ == "__main__":
    main()
