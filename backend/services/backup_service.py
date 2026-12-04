"""Layanan backup & pemulihan otomatis seluruh data web (sensor, data permanen, CNN, LSTM, pengaturan).

Menjamin:
1. Setiap kali data masuk, backup terbaru ditulis atomik ke `web_backup_latest.json` serta
   disimpan riwayat rolling di `cache/backups/` (maks. 25 snapshot).
2. Bila berkas utama rusak/terhapus atau browser ter-reset, data otomatis dipulihkan dari
   snapshot backup terbaru yang valid sambil menggabungkan data yang sudah ada.
"""
import glob
import json
import os
import threading
import time
from datetime import datetime, timezone

import config as C

BACKUP_LATEST = os.path.join(C.CACHE_DIR, "web_backup_latest.json")
BACKUP_DIR = os.path.join(C.CACHE_DIR, "backups")
MAX_ROLLING_FILES = 25
MAX_CAPTURED_ROWS = 2000
_lock = threading.Lock()
_last_rolling_ts = 0.0


def _atomic_write_json(path, payload):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.{os.getpid()}.{threading.get_ident()}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False)
    os.replace(tmp, path)


def _read_json_safe(path):
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else None
    except Exception:  # noqa: BLE001
        return None


def captured_file_path(custom_path=None):
    return custom_path or os.path.join(C.CACHE_DIR, "captured_permanen.json")


def load_captured_local(custom_path=None):
    """Baca daftar baris permanen dari captured_permanen.json dengan aman."""
    path = captured_file_path(custom_path)
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, list) else None
    except Exception:  # noqa: BLE001
        return None


def is_auto_reason(reason):
    r = str(reason or "").strip().lower()
    return r in ("auto", "sensor", "auto_10m", "hidden", "pagehide")


def filter_valid_captured_rows(rows):
    """Saring daftar baris agar hanya data sensor asli valid (tolak data dummy/mock/standby nol)."""
    out = []
    for row in (rows or []):
        is_bad, _ = C.is_dummy_or_invalid_sensor(row)
        if not is_bad:
            out.append(row)
    return out


def save_captured_local(rows, custom_path=None, max_rows=MAX_CAPTURED_ROWS):
    """Tulis daftar baris permanen secara atomik ke captured_permanen.json."""
    path = captured_file_path(custom_path)
    clean_rows = filter_valid_captured_rows(rows)[:max_rows]
    with _lock:
        _atomic_write_json(path, clean_rows)
    return path


def _merge_captured_lists(*lists):
    merged = {}
    seen_ts = set()
    for lst in lists:
        if not isinstance(lst, list):
            continue
        for row in lst:
            is_bad, _ = C.is_dummy_or_invalid_sensor(row)
            if is_bad:
                continue
            key = str(row.get("fbKey") or row.get("id") or row.get("ts") or "")
            ts_key = str(row.get("ts") or "")
            if not key:
                continue
            if key in merged or (ts_key and ts_key in seen_ts):
                continue
            merged[key] = row
            if ts_key:
                seen_ts.add(ts_key)
    out = list(merged.values())
    out.sort(key=lambda r: float(r.get("t") or 0), reverse=True)
    return out[:MAX_CAPTURED_ROWS]


def load_latest_backup():
    """Muat backup terbaru yang valid; otomatis mundur ke riwayat backups/ bila rusak/terhapus."""
    with _lock:
        data = _read_json_safe(BACKUP_LATEST)
        if data:
            return data
        if os.path.isdir(BACKUP_DIR):
            files = sorted(glob.glob(os.path.join(BACKUP_DIR, "backup_*.json")), reverse=True)
            for p in files:
                cand = _read_json_safe(p)
                if cand:
                    try:
                        _atomic_write_json(BACKUP_LATEST, cand)
                    except Exception:  # noqa: BLE001
                        pass
                    return cand
    return None


def _prune_rolling():
    if not os.path.isdir(BACKUP_DIR):
        return
    files = sorted(glob.glob(os.path.join(BACKUP_DIR, "backup_*.json")), reverse=True)
    for old in files[MAX_ROLLING_FILES:]:
        try:
            os.remove(old)
        except OSError:
            pass


