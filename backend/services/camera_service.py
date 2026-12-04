"""Layanan koneksi cepat & manajemen stream ESP32-CAM (zero-probe & bebas restart).

Dirancang agar:
1. Koneksi ke IP kamera langsung masuk ke endpoint video/foto tanpa percobaan berulang yang lambat.
2. Satu koneksi upstream tunggal (StreamHub) dibagikan ke seluruh tab/snapshot dan ditutup bersih
   dengan SO_LINGER + shutdown agar ESP32-CAM langsung bebas dan tidak perlu direset.
"""
from concurrent.futures import ThreadPoolExecutor, as_completed
import ipaddress
import os
import platform
import re
import socket
import struct
import subprocess
import threading
import time
from urllib.parse import urlparse

import requests

from config import MLError

_HOST_RE = re.compile(r"^[A-Za-z0-9._-]+(:\d{1,5})?$")
_IPV4_RE = re.compile(r"\b(\d{1,3}(?:\.\d{1,3}){3})\b")

MDNS_CANDIDATES = (
    "esp32-cam.local",
    "esp32cam.local",
    "selada-cam.local",
    "cam.local",
    "esp32.local",
)
AP_CANDIDATES = ("192.168.4.2", "192.168.4.1")
CAPTURE_PATHS = ("/capture", "/cam-hi.jpg", "/jpg", "/snapshot", "/cam-lo.jpg")
STREAM_PATHS = ("/stream", "/mjpeg/1", "/video")

# Registry relay aktif, URL stream terakhir yang berhasil, dan cache frame JPEG per host
_lock = threading.Lock()
_relays = {}             # host -> _UpstreamRelay
_known_stream_url = {}   # host -> url string
_frame_cache = {}        # host -> {"data": bytes, "ts": float}


def is_vercel():
    return bool(os.environ.get("VERCEL"))


def normalize_host(raw):
    """Bersihkan dan validasi IP/hostname kamera (dengan opsional :port)."""
    s = str(raw or "").strip()
    s = re.sub(r"^https?://", "", s, flags=re.IGNORECASE)
    s = s.split("/")[0].split("?")[0].split("#")[0].strip()
    if not s or not _HOST_RE.match(s):
        return ""
    parsed = urlparse(f"http://{s}")
    if not parsed.hostname:
        return ""
    if parsed.port is not None and not (1 <= parsed.port <= 65535):
        return ""
    return s


def split_host_port(host):
    parsed = urlparse(f"http://{host}")
    return parsed.hostname, parsed.port


def _tcp_open(ip_or_host, port, timeout=0.38):
    try:
        with socket.create_connection((ip_or_host, int(port)), timeout=timeout):
            return True
    except OSError:
        return False


def _is_valid_jpeg_bytes(data):
    """Pastikan payload benar-benar frame JPEG valid (bukan data kosong/dummy)."""
    return isinstance(data, (bytes, bytearray)) and len(data) >= 20 and data[:2] == b"\xff\xd8" and b"\xff\xd9" in data[-8:]


def _is_jpeg_response(resp):
    if not _is_valid_jpeg_bytes(getattr(resp, "content", b"")):
        return False
    ctype = (resp.headers.get("Content-Type") or "").lower()
    return ("image/" in ctype) or (resp.content[:2] == b"\xff\xd8")


def _read_chunk(resp, size=8192):
    raw = getattr(resp, "raw", None)
    if raw is not None and hasattr(raw, "read1"):
        return raw.read1(size)
    if raw is not None:
        return raw.read(size)
    return b""


def _force_close_response(resp):
    """Tutup paksa soket HTTP upstream dengan SO_LINGER(1, 0) agar ESP32-CAM langsung keluar dari loop stream."""
    if resp is None:
        return
    try:
        raw = getattr(resp, "raw", None)
        fp = getattr(raw, "_fp", None) if raw is not None else None
        sock = getattr(fp, "fp", None)
        sock = getattr(sock, "raw", sock)
        sock = getattr(sock, "_sock", sock)
        if sock is not None and hasattr(sock, "setsockopt"):
            try:
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
            except OSError:
                pass
        if sock is not None and hasattr(sock, "shutdown"):
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        if raw is not None and hasattr(raw, "close"):
            raw.close()
    except Exception:  # noqa: BLE001
        pass
    try:
        resp.close()
    except Exception:  # noqa: BLE001
        pass


