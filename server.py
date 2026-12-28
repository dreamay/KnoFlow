#!/usr/bin/env python3
"""知行台（KnoFlow）：本地 HTTP 服务与启动入口。"""
from __future__ import annotations

import argparse
import glob
import json
import mimetypes
import os
import sys
import threading
import time
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from workbench import routes  # noqa: F401
from workbench.access import access, validate_request
from workbench.ai import stream_ai_assist
from workbench.api import ApiError, dispatch_api
from workbench.research import start_research_loop
from workbench.backup import start_auto_backup_loop
from workbench.claw_agent import start_claw_heartbeat_loop, stream_claw_approval, stream_claw_turn
from workbench.db import get_db, init_db

APP_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(APP_DIR, "static")


class Handler(BaseHTTPRequestHandler):
    server_version = "Workbench/3.3"

    def log_message(self, fmt, *args):
        # BaseHTTPRequestHandler logs the entire URL, including search strings.
        pass

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        super().end_headers()

    def send_response(self, code, message=None):
        if getattr(self, "api_path", None):
            access.record(self.command, self.api_path, code, self.remote)
        super().send_response(code, message)

    def do_GET(self):
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")

    def do_PUT(self):
        self._dispatch("PUT")

    def do_DELETE(self):
        self._dispatch("DELETE")

    def _dispatch(self, method):
        parsed = urllib.parse.urlsplit(self.path)
        path = urllib.parse.unquote(parsed.path)
        query = {key: values[-1] for key, values in urllib.parse.parse_qs(parsed.query).items()}
        self.api_path = path if path.startswith("/api/") else None
        self.remote = self.client_address[0] != "127.0.0.1"
        try:
            self.remote = validate_request(self, method, path)
            if method == "POST" and path == "/api/ai/stream":
                body = self._read_json()
                self._serve_sse(stream_ai_assist(body))
            elif method == "POST" and path == "/api/claw/stream":
                body = self._read_json()
                self._serve_sse(stream_claw_turn(body))
            elif method == "POST" and path == "/api/claw/approve-stream":
                body = self._read_json()
                self._serve_sse(stream_claw_approval(body))
            elif path.startswith("/api/"):
                body = self._read_json(restoring=path == "/api/import") if method in ("POST", "PUT") else None
                self._send_json(dispatch_api(method, path, query, body))
            else:
                self._serve_static("/companion.html" if self.remote and path in ("/", "/index.html") else path)
        except ApiError as exc:
            self._send_json({"error": exc.message}, exc.status)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            sys.stderr.write("知行台请求处理异常，请查看设置中的操作记录\n")
            self._send_json({"error": "服务器内部错误"}, 500)

    def _read_json(self, restoring=False):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0:
            return {}
        if restoring and length > 64 * 1024 * 1024:
            raise ApiError(413, "备份超过 64 MiB，请使用 SQLite 快照恢复")
        if not restoring and length > 2_000_000:
            raise ApiError(413, "请求体过大")
        raw = self.rfile.read(length)
        if not raw:
            return {}
        try:
            body = json.loads(raw.decode("utf-8"))
            if not isinstance(body, dict):
                raise ApiError(400, "请求体应为 JSON 对象")
            return body
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ApiError(400, "请求体不是合法的 JSON")

    def _serve_sse(self, gen):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        try:
            for event in gen:
                chunk = f"data: {json.dumps(event, ensure_ascii=False)}\n\n".encode("utf-8")
                self.wfile.write(chunk)
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            return
        except ApiError as exc:
            err = f"data: {json.dumps({'error': exc.message}, ensure_ascii=False)}\n\n".encode("utf-8")
            try:
                self.wfile.write(err)
                self.wfile.flush()
            except Exception:
                pass
        except Exception:
            err = f"data: {json.dumps({'error': '流式输出中断，请稍后重试'}, ensure_ascii=False)}\n\n".encode("utf-8")
            try:
                self.wfile.write(err)
                self.wfile.flush()
            except Exception:
                pass

    def _send_json(self, data, status=200):
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(payload)

    def _serve_static(self, path):
        if path in ("/", ""):
            path = "/index.html"
        static_root = os.path.realpath(STATIC_DIR)
        target = os.path.realpath(os.path.join(static_root, path.lstrip("/")))
        if not (target == static_root or target.startswith(static_root + os.sep)):
            self._send_text(403, "Forbidden")
            return
        if not os.path.isfile(target):
            self._send_text(404, "Not Found")
            return
        content_type = mimetypes.guess_type(target)[0] or "application/octet-stream"
        if content_type.startswith("text/") or content_type in ("application/javascript", "application/json"):
            content_type += "; charset=utf-8"
        with open(target, "rb") as file:
            data = file.read()
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store, must-revalidate")
        self.end_headers()
        self.wfile.write(data)

    def _send_text(self, status, text):
        data = text.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def _watch_code_files() -> dict[str, float]:
    files = [os.path.join(APP_DIR, "server.py")] + glob.glob(os.path.join(APP_DIR, "workbench", "*.py"))
    snap: dict[str, float] = {}
    for path in files:
        try:
            snap[path] = os.path.getmtime(path)
        except OSError:
            pass
    return snap


