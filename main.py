"""DeckTunes backend.

Talks to the Jellyfin server for the frontend and runs a small media proxy on
127.0.0.1, so the Steam UI (an https page) can play audio and show cover art
from a plain-http Jellyfin server without mixed-content blocking.
Only the Python standard library is used.
"""

import asyncio
import hashlib
import json
import os
import re
import socket
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import decky

REPO = "txkex/decktunes"


def _read_version() -> str:
    v = getattr(decky, "DECKY_PLUGIN_VERSION", None)
    if v:
        return str(v)
    try:
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "package.json"), encoding="utf-8") as f:
            return json.load(f).get("version", "0.0.0")
    except (OSError, ValueError):
        return "0.0.0"


def _newer(a: str, b: str) -> bool:
    """True when version a is newer than version b (1.2.10 > 1.2.9)."""
    def parts(v):
        out = []
        for p in re.split(r"[.\-+]", v or "0"):
            out.append(int(p) if p.isdigit() else 0)
        return out + [0] * (4 - len(out))
    return parts(a) > parts(b)


VERSION = _read_version()
CLIENT = "DeckTunes"
DEVICE = "Steam Deck"

# Formats the Steam client's Chromium plays natively. Everything else
# (ALAC, WMA, APE...) is converted by the server to lossless FLAC, unless MP3
# streaming is picked in Settings.
DIRECT_CONTAINERS = "mp3,flac,ogg,oga,opus,webm,wav,aac,m4a|aac,mp4|aac"
# Optional MP3 streaming (kbps), picked in Settings. Off by default.
MP3_BITRATES = ("320", "256", "192", "128")

CONFIG_PATH = os.path.join(decky.DECKY_PLUGIN_SETTINGS_DIR, "config.json")
ID_RE = re.compile(r"^[0-9a-fA-F-]{16,64}$")

_config: dict = {}
_config_lock = threading.Lock()


# --------------------------------------------------------------------------- #
# config
# --------------------------------------------------------------------------- #

def _load_config() -> None:
    global _config
    try:
        with open(CONFIG_PATH, "r", encoding="utf-8") as f:
            _config = json.load(f)
    except (OSError, ValueError):
        _config = {}
    if not _config.get("deviceId"):
        _config["deviceId"] = uuid.uuid4().hex
        _save_config()


def _save_config() -> None:
    os.makedirs(os.path.dirname(CONFIG_PATH), exist_ok=True)
    tmp = CONFIG_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(_config, f, indent=2)
    os.replace(tmp, CONFIG_PATH)


def _auth_header(token: str | None = None) -> str:
    parts = [
        f'Client="{CLIENT}"',
        f'Device="{DEVICE}"',
        f'DeviceId="{_config.get("deviceId", "")}"',
        f'Version="{VERSION}"',
    ]
    tok = token if token is not None else _config.get("token")
    if tok:
        parts.append(f'Token="{tok}"')
    return "MediaBrowser " + ", ".join(parts)


# Decky's bundled Python doesn't know where SteamOS keeps its trusted
# certificates, so https fails with CERTIFICATE_VERIFY_FAILED unless we load
# them ourselves.
CA_FILES = (
    "/etc/ssl/certs/ca-certificates.crt",                 # SteamOS / Arch, Debian
    "/etc/ca-certificates/extracted/tls-ca-bundle.pem",   # SteamOS / Arch
    "/etc/pki/tls/certs/ca-bundle.crt",                   # Fedora
    "/etc/ssl/cert.pem",
)
_trusted: ssl.SSLContext | None = None


def _trusted_ctx() -> ssl.SSLContext:
    """A context that checks certificates against the system's trusted list."""
    global _trusted
    if _trusted is None:
        ctx = ssl.create_default_context()
        for f in CA_FILES:
            if os.path.isfile(f):
                try:
                    ctx.load_verify_locations(cafile=f)
                    break
                except (OSError, ssl.SSLError):
                    continue
        else:
            try:
                import certifi  # only if it happens to be there
                ctx.load_verify_locations(cafile=certifi.where())
            except Exception:
                pass
        _trusted = ctx
    return _trusted


def _ssl_ctx() -> ssl.SSLContext:
    """For the Jellyfin server: honours "Allow self-signed certificate"."""
    if _config.get("insecure"):
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        return ctx
    return _trusted_ctx()