def _stream_candidates(host):
    """Daftar URL stream terurut: prioritas URL terakhir yang berhasil, lalu port 80 /stream, lalu :81/stream."""
    hostname, explicit_port = split_host_port(host)
    urls = []
    known = _known_stream_url.get(host)
    if known:
        urls.append(known)
    if explicit_port:
        base = f"http://{hostname}:{explicit_port}"
        for p in STREAM_PATHS:
            u = f"{base}{p}"
            if u not in urls:
                urls.append(u)
    else:
        for u in (
            f"http://{hostname}/stream",
            f"http://{hostname}:81/stream",
            f"http://{hostname}/mjpeg/1",
            f"http://{hostname}/video",
        ):
            if u not in urls:
                urls.append(u)
    return urls


def _extract_frames(buf):
    """Ekstrak seluruh frame JPEG lengkap dari buffer MJPEG."""
    frames = []
    while True:
        start = buf.find(b"\xff\xd8")
        if start < 0:
            if len(buf) > 4096:
                del buf[:-4]
            break
        if start > 0:
            del buf[:start]
        end = buf.find(b"\xff\xd9", 2)
        if end < 0:
            if len(buf) > 524288:
                del buf[:len(buf) - 131072]
            break
        frames.append(bytes(buf[:end + 2]))
        del buf[:end + 2]
    return frames


class _UpstreamRelay:
    """Satu koneksi upstream ke ESP32-CAM yang dibagikan ke semua viewer & snapshot."""

    def __init__(self, host):
        self.host = host
        self.cond = threading.Condition()
        self.clients = 0
        self.idle_since = None
        self.stop_requested = False
        self.alive = True
        self.ready = False
        self.error = None
        self.resp = None
        self.latest_frame = None
        self.frame_seq = 0
        self.stream_url = None
        self._idle_timer = None
        self._thread = threading.Thread(target=self._run, name=f"cam-relay-{host}", daemon=True)
        self._thread.start()

    def attach(self):
        with self.cond:
            if self.stop_requested or not self.alive:
                return False
            self.clients += 1
            self.idle_since = None
            if self._idle_timer is not None:
                self._idle_timer.cancel()
                self._idle_timer = None
            return True

    def detach(self, grace_s=1.8):
        with self.cond:
            self.clients = max(0, self.clients - 1)
            if self.clients == 0 and self.alive and not self.stop_requested:
                self.idle_since = time.time()
                if grace_s <= 0:
                    self._trigger_stop_locked()
                else:
                    if self._idle_timer is not None:
                        self._idle_timer.cancel()
                    t = threading.Timer(grace_s, self._on_idle_timeout)
                    t.daemon = True
                    self._idle_timer = t
                    t.start()

    def _on_idle_timeout(self):
        with self.cond:
            if self.clients == 0 and self.alive and not self.stop_requested:
                self._trigger_stop_locked()

    def stop_now(self):
        with self.cond:
            self._trigger_stop_locked()

    def _trigger_stop_locked(self):
        self.stop_requested = True
        if self._idle_timer is not None:
            self._idle_timer.cancel()
            self._idle_timer = None
        resp = self.resp
        self.cond.notify_all()
        if resp is not None:
            _force_close_response(resp)

    def wait_ready(self, timeout=3.5):
        deadline = time.time() + timeout
        with self.cond:
            while not self.ready and self.alive and not self.stop_requested:
                rem = deadline - time.time()
                if rem <= 0:
                    return False, "Waktu tunggu kamera habis."
                self.cond.wait(rem)
            return self.ready, self.error

    def _open_upstream(self):
        last_err = None
        for url in _stream_candidates(self.host):
            if self.stop_requested:
                return None, None, "Dihentikan."
            try:
                r = requests.get(
                    url,
                    stream=True,
                    timeout=(2.5, 6.0),
                    headers={"Connection": "close"},
                )
                if r.status_code == 200:
                    ctype = (r.headers.get("Content-Type") or "").lower()
                    if "multipart" in ctype or "image/" in ctype or "octet-stream" in ctype or not ctype:
                        return r, url, None
                _force_close_response(r)
                last_err = f"HTTP {r.status_code}"
            except Exception as e:  # noqa: BLE001
                last_err = str(e)
        return None, None, last_err or "Kamera tidak merespons."

    def _run(self):
        resp, url, err = self._open_upstream()
        if resp is None:
            with self.cond:
                self.error = err
                self.alive = False
                self.cond.notify_all()
            with _lock:
                if _relays.get(self.host) is self:
                    _relays.pop(self.host, None)
            return

        with self.cond:
            self.resp = resp
            self.stream_url = url
            self.ready = True
            self.cond.notify_all()

        with _lock:
            _known_stream_url[self.host] = url

        buf = bytearray()
        try:
            while True:
                with self.cond:
                    if self.stop_requested:
                        break
                chunk = _read_chunk(resp, 8192)
                if not chunk:
                    break
                buf.extend(chunk)
                frames = _extract_frames(buf)
                if frames:
                    latest = frames[-1]
                    with _lock:
                        _frame_cache[self.host] = {"data": latest, "ts": time.time()}
                    with self.cond:
                        self.latest_frame = latest
                        self.frame_seq += 1
                        self.cond.notify_all()
        except Exception as e:  # noqa: BLE001
            with self.cond:
                if not self.stop_requested:
                    self.error = str(e)
        finally:
            _force_close_response(resp)
            with self.cond:
                if self._idle_timer is not None:
                    self._idle_timer.cancel()
                    self._idle_timer = None
                self.resp = None
                self.alive = False
                self.cond.notify_all()
            with _lock:
                if _relays.get(self.host) is self:
                    _relays.pop(self.host, None)


