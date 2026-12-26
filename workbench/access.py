"""Loopback administration and explicitly paired, limited LAN browser sessions."""
from __future__ import annotations

from collections import deque
from datetime import date
from ipaddress import ip_address
import re
import secrets
from threading import Lock
from time import monotonic

from .api import ApiError, api, ROUTES
from .db import get_db, now_iso
from .inbox import quick_note_create
from .tasks import list_tasks, save_task

CODE_SECONDS = 300
SESSION_SECONDS = 12 * 3600
_REMOTE = {
    ("GET", "/api/companion"),
    ("POST", "/api/companion/capture"),
    ("POST", "/api/companion/logout"),
}


class Access:
    def __init__(self):
        self.lock = Lock()
        self.code = None
        self.sessions = {}
        self.serial = 0
        self.log = deque(maxlen=100)

    def issue(self):
        with self.lock:
            self.code = f"{secrets.randbelow(100_000_000):08d}"
            self.deadline = monotonic() + CODE_SECONDS
            self.attempts = 5
            return {"code": self.code, "seconds": CODE_SECONDS}

    def purge(self):
        self.sessions = {t: d for t, d in self.sessions.items() if d["expires"] > monotonic()}

    def pair(self, body):
        with self.lock:
            code = str(body.get("code", "")).strip()
            if not self.code or monotonic() >= self.deadline or self.attempts <= 0:
                raise ApiError(403, "请在本机重新生成配对码")
            self.attempts -= 1
            if not re.fullmatch("[0-9]{8}", code) or not secrets.compare_digest(code, self.code):
                raise ApiError(403, "配对码无效")
            self.code = None
            self.purge()
            self.serial += 1
            token = secrets.token_urlsafe(32)
            self.sessions[token] = {
                "id": self.serial, "name": str(body.get("name") or "").strip()[:40] or "浏览器",
                "created": now_iso(), "expires": monotonic() + SESSION_SECONDS,
            }
            return {"token": token}

    def authorize(self, method, path, headers, remote):
        if path == "/api/access/pair" and method == "POST":
            return
        if remote or path == "/api/companion" or path.startswith("/api/companion/"):
            if (method, path) not in _REMOTE and not (
                method == "PUT" and re.fullmatch(r"/api/companion/tasks/[0-9]+", path)
            ):
                raise ApiError(403, "该操作仅限本机浏览器")
            auth = headers.get("Authorization", "")
            with self.lock:
                self.purge()
                if not auth.startswith("Bearer ") or auth[7:] not in self.sessions:
                    raise ApiError(401, "请在本机设置中生成配对码")
                if path == "/api/companion/logout":
                    del self.sessions[auth[7:]]

    def record(self, method, path, status, remote):
        if path == "/api/access/log" or (method == "GET" and status < 400):
            return
        # Only record registered route templates. Never retain input, queries or raw paths.
        label = next((regex.pattern[1:-1] for verb, regex, _ in ROUTES
                      if verb == method and regex.fullmatch(path)), None)
        if label:
            label = re.sub(r"\(\?P<\w+>[^)]*\)", ":id", label)
        elif path in ("/api/ai/stream", "/api/claw/stream", "/api/claw/approve-stream"):
            label = path
        else:
            label = "其他请求"
        with self.lock:
            self.log.appendleft(dict(time=now_iso(), action=method + " " + label,
                                     status=status, source="局域网" if remote else "本机"))


access = Access()


def validate_request(handler, method, path):
    address, port = handler.connection.getsockname()[:2]
    peer = ip_address(handler.client_address[0])
    host = handler.headers.get("Host", "").lower()
    allowed = {address}
    if ip_address(address).is_loopback:
        allowed.add("localhost")
    valid = {f"{name}:{port}" for name in allowed}
    if port == 80:
        valid.update(allowed)
    if host not in valid:
        raise ApiError(403, "请用本机或局域网 IP 地址访问")
    remote = not (peer.is_loopback and ip_address(address).is_loopback)
    if path.startswith("/api/"):
        origin = handler.headers.get("Origin")
        if (origin is not None and origin.lower() != "http://" + host) or handler.headers.get(
            "Sec-Fetch-Site"
        ) in ("cross-site", "same-site"):
            raise ApiError(403, "请在知行台页面操作")
        if method in ("POST", "PUT") and handler.headers.get_content_type() != "application/json":
            raise ApiError(415, "请使用 JSON 请求")
        access.authorize(method, path, handler.headers, remote)
    return remote


@api("POST", "/api/access/code")
def issue_code(req):
    return access.issue()


@api("POST", "/api/access/pair")
def pair(req):
    return access.pair(req.body)


@api("GET", "/api/access/devices")
def devices(req):
    with access.lock:
        access.purge()
        return {"items": [{k: device[k] for k in ("id", "name", "created")}
                          for device in access.sessions.values()]}


@api("DELETE", "/api/access/devices/<int:did>")
def revoke(req):
    with access.lock:
        access.sessions = {k: v for k, v in access.sessions.items() if v["id"] != int(req.p("did"))}
    return {"ok": True}


@api("GET", "/api/access/log")
def recent(req):
    with access.lock:
        return {"items": list(access.log)}


@api("GET", "/api/companion")
def companion(req):
    today = date.today()
    conn = get_db()
    try:
        tasks = [{k: row[k] for k in ("id", "content", "done", "focus_date", "due_date")}
                 for row in list_tasks(conn, today)]
        events = conn.execute("SELECT title,start_time,end_time FROM events WHERE date=? ORDER BY start_time",
                              (today.isoformat(),))
        return {"today": today.isoformat(), "tasks": tasks, "events": [dict(r) for r in events]}
    finally:
        conn.close()


@api("PUT", "/api/companion/tasks/<int:tid>")
def toggle(req):
    done = req.body.get("done")
    if not isinstance(done, bool):
        raise ApiError(400, "请选择任务状态")
    tid = int(req.p("tid"))
    conn = get_db()
    try:
        conn.execute("BEGIN IMMEDIATE")
        if not any(row["id"] == tid for row in list_tasks(conn, date.today())):
            raise ApiError(404, "未找到今日任务")
        save_task(conn, {"done": done}, tid)
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


@api("POST", "/api/companion/capture")
def capture(req):
    quick_note_create(req)
    return {"ok": True}


@api("POST", "/api/companion/logout")
def logout(req):
    return {"ok": True}
