"""Uji otomatis sistem auto-backup dan pemulihan saat berkas data rusak atau terhapus."""
import os
import shutil
import sys
import tempfile

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import config as C  # noqa: E402
import app as flask_app  # noqa: E402
from services import backup_service as BK  # noqa: E402


def main():
    tmp_dir = tempfile.mkdtemp(prefix="selada-bk-test-")
    orig_cache = C.CACHE_DIR
    orig_cap_file = flask_app.CAPTURED_FILE
    orig_bk_latest = BK.BACKUP_LATEST
    orig_bk_dir = BK.BACKUP_DIR

    try:
        C.CACHE_DIR = tmp_dir
        flask_app.CAPTURED_FILE = os.path.join(tmp_dir, "captured_permanen.json")
        BK.BACKUP_LATEST = os.path.join(tmp_dir, "web_backup_latest.json")
        BK.BACKUP_DIR = os.path.join(tmp_dir, "backups")

        client = flask_app.app.test_client()

        # 1) Simpan backup penuh (settings + captured + cnn + lstmTimeline)
        sample_row_1 = {"id": "cap_1", "t": 1700000001000, "tanah": 70.0, "suhu": 27.5, "udara": 68.0, "pump": False}
        r = client.post("/api/backup", json={
            "reason": "manual",
            "backup": {
                "settings": {"reportEmail": "yahyailham897@gmail.com", "reportEmail2": "mhdhafidz36998@gmail.com", "reportEmail3": "jaudahdariah86@gmail.com"},
                "capturedRows": [sample_row_1],
                "lastCnn": {"isLettuce": True, "leafWidthCm": 11.5, "maturityPct": 62},
                "lstmTimeline": {"startTs": 1700000000000, "slots": {"1": {"pct": 62, "leafCm": 11.5}}},
            },
        })
        assert r.status_code == 200 and r.get_json()["ok"] is True
        assert os.path.isfile(BK.BACKUP_LATEST)
        assert len(BK.list_rolling_backups()) >= 1

        # 2) Tambah data baru lewat /api/captured -> harus ikut terbackup dan tetap menjaga data lama
        r = client.post("/api/captured", json={"row": {"id": "cap_2", "t": 1700000002000, "tanah": 64.0, "suhu": 28.0, "udara": 66.0, "pump": True}})
        assert r.status_code == 200 and r.get_json()["count"] == 2

        # 3) Simulasikan captured_permanen.json terhapus -> GET /api/captured otomatis pulih dari backup
        os.remove(flask_app.CAPTURED_FILE)
        assert not os.path.exists(flask_app.CAPTURED_FILE)
        r = client.get("/api/captured")
        assert r.status_code == 200 and r.get_json()["count"] == 2
        assert os.path.isfile(flask_app.CAPTURED_FILE), "captured_permanen.json harus dipulihkan otomatis"

        # 4) Simulasikan web_backup_latest.json rusak/korup -> GET /api/backup pulih dari rolling backups/
        with open(BK.BACKUP_LATEST, "w", encoding="utf-8") as f:
            f.write("{CORRUPTED_JSON")
        r = client.get("/api/backup")
        assert r.status_code == 200
        res = r.get_json()
        assert res["available"] is True
        assert len(res["backup"]["capturedRows"]) == 2
        assert res["backup"]["lastCnn"]["leafWidthCm"] == 11.5

        # 5) Unduh JSON backup
        r = client.get("/api/backup/download")
        assert r.status_code == 200 and b"mhdhafidz36998@gmail.com" in r.data

        # 6) Ekspor backup dalam bentuk skrip Python (.py) & jalankan untuk memastikan bisa memulihkan data
        r = client.post("/api/backup/export-py", json={"backup": {"cnnLogs": [{"positive": True, "file": "selada.jpg"}]}})
        assert r.status_code == 200 and b"def restore_backup" in r.data
        py_restore_dir = os.path.join(tmp_dir, "restored_cache")
        ns = {}
        exec(r.data.decode("utf-8"), ns)
        ns["restore_backup"](py_restore_dir)
        assert os.path.isfile(os.path.join(py_restore_dir, "captured_permanen.json"))
        assert os.path.isfile(os.path.join(py_restore_dir, "web_backup_latest.json"))

        print("ALL BACKUP TESTS PASSED")
    finally:
        C.CACHE_DIR = orig_cache
        flask_app.CAPTURED_FILE = orig_cap_file
        BK.BACKUP_LATEST = orig_bk_latest
        BK.BACKUP_DIR = orig_bk_dir
        shutil.rmtree(tmp_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