def _format_mjpeg_part(jpg):
    return (
        b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: "
        + str(len(jpg)).encode("ascii")
        + b"\r\n\r\n"
        + jpg
        + b"\r\n"
    )


def open_stream_generator(raw_host, auto=False, sync_enabled=True):
    """Buka atau bagikan stream MJPEG secara instan tanpa probe pendahuluan."""
    if auto and not sync_enabled:
        raise MLError("auto_sync_off", "Auto-Sync sedang nonaktif (OFF); stream otomatis dilewati.", status=409)
    host = normalize_host(raw_host)
    if not host:
        raise MLError("bad_request", "IP kamera tidak valid.", status=400)

    relay = None
    with _lock:
        existing = _relays.get(host)
        if existing is not None and existing.attach():
            relay = existing
        else:
            if existing is not None:
                existing.stop_now()
            relay = _UpstreamRelay(host)
            relay.attach()
            _relays[host] = relay

    ok_ready, err = relay.wait_ready(timeout=3.5)
    if not ok_ready:
        relay.detach(grace_s=0)
        raise MLError("camera_unreachable", f"Gagal terhubung ke stream kamera {host}: {err}", status=502)

    ctype = "multipart/x-mixed-replace; boundary=frame"

    def generate():
        last_seq = 0
        try:
            with relay.cond:
                if relay.latest_frame is not None:
                    first = relay.latest_frame
                    last_seq = relay.frame_seq
                else:
                    first = None
            if first is not None:
                yield _format_mjpeg_part(first)

            while True:
                frame = None
                with relay.cond:
                    while relay.frame_seq == last_seq and relay.alive and not relay.stop_requested:
                        relay.cond.wait(timeout=5.0)
                        if relay.frame_seq == last_seq:
                            # Kirim ulang frame atau cek hidup; keluar bila upstream mati
                            if not relay.alive or relay.stop_requested:
                                break
                    if relay.frame_seq != last_seq and relay.latest_frame is not None:
                        frame = relay.latest_frame
                        last_seq = relay.frame_seq
                    elif not relay.alive or relay.stop_requested:
                        break
                if frame is not None:
                    yield _format_mjpeg_part(frame)
        finally:
            relay.detach(grace_s=1.8)

    return ctype, generate


