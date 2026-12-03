"""Server pengolahan data Smart Monitoring Selada Keriting (Flask).
Menjalankan: python app.py  ->  http://localhost:5000  (juga melayani antarmuka web dari folder induk)."""
import csv
import io
import json
import math
import os
import threading
import time
from datetime import date, datetime, timedelta, timezone

from flask import Flask, Response, jsonify, request, send_from_directory

import config as C
from config import MLError
from services import backup_service as BK
from services import camera_service as CAM
from services import data_service as DS
from services import forecast_service as FS
from services import lstm_service as LS
from services import scan_service as SS
from utils import evaluation as EV
from utils import status as R

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
app = Flask(__name__, static_folder=None)


def clean(o):
    """NaN/Infinity tidak valid di JSON -> null; tipe numpy -> tipe Python."""
    if isinstance(o, dict):
        return {k: clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [clean(v) for v in o]
    if hasattr(o, "item") and not isinstance(o, (str, bytes)):
        o = o.item()
    if isinstance(o, float) and not math.isfinite(o):
        return None
    return o


def ok(payload, status=200):
    return jsonify(clean(payload)), status


@app.after_request
def cors(resp):   # halaman bisa dibuka dari file:// atau server statis lain
    resp.headers["Access-Control-Allow-Origin"] = "*"
    resp.headers["Access-Control-Allow-Headers"] = "Content-Type"
    resp.headers["Access-Control-Allow-Methods"] = "GET, POST, DELETE, OPTIONS"
    return resp


@app.route("/api/<path:_>", methods=["OPTIONS"])
def preflight(_):
    return "", 204


@app.errorhandler(MLError)
def on_ml_error(e):
    return ok(e.to_dict(), e.status)


@app.errorhandler(Exception)
def on_error(e):
    from werkzeug.exceptions import HTTPException
    if isinstance(e, HTTPException):
        return ok({"error": {"code": "http_" + str(e.code), "message": e.description, "data": {}}}, e.code)
    app.logger.exception("galat tak terduga")
    return ok({"error": {"code": "server_error", "message": f"Galat di server Python: {e}", "data": {}}}, 500)


def body():
    return request.get_json(silent=True) or {}


def firebase_of(b):
    return (b.get("firebase_url") or C.DEFAULT_FIREBASE_URL).strip()


# ---------- API ----------
@app.get("/api/health")
def health():
    import numpy
    return ok({"status": "ok", "local": not CAM.is_vercel(), "time": datetime.now(timezone.utc).isoformat(), "numpy": numpy.__version__,
               "default_firebase": C.DEFAULT_FIREBASE_URL, "config": {"window_hours": C.WINDOW_HOURS, "horizon_hours": C.HORIZON_HOURS}})


@app.post("/api/sensor/latest")
def sensor_latest():
    b = body()
    r = DS.latest_reading(firebase_of(b))
    if not r:
        raise MLError("no_data", "Belum ada data sensor di Firebase.", status=404)
    th = R.normalize(b.get("thresholds"))
    return ok({"reading": {**r, "online": r["age_s"] <= C.OFFLINE_AFTER_SECONDS}, "assessment": R.assess_reading(r["suhu"], r["udara"], r["tanah"], th)})


@app.post("/api/status/assess")
def status_assess():
    b = body()
    try:
        s, u, t = float(b["suhu"]), float(b["udara"]), float(b["tanah"])
    except (KeyError, TypeError, ValueError):
        raise MLError("bad_request", "Isi suhu, udara, dan tanah dengan angka.", status=400)
    return ok(R.assess_reading(s, u, t, b.get("thresholds")))


@app.post("/api/lstm/dataset")
def lstm_dataset():
    """Siapkan data latih. Form (multipart) atau JSON: source=firebase|csv, days, firebase_url, timezone, file (csv)."""
    f = request.form if request.form else body()
    tz = f.get("timezone") or C.DEFAULT_TZ
    source = f.get("source") or "firebase"
    if source == "csv":
        up = request.files.get("file")
        if up is None:
            raise MLError("csv_missing", "Pilih berkas CSV terlebih dahulu.", status=400)
        hourly = DS.csv_hourly(up.read(), tz)
    else:
        try:
            days = max(3, min(60, int(float(f.get("days") or C.DEFAULT_DAYS))))
        except ValueError:
            days = C.DEFAULT_DAYS
        hourly = DS.firebase_hourly((f.get("firebase_url") or C.DEFAULT_FIREBASE_URL).strip(), days)
    return ok(LS.build_dataset(hourly, tz, "csv" if source == "csv" else "firebase"))


@app.post("/api/lstm/evaluate")
def lstm_evaluate():
    return ok(LS.evaluate(body()))


@app.post("/api/lstm/forecast-input")
def lstm_forecast_input():
    b = body()
    b["firebase_url"] = firebase_of(b)
    return ok(LS.forecast_input(b))


@app.post("/api/lstm/postprocess")
def lstm_postprocess():
    """Prediksi terskala -> satuan asli. Opsional: thresholds + days -> agregasi harian dan ringkasan."""
    b = body()
    rows = LS.postprocess(b)
    out = {"forecast": FS.rows_for_json(rows), "summary": FS.stats_of(rows)}
    if b.get("days"):
        th = R.normalize(b.get("thresholds"))
        days = FS.aggregate_days(rows, th, int(b["days"]))
        out.update({"thresholds": th, "days": days, "forecast_summary": FS.summarize(days)})
    return ok(out)


@app.post("/api/forecast/aggregate")
def forecast_aggregate():
    b = body()
    th = R.normalize(b.get("thresholds"))
    rows = [{"t": r["t"], "suhu": float(r["suhu"]), "udara": float(r["udara"]), "tanah": float(r["tanah"])} for r in b.get("forecast", [])]
    days = FS.aggregate_days(rows, th, int(b.get("days") or C.HORIZON_DAYS))
    return ok({"thresholds": th, "days": days, "summary": FS.summarize(days)})


@app.post("/api/scan/combine")
def scan_combine():
    b = body()
    return ok(SS.combine(firebase_of(b), b.get("thresholds"), b.get("lstm"), b.get("cnn")))


@app.post("/api/evaluate/classification")
def evaluate_classification():
    b = body()
    names = b.get("names") or []
    yt, yp = b.get("y_true") or [], b.get("y_pred") or []
    if len(yt) != len(yp) or not names:
        raise MLError("bad_request", "y_true, y_pred, dan names harus ada dan sama panjang.", status=400)
    return ok(EV.classification(yt, yp, names))


@app.post("/api/cache/reset")
def cache_reset():
    return ok({"removed": DS.reset_cache()})


# ---------- Data Pengambilan Permanen Cloud (maks 2000 data, target 1664) ----------
CAPTURED_FILE = os.path.join(C.CACHE_DIR, "captured_permanen.json")
MAX_CAPTURED_ROWS = 2000
DEFAULT_PLANT_DATE = "2026-11-21"  # 11 HST Bibit per 2026-12-02, 12 HST Bibit per 2026-12-03
DEFAULT_HARVEST_DAY = 42
WIB = timezone(timedelta(hours=7))
_cap_lock = threading.Lock()


def _parse_ts_ms(val, fallback_ms=None):
    if isinstance(val, (int, float)) and val > 1e11:
        return int(val), datetime.fromtimestamp(val / 1000.0, tz=WIB).strftime("%Y-%m-%d %H:%M:%S")
    s = str(val or "").strip()
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M", "%d/%m/%Y %H:%M:%S", "%Y-%m-%d"):
        try:
            dt = datetime.strptime(s[:19], fmt).replace(tzinfo=WIB)
            return int(dt.timestamp() * 1000), dt.strftime("%Y-%m-%d %H:%M:%S")
        except ValueError:
            pass
    ms = int(fallback_ms or time.time() * 1000)
    return ms, datetime.fromtimestamp(ms / 1000.0, tz=WIB).strftime("%Y-%m-%d %H:%M:%S")


def _calc_hst(ms, plant_date_str=DEFAULT_PLANT_DATE):
    try:
        pd = datetime.strptime((plant_date_str or DEFAULT_PLANT_DATE)[:10], "%Y-%m-%d").date()
    except ValueError:
        pd = date(2026, 11, 21)
    cur_d = datetime.fromtimestamp(ms / 1000.0, tz=WIB).date()
    return max(1, (cur_d - pd).days)


def _stage_for_hst(hst, target=DEFAULT_HARVEST_DAY):
    pct = min(100, round((max(1, int(hst)) / max(1, int(target))) * 100))
    if hst <= 10:
        st = "Benih"
    elif hst <= 24:
        st = "Bibit"
    elif hst <= 34:
        st = "Mendekati Panen"
    else:
        st = "Masa Panen"
    return st, pct


def _normalize_captured_row(row, plant_date_str=DEFAULT_PLANT_DATE):
    t_ms, ts_str = _parse_ts_ms(row.get("t") if row.get("t") else row.get("ts") or row.get("Waktu Pengambilan") or row.get("Timestamp"))
    st_ms, st_str = _parse_ts_ms(row.get("sensor_t") or row.get("sensor_ts") or row.get("Waktu Data Sensor Terakhir"), t_ms)
    tanah = float(row.get("tanah") if row.get("tanah") is not None else (row.get("Kelembapan Tanah (%)") or 0))
    suhu = float(row.get("suhu") if row.get("suhu") is not None else (row.get("Suhu Udara (°C)") or row.get("Suhu Udara (Â°C)") or 0))
    udara = float(row.get("udara") if row.get("udara") is not None else (row.get("Kelembapan Udara (%)") or 0))
    pump_raw = row.get("pump") if "pump" in row else row.get("Status Pompa")
    if isinstance(pump_raw, str):
        pump = pump_raw.strip().lower() in ("1", "true", "on", "menyala", "nyala", "aktif")
    else:
        pump = bool(pump_raw)
    calc_hst = _calc_hst(t_ms, plant_date_str)
    hst_raw = row.get("hst") if row.get("hst") is not None else row.get("HST")
    try:
        hst = int(hst_raw) if hst_raw not in (None, "", 0, "0") else calc_hst
    except (TypeError, ValueError):
        hst = calc_hst
    if hst <= 0 or (calc_hst >= 11 and hst < calc_hst):
        hst = calc_hst
    stage_name, default_mat = _stage_for_hst(hst)
    mat_raw = row.get("maturity")
    try:
        maturity = int(mat_raw) if mat_raw not in (None, "", 0, "0") else default_mat
    except (TypeError, ValueError):
        maturity = default_mat
    if maturity < default_mat and calc_hst >= 11:
        maturity = default_mat
    raw_lstm = str(row.get("lstm") or "")
    if not raw_lstm or (hst >= 11 and raw_lstm.lower().startswith("benih")):
        lstm_label = f"{stage_name} ({hst} HST · {maturity}%)"
    else:
        lstm_label = raw_lstm
    kondisi = str(row.get("kondisi") or ("Kering" if tanah <= 65 else ("Basah" if tanah >= 78 else "Normal")))
    rid = str(row.get("id") or f"cap_{ts_str.replace('-', '').replace(':', '').replace(' ', '_')}")
    return {
        "id": rid,
        "fbKey": str(row.get("fbKey") or rid),
        "t": t_ms,
        "ts": ts_str,
        "sensor_t": st_ms,
        "sensor_ts": st_str,
        "hasil": str(row.get("hasil") or row.get("Hasil") or "Berhasil"),
        "keterangan": str(row.get("keterangan") if row.get("keterangan") is not None else (row.get("Keterangan") or "")),
        "data_baru": int(row.get("data_baru") if row.get("data_baru") is not None else (row.get("Data Baru") or 0)),
        "tanah": round(tanah, 1),
        "suhu": round(suhu, 1),
        "udara": round(udara, 1),
        "pump": pump,
        "pumpLabel": "Menyala" if pump else "Mati",
        "kondisi": kondisi,
        "hst": hst,
        "maturity": maturity,
        "lstm": lstm_label,
        "cnn": str(row.get("cnn") or "—"),
        "mode": str(row.get("mode") or "Firebase Cloud"),
    }


def _dedup_and_sort(rows):
    by_key = {}
    for r in rows:
        if not isinstance(r, dict):
            continue
        k = str(r.get("ts") or r.get("id") or r.get("t") or "")
        if not k:
            continue
        existing = by_key.get(k)
        if not existing:
            by_key[k] = r
        else:
            # Utamakan entri yang punya metadata lebih lengkap
            score_new = sum(1 for fld in ("ts", "hst", "fbKey", "hasil") if r.get(fld))
            score_old = sum(1 for fld in ("ts", "hst", "fbKey", "hasil") if existing.get(fld))
            if score_new >= score_old:
                by_key[k] = r
    out = list(by_key.values())
    out.sort(key=lambda x: int(x.get("t") or 0), reverse=True)
    return out[:MAX_CAPTURED_ROWS]


def _read_captured():
    bk = BK.load_latest_backup()
    plant_date = ((bk or {}).get("settings") or {}).get("plantDate") or DEFAULT_PLANT_DATE
    try:
        with open(CAPTURED_FILE, encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, list) and data:
            return [_normalize_captured_row(r, plant_date) for r in data]
    except Exception:  # noqa: BLE001
        pass
    if bk and isinstance(bk.get("capturedRows"), list) and bk["capturedRows"]:
        rows = [_normalize_captured_row(r, plant_date) for r in bk["capturedRows"][:MAX_CAPTURED_ROWS]]
        try:
            _write_captured(rows)
        except Exception:  # noqa: BLE001
            pass
        return rows
    return []


def _write_captured(rows):
    os.makedirs(C.CACHE_DIR, exist_ok=True)
    tmp = CAPTURED_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(rows[:MAX_CAPTURED_ROWS], f, ensure_ascii=False)
    os.replace(tmp, CAPTURED_FILE)


@app.get("/api/captured")
def get_captured():
    with _cap_lock:
        rows = _read_captured()
    return ok({"rows": rows, "count": len(rows), "max": MAX_CAPTURED_ROWS})


@app.post("/api/captured")
def add_captured():
    b = body()
    row = b.get("row") if isinstance(b.get("row"), dict) else b
    if not isinstance(row, dict) or ("tanah" not in row and "Kelembapan Tanah (%)" not in row):
        raise MLError("bad_request", "Data pengambilan sensor tidak valid.", status=400)
    bk = BK.load_latest_backup()
    plant_date = str(b.get("plantDate") or ((bk or {}).get("settings") or {}).get("plantDate") or DEFAULT_PLANT_DATE)
    rec = _normalize_captured_row(row, plant_date)
    with _cap_lock:
        rows = _dedup_and_sort([rec] + _read_captured())
        _write_captured(rows)
    BK.sync_captured(rows, reason="captured")
    return ok({"row": rec, "count": len(rows), "max": MAX_CAPTURED_ROWS})


@app.post("/api/captured/import")
def import_captured_master():
    """Gabungkan berkas master (.xlsx/.csv) atau daftar baris ke tabel permanen berurutan."""
    bk = BK.load_latest_backup()
    plant_date = str((request.form.get("plantDate") if request.form else None) or ((bk or {}).get("settings") or {}).get("plantDate") or DEFAULT_PLANT_DATE)
    incoming = []
    up = request.files.get("file") if request.files else None
    if up is not None:
        raw = up.read()
        fname = (up.filename or "").lower()
        if fname.endswith(".csv"):
            txt = raw.decode("utf-8-sig", errors="replace")
            reader = csv.DictReader(io.StringIO(txt))
            for item in reader:
                incoming.append(item)
        else:
            import openpyxl
            wb = openpyxl.load_workbook(io.BytesIO(raw), data_only=True)
            ws = wb.active
            all_rows = list(ws.iter_rows(values_only=True))
            if all_rows:
                headers = [str(h or "").strip() for h in all_rows[0]]
                for vals in all_rows[1:]:
                    if not any(v is not None for v in vals):
                        continue
                    incoming.append(dict(zip(headers, vals)))
    else:
        b = body()
        plant_date = str(b.get("plantDate") or plant_date)
        raw_rows = b.get("rows")
        if isinstance(raw_rows, list):
            incoming = raw_rows
    if not incoming:
        raise MLError("bad_request", "Tidak ada baris data yang dapat digabungkan.", status=400)
    norm_incoming = [_normalize_captured_row(r, plant_date) for r in incoming if isinstance(r, dict)]
    with _cap_lock:
        merged = _dedup_and_sort(norm_incoming + _read_captured())
        _write_captured(merged)
    BK.sync_captured(merged, reason="import_master")
    return ok({"imported": len(norm_incoming), "count": len(merged), "rows": merged, "max": MAX_CAPTURED_ROWS})


@app.delete("/api/captured/<rec_id>")
def delete_captured_one(rec_id):
    with _cap_lock:
        rows = [r for r in _read_captured() if str(r.get("id")) != str(rec_id) and str(r.get("fbKey") or "") != str(rec_id)]
        _write_captured(rows)
    BK.sync_captured(rows, reason="delete")
    return ok({"deleted": rec_id, "count": len(rows)})


@app.delete("/api/captured")
def clear_captured_all():
    with _cap_lock:
        _write_captured([])
    BK.sync_captured([], reason="clear")
    return ok({"cleared": True, "count": 0})


# ---------- Backup & Pemulihan Otomatis ----------
@app.get("/api/backup")
def get_backup():
    bk = BK.load_latest_backup()
    return ok({"available": bool(bk), "backup": bk, "rolling": BK.list_rolling_backups()})


@app.post("/api/backup")
def post_backup():
    b = body()
    if not isinstance(b, dict) or not b:
        raise MLError("bad_request", "Data backup kosong.", status=400)
    payload = b.get("backup") if isinstance(b.get("backup"), dict) else b
    reason = str(b.get("reason") or payload.get("reason") or "auto")
    with _cap_lock:
        disk_rows = _read_captured()
        if disk_rows:
            payload = dict(payload)
            payload["capturedRows"] = BK._merge_captured_lists(payload.get("capturedRows"), disk_rows)
        meta = BK.save_backup(payload, reason=reason, preserve_captured=True)
        # Pastikan captured_permanen.json juga terisi jika sebelumnya hilang
        saved_bk = BK.load_latest_backup()
        if saved_bk and isinstance(saved_bk.get("capturedRows"), list) and saved_bk["capturedRows"]:
            _write_captured(saved_bk["capturedRows"])
    return ok({"ok": True, "meta": meta})


@app.get("/api/backup/download")
def download_backup():
    bk = BK.load_latest_backup() or {"capturedRows": _read_captured(), "version": 1}
    fname = f"selada_backup_{datetime.now().strftime('%Y%m%d_%H%M%S')}.json"
    return Response(
        json.dumps(clean(bk), ensure_ascii=False, indent=2),
        mimetype="application/json",
        headers={"Content-Disposition": f'attachment; filename="{fname}"', "Cache-Control": "no-store"},
    )


@app.route("/api/backup/export-py", methods=["GET", "POST"])
def export_backup_py():
    if request.method == "POST":
        b = body()
        payload = b.get("backup") if isinstance(b.get("backup"), dict) else b
        if isinstance(payload, dict) and payload:
            with _cap_lock:
                disk_rows = _read_captured()
                if disk_rows:
                    payload = dict(payload)
                    payload["capturedRows"] = BK._merge_captured_lists(payload.get("capturedRows"), disk_rows)
                BK.save_backup(payload, reason="manual_py", preserve_captured=True)
    bk = BK.load_latest_backup() or {"capturedRows": _read_captured(), "version": 1}
    py_code = BK.build_python_backup_script(clean(bk))
    fname = f"selada_backup_{datetime.now().strftime('%Y%m%d_%H%M%S')}.py"
    return Response(
        py_code,
        mimetype="text/x-python; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{fname}"', "Cache-Control": "no-store"},
    )


@app.route("/api/camera/discover", methods=["GET", "POST"])
def camera_discover():
    b = body() if request.method == "POST" else {}
    extra = []
    if isinstance(b.get("extra_ips"), list):
        extra.extend(b["extra_ips"])
    for qk in ("ip", "portal_ip"):
        qv = request.args.get(qk) or b.get(qk)
        if qv:
            extra.append(qv)
    fast = str(request.args.get("fast") or b.get("fast") or "").lower() in ("1", "true", "yes")
    return ok(CAM.discover_cameras(extra_ips=extra, fast=fast))


@app.route("/api/camera/probe", methods=["GET", "POST"])
def camera_probe():
    b = body() if request.method == "POST" else {}
    ip = request.args.get("ip") or b.get("ip") or ""
    if not str(ip).strip():
        raise MLError("bad_request", "IP kamera belum diisi.", status=400)
    return ok(CAM.probe_camera(ip, timeout=1.5, use_cache=False))


@app.get("/api/camera/snapshot")
def camera_snapshot():
    ip = request.args.get("ip") or ""
    if not str(ip).strip():
        raise MLError("bad_request", "IP kamera belum diisi.", status=400)
    jpg = CAM.get_snapshot(ip, timeout=5.0)
    return Response(jpg, mimetype="image/jpeg", headers={"Cache-Control": "no-store"})


@app.get("/api/camera/stream")
def camera_stream():
    ip = request.args.get("ip") or ""
    if not str(ip).strip():
        raise MLError("bad_request", "IP kamera belum diisi.", status=400)
    ctype, gen = CAM.open_stream_generator(ip)
    return Response(gen(), mimetype=ctype, headers={"Cache-Control": "no-store, no-cache", "X-Accel-Buffering": "no"})


@app.route("/api/camera/disconnect", methods=["GET", "POST"])
def camera_disconnect():
    b = body() if request.method == "POST" else {}
    ip = request.args.get("ip") or b.get("ip") or ""
    now_raw = str(request.args.get("now") if "now" in request.args else b.get("now", "1")).lower()
    immediate = now_raw not in ("0", "false", "no")
    closed = CAM.disconnect_camera(ip, immediate=immediate) if str(ip).strip() else False
    return ok({"disconnected": True, "immediate": immediate, "closed_active_stream": closed})


# ---------- antarmuka web (opsional; folder induk) ----------
@app.get("/")
def index():
    return send_from_directory(ROOT, "index.html")


@app.get("/<path:path>")
def static_files(path):
    if path.startswith(("api/", "backend/")) or path.startswith("."):
        return ok({"error": {"code": "not_found", "message": "Tidak ditemukan.", "data": {}}}, 404)
    return send_from_directory(ROOT, path)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "5000"))
    host = os.environ.get("HOST", "0.0.0.0")
    lan_ips = CAM.local_lan_ips()
    lan_hint = ", ".join(f"http://{ip}:{port}" for ip in lan_ips[:2]) if lan_ips else ""
    print(f"Server pengolahan data siap di http://localhost:{port}" + (f"  (WiFi lokal: {lan_hint})" if lan_hint else "") + f"  (Firebase: {C.DEFAULT_FIREBASE_URL})")
    app.run(host=host, port=port, threaded=True)