def _server_candidates(url: str) -> list:
    url = (url or "").strip().rstrip("/")
    if not url:
        return []
    if re.match(r"^https?://", url, re.I):
        return [url]
    return ["https://" + url, "http://" + url]


def _probe_server(url: str):
    """Find the server's real base address (follows http->https redirects)."""
    last = None
    for cand in _server_candidates(url):
        req = urllib.request.Request(cand + "/System/Info/Public", headers={"Accept": "application/json"})
        ctx = _ssl_ctx() if cand.lower().startswith("https") else None
        try:
            with urllib.request.urlopen(req, timeout=8, context=ctx) as resp:
                info = json.loads(resp.read().decode("utf-8"))
                base = resp.geturl()
                base = base[: base.lower().rfind("/system/info/public")] or cand
                return base.rstrip("/"), info
        except Exception as e:
            last = e
    raise last or RuntimeError("Enter the server address")


# --------------------------------------------------------------------------- #
# blocking HTTP helpers (run in a worker thread)
# --------------------------------------------------------------------------- #

def _request(method: str, url: str, body=None, headers=None, timeout=20, jellyfin=True):
    data = None
    hdrs = {"Accept": "application/json"}
    if jellyfin:
        hdrs["Authorization"] = hdrs["X-Emby-Authorization"] = _auth_header()
    if headers:
        hdrs.update(headers)
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        hdrs["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=method, headers=hdrs)
    ctx = None
    if url.lower().startswith("https"):
        ctx = _ssl_ctx() if jellyfin else _trusted_ctx()
    with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
        raw = resp.read()
        if not raw:
            return None
        try:
            return json.loads(raw.decode("utf-8"))
        except ValueError:
            return raw.decode("utf-8", "replace")


def _jf(method: str, path: str, params=None, body=None, timeout=20):
    server = _config.get("server")
    if not server:
        raise RuntimeError("Not signed in")
    if not path.startswith("/"):
        raise ValueError("bad path")
    url = server + path
    if params:
        clean = {k: v for k, v in params.items() if v is not None and v != ""}
        if clean:
            url += ("&" if "?" in url else "?") + urllib.parse.urlencode(clean, doseq=True)
    return _request(method, url, body, timeout=timeout)


def _err(e: Exception) -> dict:
    if isinstance(e, urllib.error.HTTPError):
        if e.code == 401:
            return {"ok": False, "error": "Wrong username or password, or the session expired.", "status": 401}
        return {"ok": False, "error": f"Server answered {e.code} {e.reason}", "status": e.code}
    if isinstance(e, urllib.error.URLError):
        return {"ok": False, "error": f"Can't reach the server ({e.reason})"}
    if isinstance(e, (socket.timeout, TimeoutError)):
        return {"ok": False, "error": "The server took too long to answer"}
    return {"ok": False, "error": str(e)}


# --------------------------------------------------------------------------- #
# lyrics
# --------------------------------------------------------------------------- #

_LRC_LINE = re.compile(r"\[(\d+):(\d+(?:\.\d+)?)\]")


def _parse_lrc(text: str) -> list:
    out = []
    for line in text.splitlines():
        stamps = _LRC_LINE.findall(line)
        if not stamps:
            continue
        words = _LRC_LINE.sub("", line).strip()
        for m, s in stamps:
            out.append({"t": int(m) * 60 + float(s), "text": words})
    out.sort(key=lambda l: l["t"])
    return out


def _lyrics_blocking(item_id: str, artist: str, title: str, album: str, duration: float) -> dict:
    # 1. the server's own lyrics (embedded or .lrc beside the file)
    try:
        j = _jf("GET", f"/Audio/{item_id}/Lyrics", timeout=8)
        lines = (j or {}).get("Lyrics") or []
        if lines:
            synced = all(l.get("Start") is not None for l in lines)
            if synced:
                return {"ok": True, "source": "Jellyfin", "synced": [
                    {"t": (l.get("Start") or 0) / 10_000_000, "text": l.get("Text", "")} for l in lines]}
            return {"ok": True, "source": "Jellyfin", "plain": "\n".join(l.get("Text", "") for l in lines)}
    except Exception:
        pass

    # 2. LRCLIB, if the user allows web lyrics
    if not _config.get("webLyrics", True) or not title:
        return {"ok": True, "none": True}
    q = {"track_name": title, "artist_name": artist or ""}
    if album:
        q["album_name"] = album
    if duration:
        q["duration"] = int(round(duration))
    hdr = {"User-Agent": f"DeckTunes/{VERSION} (Decky plugin)"}
    best = None
    try:
        best = _request("GET", "https://lrclib.net/api/get?" + urllib.parse.urlencode(q), headers=hdr, timeout=8, jellyfin=False)
    except Exception:
        best = None
    if not isinstance(best, dict) or not (best.get("syncedLyrics") or best.get("plainLyrics")):
        try:
            res = _request("GET", "https://lrclib.net/api/search?" + urllib.parse.urlencode(
                {"track_name": title, "artist_name": artist or ""}), headers=hdr, timeout=8, jellyfin=False)
            if isinstance(res, list) and res:
                best = next((r for r in res if r.get("syncedLyrics")), res[0])
        except Exception:
            best = None
    if isinstance(best, dict):
        if best.get("syncedLyrics"):
            return {"ok": True, "source": "LRCLIB", "synced": _parse_lrc(best["syncedLyrics"])}
        if best.get("plainLyrics"):
            return {"ok": True, "source": "LRCLIB", "plain": best["plainLyrics"]}
    return {"ok": True, "none": True}


# --------------------------------------------------------------------------- #
# stream addresses
# --------------------------------------------------------------------------- #

def _audio_url(item: str, quality: str) -> str:
    """q=original: the file as is, lossless FLAC fallback for formats the
    Deck can't play. q=320/256/192/128: MP3 at most that many kbps (MP3s
    already at or under it are sent as they are)."""
    q = {
        "UserId": _config.get("userId", ""),
        "DeviceId": _config.get("deviceId", ""),
        "TranscodingProtocol": "http",
    }
    if quality in MP3_BITRATES:
        kbps = int(quality)
        q.update({
            "Container": "mp3",
            "TranscodingContainer": "mp3",
            "AudioCodec": "mp3",
            "MaxStreamingBitrate": str(kbps * 1000),
            "AudioBitRate": str(kbps * 1000),
        })
    else:
        q.update({
            "Container": DIRECT_CONTAINERS,
            "TranscodingContainer": "flac",
            "AudioCodec": "flac",
            "MaxStreamingBitrate": "999999999",
        })
    return f"{_config.get('server')}/Audio/{item}/universal?" + urllib.parse.urlencode(q)


def _image_url(item: str, w: str = "300", itype: str = "Primary") -> str:
    q = {"maxWidth": w, "maxHeight": w, "quality": "90"}
    return f"{_config.get('server')}/Items/{item}/Images/{itype}?" + urllib.parse.urlencode(q)


def _open_upstream(url: str, range_header: str | None = None, method: str = "GET", timeout: int = 30):
    auth = _auth_header()
    hdrs = {"User-Agent": f"DeckTunes/{VERSION}", "Authorization": auth, "X-Emby-Authorization": auth}
    if range_header:
        hdrs["Range"] = range_header
    req = urllib.request.Request(url, headers=hdrs, method=method)
    ctx = _ssl_ctx() if url.lower().startswith("https") else None
    return urllib.request.urlopen(req, timeout=timeout, context=ctx)


# --------------------------------------------------------------------------- #
# downloads
# --------------------------------------------------------------------------- #

DOWNLOADS_PATH = os.path.join(decky.DECKY_PLUGIN_SETTINGS_DIR, "downloads.json")
EXT_BY_TYPE = {
    "audio/flac": "flac", "audio/x-flac": "flac", "audio/mpeg": "mp3", "audio/mp3": "mp3",
    "audio/mp4": "m4a", "audio/x-m4a": "m4a", "audio/aac": "aac", "audio/ogg": "ogg",
    "audio/opus": "opus", "audio/wav": "wav", "audio/x-wav": "wav", "audio/webm": "webm",
}
TYPE_BY_EXT = {v: k for k, v in reversed(list(EXT_BY_TYPE.items()))}
TYPE_BY_EXT["jpg"] = "image/jpeg"

_dl_lock = threading.Lock()
_downloads: dict = {}      # id -> {"path", "size", "quality", "item", "added"}
_dl_queue: list = []       # items waiting
_dl_active: dict = {}      # id -> {"item", "got", "total", "state", "error"}
_dl_wake = threading.Event()
_dl_stop = threading.Event()
_dl_cancel = threading.Event()


def _default_download_dir() -> str:
    home = getattr(decky, "DECKY_USER_HOME", None) or os.path.expanduser("~")
    return os.path.join(home, "Music", "DeckTunes")


def _download_dir() -> str:
    return _config.get("downloadDir") or _default_download_dir()


def _load_downloads() -> None:
    global _downloads
    try:
        with open(DOWNLOADS_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
        # forget files that were deleted outside the plugin
        _downloads = {k: v for k, v in data.items() if os.path.isfile(v.get("path", ""))}
    except (OSError, ValueError):
        _downloads = {}


def _save_downloads() -> None:
    os.makedirs(os.path.dirname(DOWNLOADS_PATH), exist_ok=True)
    tmp = DOWNLOADS_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(_downloads, f)
    os.replace(tmp, DOWNLOADS_PATH)


_BAD_CHARS = re.compile(r'[\\/:*?"<>|\x00-\x1f]')


def _safe(name: str, fallback: str) -> str:
    name = _BAD_CHARS.sub("_", (name or "").strip()).strip(". ")
    return (name or fallback)[:120]


def _art_path(art_id: str) -> str:
    return os.path.join(_download_dir(), ".art", f"{art_id}.jpg")


def _download_one(item: dict) -> None:
    iid = item["Id"]
    quality = _config.get("downloadQuality", "original")
    state = _dl_active[iid]
    state["state"] = "downloading"
    artist = _safe(item.get("AlbumArtist") or ", ".join(item.get("Artists") or []), "Unknown artist")
    album = _safe(item.get("Album"), "Unknown album")
    num = item.get("IndexNumber")
    title = _safe(item.get("Name"), iid)
    base = os.path.join(_download_dir(), artist, album, (f"{num:02d} - " if isinstance(num, int) else "") + title)
    os.makedirs(os.path.dirname(base), exist_ok=True)

    with _open_upstream(_audio_url(iid, quality), timeout=60) as resp:
        ctype = (resp.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        ext = EXT_BY_TYPE.get(ctype, "mp3" if quality in MP3_BITRATES else "flac")
        total = int(resp.headers.get("Content-Length") or 0)
        state["total"] = total
        final = f"{base}.{ext}"
        part = final + ".part"
        with open(part, "wb") as f:
            while True:
                if _dl_cancel.is_set() or _dl_stop.is_set():
                    raise InterruptedError("cancelled")
                chunk = resp.read(256 * 1024)
                if not chunk:
                    break
                f.write(chunk)
                state["got"] += len(chunk)
        os.replace(part, final)

    # cover art, once per album, so it shows when offline
    art_id = item["Id"] if (item.get("ImageTags") or {}).get("Primary") else item.get("AlbumId")
    if art_id and (item.get("ImageTags") or item.get("AlbumPrimaryImageTag")) and not os.path.isfile(_art_path(art_id)):
        try:
            with _open_upstream(_image_url(art_id, "600"), timeout=20) as r:
                data = r.read()
            os.makedirs(os.path.dirname(_art_path(art_id)), exist_ok=True)
            with open(_art_path(art_id), "wb") as f:
                f.write(data)
        except Exception:
            pass

    with _dl_lock:
        _downloads[iid] = {
            "path": final,
            "size": os.path.getsize(final),
            "quality": quality,
            "added": int(time.time()),
            "item": item,
        }
        _save_downloads()


def _download_worker() -> None:
    while not _dl_stop.is_set():
        _dl_wake.wait(2)
        _dl_wake.clear()
        while not _dl_stop.is_set():
            with _dl_lock:
                if not _dl_queue:
                    _dl_cancel.clear()
                    break
                item = _dl_queue.pop(0)
            iid = item["Id"]
            try:
                _download_one(item)
                with _dl_lock:
                    _dl_active.pop(iid, None)
            except Exception as e:
                with _dl_lock:
                    if _dl_cancel.is_set() or _dl_stop.is_set():
                        _dl_active.pop(iid, None)
                    else:
                        _dl_active[iid].update({"state": "error", "error": str(e)})
                # leave no half files behind
                for root, _dirs, files in os.walk(_download_dir()):
                    for fn in files:
                        if fn.endswith(".part"):
                            try:
                                os.remove(os.path.join(root, fn))
                            except OSError:
                                pass


def _clean_art() -> None:
    """Delete saved cover art that no download uses any more."""
    used = set()
    for v in _downloads.values():
        it = v.get("item") or {}
        used.update(x for x in (it.get("Id"), it.get("AlbumId")) if x)
    art_dir = os.path.join(_download_dir(), ".art")
    if not os.path.isdir(art_dir):
        return
    for fn in os.listdir(art_dir):
        if fn.endswith(".jpg") and fn[:-4] not in used:
            try:
                os.remove(os.path.join(art_dir, fn))
            except OSError:
                pass


def _remove_empty_dirs(path: str) -> None:
    root = os.path.abspath(_download_dir())
    d = os.path.dirname(os.path.abspath(path))
    while d.startswith(root) and d != root:
        try:
            os.rmdir(d)  # only succeeds when empty
        except OSError:
            break
        d = os.path.dirname(d)


# --------------------------------------------------------------------------- #
# local media proxy
# --------------------------------------------------------------------------- #

PASS_HEADERS = ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges",
                "Cache-Control", "Last-Modified", "ETag")
RANGE_RE = re.compile(r"bytes=(\d*)-(\d*)")


class _ProxyHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "DeckTunes"

    def log_message(self, fmt, *args):  # keep the plugin log quiet
        pass

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Range")
        self.send_header("Access-Control-Expose-Headers", "Content-Length, Content-Range")

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_HEAD(self):
        self._serve(head=True)

    def do_GET(self):
        self._serve(head=False)

    def _fail(self, code: int):
        self.send_response(code)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _serve(self, head: bool):
        parsed = urllib.parse.urlparse(self.path)
        parts = parsed.path.strip("/").split("/")
        qs = urllib.parse.parse_qs(parsed.query)
        if len(parts) != 2 or not ID_RE.match(parts[1]):
            self._fail(404)
            return
        kind, item = parts

        if kind == "audio":
            # a downloaded copy plays from disk (works offline)
            dl = _downloads.get(item)
            if dl and _config.get("preferDownloads", True) and os.path.isfile(dl["path"]):
                self._serve_file(dl["path"], head)
                return
            if not _config.get("token"):
                self._fail(401)
                return
            quality = (qs.get("q") or ["original"])[0]
            self._serve_upstream(_audio_url(item, quality), head)
            return

        if kind == "image":
            w = (qs.get("w") or ["300"])[0]
            w = w if w.isdigit() else "300"
            itype = (qs.get("type") or ["Primary"])[0]
            itype = itype if itype in ("Primary", "Backdrop", "Thumb") else "Primary"
            # art saved with downloads is used first: faster, no data, works offline
            art = _art_path(item)
            if itype == "Primary" and os.path.isfile(art):
                self._serve_file(art, head)
                return
            if not _config.get("token"):
                self._fail(404)
                return
            self._serve_upstream(_image_url(item, w, itype), head)
            return

        self._fail(404)

    def _serve_file(self, path: str, head: bool):
        size = os.path.getsize(path)
        ext = path.rsplit(".", 1)[-1].lower()
        start, end = 0, size - 1
        status = 200
        m = RANGE_RE.match(self.headers.get("Range") or "")
        if m and size:
            a, b = m.groups()
            if a:
                start = int(a)
                end = int(b) if b else size - 1
            elif b:  # last N bytes
                start = max(0, size - int(b))
            end = min(end, size - 1)
            if start > end:
                self.send_response(416)
                self._cors()
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            status = 206
        self.send_response(status)
        self._cors()
        self.send_header("Content-Type", TYPE_BY_EXT.get(ext, "application/octet-stream"))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1))
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if head:
            return
        try:
            with open(path, "rb") as f:
                f.seek(start)
                left = end - start + 1
                while left > 0:
                    chunk = f.read(min(256 * 1024, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
        except (BrokenPipeError, ConnectionResetError, socket.timeout):
            self.close_connection = True

    def _serve_upstream(self, url: str, head: bool, quiet: bool = False) -> bool:
        """Pass a server response through. With quiet=True a failure sends
        nothing and returns False, so the caller can fall back."""
        try:
            resp = _open_upstream(url, self.headers.get("Range"), "HEAD" if head else "GET", timeout=15 if quiet else 30)
        except urllib.error.HTTPError as e:
            if not quiet:
                self._fail(e.code)
            return False
        except Exception:
            if not quiet:
                self._fail(502)
            return False
        with resp:
            self.send_response(resp.status)
            self._cors()
            length = resp.headers.get("Content-Length")
            for h in PASS_HEADERS:
                v = resp.headers.get(h)
                if v:
                    self.send_header(h, v)
            chunked = length is None and not head
            if chunked:
                self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            if head:
                return True
            try:
                while True:
                    chunk = resp.read(64 * 1024)
                    if not chunk:
                        break
                    if chunked:
                        self.wfile.write(f"{len(chunk):X}\r\n".encode() + chunk + b"\r\n")
                    else:
                        self.wfile.write(chunk)
                if chunked:
                    self.wfile.write(b"0\r\n\r\n")
            except (BrokenPipeError, ConnectionResetError, socket.timeout):
                self.close_connection = True  # player seeked or stopped
        return True


class _ProxyServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


# --------------------------------------------------------------------------- #
# plugin
# --------------------------------------------------------------------------- #

class Plugin:
    _server: _ProxyServer | None = None
    _thread: threading.Thread | None = None

    async def _main(self):
        _load_config()
        _load_downloads()
        _clean_art()
        _dl_stop.clear()
        threading.Thread(target=_download_worker, daemon=True).start()
        self._start_proxy()
        decky.logger.info("DeckTunes started, media proxy on port %s", self.port())

    async def _unload(self):
        _dl_stop.set()
        _dl_wake.set()
        if self._server:
            self._server.shutdown()
            self._server.server_close()
            self._server = None
        decky.logger.info("DeckTunes unloaded")

    async def _uninstall(self):
        pass

    def _start_proxy(self):
        for port in (47815, 47816, 47817, 0):
            try:
                self._server = _ProxyServer(("127.0.0.1", port), _ProxyHandler)
                break
            except OSError:
                continue
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()

    def port(self) -> int:
        return self._server.server_address[1] if self._server else 0

    # ---- frontend calls ---------------------------------------------------

    async def get_state(self) -> dict:
        return {
            "server": _config.get("server", ""),
            "userId": _config.get("userId", ""),
            "userName": _config.get("userName", ""),
            "serverName": _config.get("serverName", ""),
            "signedIn": bool(_config.get("token")),
            "port": self.port(),
            "settings": _config.get("settings", {}),
            "insecure": bool(_config.get("insecure")),
            "webLyrics": _config.get("webLyrics", True),
        }

    async def login(self, server: str, username: str, password: str, insecure: bool = False) -> dict:
        if not (server or "").strip() or not username:
            return {"ok": False, "error": "Enter the server address and your username."}
        with _config_lock:
            _config["insecure"] = bool(insecure)

        def go():
            base, info = _probe_server(server)
            auth = _request("POST", base + "/Users/AuthenticateByName",
                            {"Username": username, "Pw": password or ""},
                            headers={"Authorization": _auth_header(token=""),
                                     "X-Emby-Authorization": _auth_header(token="")},
                            timeout=15)
            return base, info, auth

        try:
            server, info, auth = await asyncio.to_thread(go)
        except Exception as e:
            return _err(e)
        with _config_lock:
            _config.update({
                "server": server,
                "token": auth["AccessToken"],
                "userId": auth["User"]["Id"],
                "userName": auth["User"].get("Name", username),
                "serverName": (info or {}).get("ServerName", ""),
            })
            _save_config()
        # the password is never stored, only the session token
        return {"ok": True, "state": await self.get_state()}

    async def logout(self) -> dict:
        try:
            await asyncio.to_thread(_jf, "POST", "/Sessions/Logout", None, None, 5)
        except Exception:
            pass
        with _config_lock:
            for k in ("token", "userId", "userName"):
                _config.pop(k, None)
            _save_config()
        return {"ok": True}

    async def api(self, method: str, path: str, params: dict | None = None, body=None) -> dict:
        """Generic Jellyfin call. `{userId}` in the path is filled in."""
        if method not in ("GET", "POST", "DELETE"):
            return {"ok": False, "error": "bad method"}
        uid = _config.get("userId", "")
        path = path.replace("{userId}", uid)
        if params:
            params = {k: (v.replace("{userId}", uid) if isinstance(v, str) else v) for k, v in params.items()}
        try:
            data = await asyncio.to_thread(_jf, method, path, params, body)
            return {"ok": True, "data": data}
        except Exception as e:
            return _err(e)

    async def lyrics(self, item_id: str, artist: str, title: str, album: str, duration: float) -> dict:
        try:
            return await asyncio.to_thread(_lyrics_blocking, item_id, artist, title, album, duration)
        except Exception as e:
            return _err(e)

    async def save_settings(self, settings: dict) -> dict:
        with _config_lock:
            _config["settings"] = settings
            if "webLyrics" in settings:
                _config["webLyrics"] = bool(settings["webLyrics"])
            _save_config()
        return {"ok": True}

    # ---- downloads --------------------------------------------------------

    async def download(self, items: list) -> dict:
        """Queue songs for download. Songs already saved or queued are skipped."""
        added = 0
        with _dl_lock:
            for it in items or []:
                iid = (it or {}).get("Id", "")
                if not ID_RE.match(iid) or iid in _downloads or (iid in _dl_active and _dl_active[iid]["state"] != "error"):
                    continue
                _dl_active[iid] = {"item": it, "got": 0, "total": 0, "state": "queued", "error": None}
                _dl_queue.append(it)
                added += 1
        _dl_wake.set()
        return {"ok": True, "added": added}

    async def get_downloads(self) -> dict:
        with _dl_lock:
            saved = [{"item": v["item"], "size": v["size"], "quality": v.get("quality", "original"), "added": v.get("added", 0)}
                     for v in _downloads.values()]
            active = [{"item": v["item"], "got": v["got"], "total": v["total"], "state": v["state"], "error": v["error"]}
                      for v in _dl_active.values()]
        return {
            "ok": True,
            "saved": saved,
            "active": active,
            "bytes": sum(s["size"] for s in saved),
            "dir": _download_dir(),
            "quality": _config.get("downloadQuality", "original"),
            "preferDownloads": _config.get("preferDownloads", True),
        }

    async def downloaded_ids(self) -> list:
        with _dl_lock:
            return list(_downloads.keys())

    async def delete_downloads(self, ids: list) -> dict:
        removed = 0
        with _dl_lock:
            for iid in ids or []:
                d = _downloads.pop(iid, None)
                if not d:
                    continue
                try:
                    os.remove(d["path"])
                except OSError:
                    pass
                _remove_empty_dirs(d["path"])
                removed += 1
            _clean_art()
            _save_downloads()
        return {"ok": True, "removed": removed}

    async def cancel_downloads(self) -> dict:
        with _dl_lock:
            _dl_queue.clear()
            for k in [k for k, v in _dl_active.items() if v["state"] in ("queued", "error")]:
                _dl_active.pop(k, None)
            if _dl_active:
                _dl_cancel.set()
        return {"ok": True}

    async def clear_failed_downloads(self) -> dict:
        with _dl_lock:
            for k in [k for k, v in _dl_active.items() if v["state"] == "error"]:
                _dl_active.pop(k, None)
        return {"ok": True}

    async def set_download_settings(self, settings: dict) -> dict:
        with _config_lock:
            q = settings.get("quality")
            if q in ("original",) + MP3_BITRATES:
                _config["downloadQuality"] = q
            if "dir" in settings:
                d = (settings.get("dir") or "").strip()
                _config["downloadDir"] = d or None
            if "preferDownloads" in settings:
                _config["preferDownloads"] = bool(settings["preferDownloads"])
            _save_config()
        return await self.get_downloads()

    # ---- updates ----------------------------------------------------------

    async def check_update(self) -> dict:
        """Look at the latest GitHub release. Returns what the frontend needs
        to ask Decky to install it (Decky shows its own confirmation)."""
        def go():
            req = urllib.request.Request(
                f"https://api.github.com/repos/{REPO}/releases/latest",
                headers={"Accept": "application/vnd.github+json", "User-Agent": f"DeckTunes/{VERSION}"})
            with urllib.request.urlopen(req, timeout=10, context=_trusted_ctx()) as r:
                rel = json.loads(r.read().decode("utf-8"))
            latest = (rel.get("tag_name") or "").lstrip("v")
            asset = next((a for a in rel.get("assets", []) if a.get("name") == "DeckTunes.zip"), None)
            out = {"ok": True, "current": VERSION, "latest": latest, "notes": (rel.get("body") or "")[:1500],
                   "available": bool(asset) and _newer(latest, VERSION)}
            if out["available"]:
                # hash the exact file Decky will fetch, so it can verify it
                url = asset["browser_download_url"]
                with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": f"DeckTunes/{VERSION}"}), timeout=30, context=_trusted_ctx()) as r:
                    data = r.read()
                out.update({"url": url, "sha256": hashlib.sha256(data).hexdigest()})
            return out

        try:
            return await asyncio.to_thread(go)
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return {"ok": True, "current": VERSION, "latest": None, "available": False}
            return _err(e)
        except Exception as e:
            return _err(e)