def disconnect_camera(raw_host, immediate=True):
    """Tutup koneksi stream upstream agar ESP32-CAM langsung bebas dan tidak perlu reset."""
    host = normalize_host(raw_host)
    if not host:
        return False
    with _lock:
        relay = _relays.pop(host, None) if immediate else _relays.get(host)
    if relay is None:
        return False
    if immediate:
        relay.stop_now()
    else:
        relay.detach(grace_s=0.4)
    return True


def get_snapshot(raw_host, timeout=4.0, auto=False, sync_enabled=True, allow_stale_cache=True):
    """Ambil 1 frame JPEG dari ESP32-CAM.

    Jika stream aktif sudah memiliki frame terbaru, pakai frame tersebut langsung (0ms)
    sehingga tidak bertabrakan dengan loop stream di ESP32-CAM.
    Jika dipanggil dalam mode otomatis (auto=True) saat Auto-Sync OFF, proses ditolak.
    """
    if auto and not sync_enabled:
        raise MLError("auto_sync_off", "Auto-Sync sedang nonaktif (OFF); pengambilan snapshot otomatis dilewati.", status=409)
    host = normalize_host(raw_host)
    if not host:
        raise MLError("bad_request", "IP kamera tidak valid.", status=400)

    with _lock:
        relay = _relays.get(host)
        cached = _frame_cache.get(host)
        if relay is not None and relay.alive and cached and (time.time() - cached["ts"]) < 3.0 and _is_valid_jpeg_bytes(cached["data"]):
            return cached["data"]

    hostname, explicit_port = split_host_port(host)
    base = f"http://{hostname}:{explicit_port}" if explicit_port else f"http://{hostname}"

    last_err = None
    for path in CAPTURE_PATHS:
        try:
            r = requests.get(
                f"{base}{path}",
                timeout=(min(timeout, 2.5), timeout),
                headers={"Connection": "close", "Cache-Control": "no-store"},
            )
            if r.status_code == 200 and _is_jpeg_response(r):
                with _lock:
                    _frame_cache[host] = {"data": r.content, "ts": time.time()}
                return r.content
        except Exception as e:  # noqa: BLE001
            last_err = e

    if allow_stale_cache and not auto:
        with _lock:
            cached = _frame_cache.get(host)
            if cached and (time.time() - cached["ts"]) < 10.0 and _is_valid_jpeg_bytes(cached["data"]):
                return cached["data"]

    raise MLError("camera_unreachable", f"Gagal mengambil snapshot dari ESP32-CAM ({host}): {last_err or 'tidak merespons'}", status=502)


def _check_stream_url_quick(url, timeout=1.2):
    resp = None
    try:
        resp = requests.get(url, stream=True, timeout=(timeout, timeout), headers={"Connection": "close"})
        if resp.status_code != 200:
            return False
        ctype = (resp.headers.get("Content-Type") or "").lower()
        if "multipart/x-mixed-replace" in ctype or "image/jpeg" in ctype:
            return True
        chunk = _read_chunk(resp, 512)
        return bool(chunk and (b"--" in chunk or b"\xff\xd8" in chunk or b"Content-Type" in chunk))
    except Exception:  # noqa: BLE001
        return False
    finally:
        _force_close_response(resp)