def pick_port(host, port):
    for candidate in range(port, port + 30):
        try:
            server = ThreadingHTTPServer((host, candidate), Handler)
            server.server_close()
            return candidate
        except OSError:
            continue
    raise SystemExit(f"端口 {port}-{port + 29} 均被占用，请用 --port 指定其他端口")


def main():
    parser = argparse.ArgumentParser(description="知行台（KnoFlow）本地服务")
    parser.add_argument("--host", default="127.0.0.1", help="监听地址，默认仅本机")
    parser.add_argument("--port", type=int, default=8765, help="监听端口，默认 8765")
    parser.add_argument("--open", action="store_true", help="启动后自动打开浏览器")
    parser.add_argument("--no-reload", action="store_true", help="关闭代码变更自动热重载")
    parser.add_argument("--reset-links", action="store_true", help="重新写入预置资源导航")
    args = parser.parse_args()

    init_db()
    start_auto_backup_loop()
    start_research_loop()
    start_claw_heartbeat_loop()
    if args.reset_links:
        conn = get_db()
        try:
            conn.execute("DELETE FROM links")
            conn.execute("DELETE FROM meta WHERE key='links_seeded'")
            conn.commit()
        finally:
            conn.close()
        init_db()

    ThreadingHTTPServer.allow_reuse_address = True
    ThreadingHTTPServer.daemon_threads = True
    port = pick_port(args.host, args.port)
    server = ThreadingHTTPServer((args.host, port), Handler)
    reload_flag = {"requested": False}

    if not args.no_reload:
        initial = _watch_code_files()

        def _watcher():
            while not reload_flag["requested"]:
                time.sleep(1.5)
                current = _watch_code_files()
                if current != initial:
                    reload_flag["requested"] = True
                    sys.stderr.write("[知行台] 检测到后端代码更新，正在自动热重载最新服务…\n")
                    sys.stderr.flush()
                    try:
                        server.shutdown()
                    except Exception:
                        pass
                    return

        threading.Thread(target=_watcher, daemon=True, name="code-reloader").start()

    url_host = "127.0.0.1" if args.host in ("0.0.0.0", "::") else args.host
    url = f"http://{url_host}:{port}"
    print("知行台 · KnoFlow 已启动", flush=True)
    print(f"  访问地址: {url}", flush=True)
    if args.host == "0.0.0.0":
        print("  局域网浏览器需配对，请在本机「设置与数据」生成配对码", flush=True)
    print("  按 Ctrl+C 停止", flush=True)
    if args.open:
        try:
            webbrowser.open(url)
        except Exception:
            pass
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止", flush=True)
    finally:
        server.server_close()

    if reload_flag["requested"]:
        time.sleep(0.15)
        new_argv = [a for a in sys.argv[1:] if a != "--open"]
        os.execv(sys.executable, [sys.executable, os.path.abspath(__file__), *new_argv])


if __name__ == "__main__":
    main()