def save_backup(payload, reason="auto", force_rolling=False, preserve_captured=True, sync_enabled=True):
    """Simpan backup penuh secara atomik, menjaga data lama tetap tergabung serta menolak data dummy."""
    global _last_rolling_ts
    if not isinstance(payload, dict):
        return None
    if payload.get("isDummy") or payload.get("is_dummy") or payload.get("dummy") or payload.get("mock"):
        return {"skipped": True, "reason": "dummy_payload_rejected"}
    if not sync_enabled and is_auto_reason(reason):
        return {"skipped": True, "reason": "auto_sync_off"}

    now = time.time()
    now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")

    with _lock:
        prev = _read_json_safe(BACKUP_LATEST) or {}
        if not prev and os.path.isdir(BACKUP_DIR):
            for p in sorted(glob.glob(os.path.join(BACKUP_DIR, "backup_*.json")), reverse=True):
                prev = _read_json_safe(p) or {}
                if prev:
                    break

        merged_payload = dict(prev)
        for k, v in payload.items():
            if v is not None:
                merged_payload[k] = v

        if isinstance(merged_payload.get("histTail"), list):
            merged_payload["histTail"] = [
                h for h in merged_payload["histTail"]
                if not C.is_dummy_or_invalid_sensor(h)[0]
            ]

        if preserve_captured:
            merged_cap = _merge_captured_lists(
                payload.get("capturedRows"),
                prev.get("capturedRows"),
            )
            merged_payload["capturedRows"] = merged_cap
        else:
            merged_payload["capturedRows"] = filter_valid_captured_rows(payload.get("capturedRows"))

        # Jaga agar data CNN & timeline LSTM lama tidak terhapus oleh payload kosong
        if not payload.get("lastCnn") and prev.get("lastCnn"):
            merged_payload["lastCnn"] = prev["lastCnn"]
        if not payload.get("lstmTimeline") and prev.get("lstmTimeline"):
            merged_payload["lstmTimeline"] = prev["lstmTimeline"]
        if not payload.get("cnnLogs") and prev.get("cnnLogs"):
            merged_payload["cnnLogs"] = prev["cnnLogs"]

        merged_payload["savedAt"] = int(now * 1000)
        merged_payload["savedAtIso"] = now_iso
        merged_payload["reason"] = str(reason or "auto")
        merged_payload["version"] = 1

        _atomic_write_json(BACKUP_LATEST, merged_payload)

        should_roll = force_rolling or reason in ("captured", "auto_10m", "manual", "cnn", "lstm") or (now - _last_rolling_ts) >= 15.0
        if should_roll:
            stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
            roll_path = os.path.join(BACKUP_DIR, f"backup_{stamp}.json")
            _atomic_write_json(roll_path, merged_payload)
            _last_rolling_ts = now
            _prune_rolling()

        return {
            "savedAt": merged_payload["savedAt"],
            "savedAtIso": now_iso,
            "capturedCount": len(merged_payload.get("capturedRows") or []),
            "hasCnn": bool(merged_payload.get("lastCnn")),
            "hasLstmTimeline": bool(merged_payload.get("lstmTimeline")),
        }


def sync_captured(rows, reason="captured", sync_enabled=True):
    """Sinkronkan perubahan tabel permanen ke backup."""
    return save_backup(
        {"capturedRows": filter_valid_captured_rows(rows)},
        reason=reason,
        force_rolling=(reason in ("captured", "auto_10m", "manual", "clear")),
        preserve_captured=(reason != "delete" and reason != "clear"),
        sync_enabled=sync_enabled,
    )


def persist_captured_permanen(rows, custom_path=None, reason="captured", sync_enabled=True):
    """Simpan atomik ke backend/cache/captured_permanen.json sekaligus sinkronkan ke backup."""
    if not sync_enabled and is_auto_reason(reason):
        return {"skipped": True, "reason": "auto_sync_off"}
    clean_rows = filter_valid_captured_rows(rows)[:MAX_CAPTURED_ROWS]
    save_captured_local(clean_rows, custom_path=custom_path, max_rows=MAX_CAPTURED_ROWS)
    return sync_captured(clean_rows, reason=reason, sync_enabled=sync_enabled)


def list_rolling_backups():
    with _lock:
        if not os.path.isdir(BACKUP_DIR):
            return []
        files = sorted(glob.glob(os.path.join(BACKUP_DIR, "backup_*.json")), reverse=True)
        out = []
        for p in files[:10]:
            try:
                st = os.stat(p)
                out.append({"name": os.path.basename(p), "size": st.st_size, "mtime": int(st.st_mtime * 1000)})
            except OSError:
                continue
        return out


def build_python_backup_script(payload):
    """Bangun skrip Python mandiri (.py) yang menyimpan seluruh data backup dan bisa langsung dijalankan untuk memulihkan web."""
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    data_json = json.dumps(payload or {}, ensure_ascii=False, indent=2)
    return (
        f'"""Backup Data Smart Farming Selada Keriting (Kelompok 6)\n'
        f'Dibuat otomatis pada: {now_str}\n'
        f'Jalankan: python <nama_file>.py   untuk memulihkan data ke folder backend/cache/\n'
        f'"""\n'
        f"import json\n"
        f"import os\n\n"
        f"BACKUP_JSON = {json.dumps(data_json, ensure_ascii=False)}\n"
        f"BACKUP_DATA = json.loads(BACKUP_JSON)\n\n\n"
        f"def restore_backup(target_cache_dir=None):\n"
        f'    """Pulihkan data backup ke backend/cache/captured_permanen.json & web_backup_latest.json."""\n'
        f"    if target_cache_dir is None:\n"
        f'        here = os.path.dirname(os.path.abspath(__file__))\n'
        f'        cand1 = os.path.join(here, "backend", "cache")\n'
        f'        cand2 = os.path.join(here, "cache")\n'
        f"        target_cache_dir = cand1 if os.path.isdir(os.path.dirname(cand1)) else cand2\n"
        f"    os.makedirs(target_cache_dir, exist_ok=True)\n"
        f'    latest_path = os.path.join(target_cache_dir, "web_backup_latest.json")\n'
        f'    with open(latest_path, "w", encoding="utf-8") as f:\n'
        f"        json.dump(BACKUP_DATA, f, ensure_ascii=False, indent=2)\n"
        f'    rows = BACKUP_DATA.get("capturedRows") or []\n'
        f'    cap_path = os.path.join(target_cache_dir, "captured_permanen.json")\n'
        f'    with open(cap_path, "w", encoding="utf-8") as f:\n'
        f"        json.dump(rows, f, ensure_ascii=False, indent=2)\n"
        f'    print(f"Pemulihan selesai: {{len(rows)}} data permanen dipulihkan ke {{target_cache_dir}}")\n'
        f"    return target_cache_dir\n\n\n"
        f'if __name__ == "__main__":\n'
        f"    restore_backup()\n"
    )