def probe_camera(raw_host, timeout=1.2, use_cache=False):
    """Periksa ketersediaan kamera pada satu host (opsional untuk diagnostik / pencarian manual)."""
    host = normalize_host(raw_host)
    if not host:
        raise MLError("bad_request", "IP atau hostname kamera tidak valid.", status=400)

    t0 = time.time()
    hostname, explicit_port = split_host_port(host)
    port_main = explicit_port or 80

    main_open = _tcp_open(hostname, port_main, timeout=min(timeout, 0.7))
    port81_open = (not explicit_port) and _tcp_open(hostname, 81, timeout=min(timeout, 0.5))
    if not main_open and not port81_open:
        return {"reachable": False, "ip": host, "latency_ms": round((time.time() - t0) * 1000)}

    capture_url = None
    capture_path = None
    stream_url = None
    stream_port = None
    stream_path = None

    if main_open:
        base_main = f"http://{hostname}:{port_main}" if explicit_port else f"http://{hostname}"
        for path in CAPTURE_PATHS:
            try:
                r = requests.get(
                    f"{base_main}{path}",
                    timeout=(timeout, timeout),
                    headers={"Connection": "close", "Cache-Control": "no-store"},
                )
                if r.status_code == 200 and _is_jpeg_response(r):
                    capture_url = f"{base_main}{path}"
                    capture_path = path
                    with _lock:
                        _frame_cache[host] = {"data": r.content, "ts": time.time()}
                    break
            except Exception:  # noqa: BLE001
                continue

    for surl in _stream_candidates(host):
        if _check_stream_url_quick(surl, timeout=min(timeout + 0.2, 1.5)):
            parsed = urlparse(surl)
            stream_url = surl
            stream_port = parsed.port or 80
            stream_path = parsed.path
            with _lock:
                _known_stream_url[host] = surl
            break

    reachable = bool(capture_url or stream_url)
    return {
        "reachable": reachable,
        "ip": host,
        "hostname": hostname,
        "capture_url": capture_url,
        "capture_path": capture_path,
        "stream_url": stream_url,
        "stream_port": stream_port,
        "stream_path": stream_path,
        "mode_recommended": "stream" if stream_url else ("foto" if capture_url else "stream"),
        "latency_ms": round((time.time() - t0) * 1000),
    }


def local_lan_ips():
    """Kumpulkan IP lokal IPv4 pada adapter WiFi/LAN aktif (prioritaskan WiFi/gateway, hindari adapter virtual)."""
    preferred = []
    secondary = []
    virtual = []

    def _classify_add(ip_str, bucket):
        try:
            addr = ipaddress.ip_address(ip_str)
            if isinstance(addr, ipaddress.IPv4Address) and not addr.is_loopback and not addr.is_link_local:
                if addr.is_private and ip_str not in preferred and ip_str not in secondary and ip_str not in virtual:
                    bucket.append(ip_str)
        except ValueError:
            pass

    for target in ("8.8.8.8", "1.1.1.1", "192.168.1.1", "192.168.43.1", "192.168.4.1"):
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.settimeout(0.2)
            s.connect((target, 80))
            _classify_add(s.getsockname()[0], preferred)
            s.close()
        except OSError:
            pass

    try:
        if platform.system().lower().startswith("win"):
            out = subprocess.check_output(["ipconfig"], text=True, errors="ignore", timeout=2)
            blocks = re.split(r"\r?\n(?=\S)", out)
            for blk in blocks:
                head = blk.splitlines()[0].lower() if blk.splitlines() else ""
                is_virt = any(v in head for v in ("vethernet", "wsl", "virtualbox", "vmware", "docker", "hyper-v", "loopback", "bluetooth", "vpn", "tun", "tap"))
                is_wifi = any(w in head for w in ("wi-fi", "wifi", "wireless", "wlan"))
                has_gw = bool(re.search(r"(?:Default Gateway|Gateway)[^:\n]*:\s*\d{1,3}(?:\.\d{1,3}){3}", blk, flags=re.IGNORECASE))
                for m in re.finditer(r"IPv4[^:\n]*:\s*(\d{1,3}(?:\.\d{1,3}){3})", blk, flags=re.IGNORECASE):
                    ip_val = m.group(1)
                    if is_virt:
                        _classify_add(ip_val, virtual)
                    elif is_wifi or has_gw:
                        _classify_add(ip_val, preferred)
                    else:
                        _classify_add(ip_val, secondary)
        else:
            out = subprocess.check_output(["ip", "-4", "addr"], text=True, errors="ignore", timeout=2)
            for line in out.splitlines():
                m = re.search(r"inet\s+(\d{1,3}(?:\.\d{1,3}){3})/", line)
                if not m:
                    continue
                low = line.lower()
                if any(v in low for v in ("docker", "veth", "virbr", "br-", "tun", "tap")):
                    _classify_add(m.group(1), virtual)
                elif any(w in low for w in ("wlan", "wlp", "wifi", "wl")):
                    _classify_add(m.group(1), preferred)
                else:
                    _classify_add(m.group(1), secondary)
    except Exception:  # noqa: BLE001
        pass

    try:
        for res in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            _classify_add(res[4][0], secondary)
    except OSError:
        pass

    result = preferred + secondary
    return result if result else virtual


def arp_neighbors():
    ips = []
    try:
        cmd = ["arp", "-a"] if platform.system().lower().startswith("win") else ["ip", "neigh"]
        out = subprocess.check_output(cmd, text=True, errors="ignore", timeout=2)
        for m in _IPV4_RE.finditer(out):
            ip_str = m.group(1)
            try:
                addr = ipaddress.ip_address(ip_str)
                last_octet = int(ip_str.split(".")[-1])
                if addr.is_private and not addr.is_loopback and not addr.is_multicast and 1 <= last_octet <= 254:
                    if ip_str not in ips:
                        ips.append(ip_str)
            except ValueError:
                continue
    except Exception:  # noqa: BLE001
        pass
    return ips


def discover_cameras(extra_ips=None, fast=False):
    if is_vercel():
        return {"local": False, "cameras": [], "subnets": [], "scanned": 0, "elapsed_ms": 0}

    t0 = time.time()
    my_ips = local_lan_ips()
    my_ip_set = set(my_ips)
    priority = []
    seen = set()

    def _push(host, source):
        h = normalize_host(host)
        if not h or h in my_ip_set or h in seen:
            return
        seen.add(h)
        priority.append((h, source))

    for h in (extra_ips or []):
        _push(h, "saved")
    for h in MDNS_CANDIDATES:
        _push(h, "mdns")
    for h in arp_neighbors():
        _push(h, "arp")
    for h in AP_CANDIDATES:
        _push(h, "ap")

    subnets = []
    subnet_hosts = []
    for lip in my_ips[:2]:
        net = ipaddress.ip_network(f"{lip}/24", strict=False)
        net_str = str(net)
        if net_str in subnets:
            continue
        subnets.append(net_str)
        if not fast:
            for host_ip in net.hosts():
                hs = str(host_ip)
                if hs not in my_ip_set and hs not in seen:
                    seen.add(hs)
                    subnet_hosts.append((hs, "lan_scan"))

    candidates = priority + subnet_hosts
    open_candidates = []

    def _check_ports(item):
        host, source = item
        hostname, port = split_host_port(host)
        p_main = port or 80
        to = 0.7 if source in ("saved", "mdns", "ap") else 0.36
        if _tcp_open(hostname, p_main, timeout=to):
            return item
        if not port and _tcp_open(hostname, 81, timeout=0.32):
            return item
        return None

    workers = min(96, max(16, len(candidates)))
    with ThreadPoolExecutor(max_workers=workers) as pool:
        for f in as_completed([pool.submit(_check_ports, item) for item in candidates]):
            res = f.result()
            if res:
                open_candidates.append(res)

    cameras = []
    if open_candidates:
        with ThreadPoolExecutor(max_workers=min(16, len(open_candidates))) as pool:
            fut_map = {pool.submit(probe_camera, host, 1.3, False): (host, source) for host, source in open_candidates}
            for f in as_completed(fut_map):
                host, source = fut_map[f]
                try:
                    info = f.result()
                    if info.get("reachable"):
                        info["source"] = source
                        cameras.append(info)
                except Exception:  # noqa: BLE001
                    continue

    order_rank = {"saved": 0, "mdns": 1, "arp": 2, "ap": 3, "lan_scan": 4}
    cameras.sort(key=lambda c: (order_rank.get(c.get("source"), 9), c.get("latency_ms", 9999)))

    return {
        "local": True,
        "cameras": cameras,
        "subnets": subnets,
        "local_ips": my_ips,
        "scanned": len(candidates),
        "elapsed_ms": round((time.time() - t0) * 1000),
    }
