from __future__ import annotations

import os
import plistlib
import shutil
import struct
import subprocess
import sys
import tempfile
import zlib

from .api import api
from .common import ApiError

APP_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP_BUNDLE_NAME = "知行台.app"
APP_BUNDLE_PATH = os.path.expanduser(f"~/Applications/{APP_BUNDLE_NAME}")
LAUNCH_AGENT_LABEL = "com.dreamsong.workbench"
LAUNCH_AGENT_PATH = os.path.expanduser(f"~/Library/LaunchAgents/{LAUNCH_AGENT_LABEL}.plist")
DEFAULT_PORT = 8765


def _detect_python() -> str:
    venv_py = os.path.join(APP_DIR, ".venv", "bin", "python")
    if os.path.isfile(venv_py) and os.access(venv_py, os.X_OK):
        return venv_py
    return sys.executable or "/usr/bin/python3"


def _make_png_bytes(size: int = 512) -> bytes:
    """Generate a macOS HIG-compliant squircle icon PNG (~80.5% body + 9.75% margin + soft shadow)."""
    w = h = size
    # macOS Big Sur+ HIG: 824x824 squircle inside 1024x1024 canvas (~9.77% margin per side)
    pad = size * 0.0977
    body = size - 2.0 * pad
    radius = body * 0.225
    cx0 = pad + radius
    cx1 = size - 1.0 - pad - radius
    cy0 = pad + radius
    cy1 = size - 1.0 - pad - radius

    sh_dy = size * 0.018
    sh_blur = size * 0.036

    bars = (
        (0.22, 0.78, 0.30, 0.375, 0.98),
        (0.22, 0.64, 0.465, 0.54, 0.90),
        (0.22, 0.48, 0.63, 0.705, 0.78),
    )

    rows = []
    for y in range(h):
        row = bytearray([0])
        ny = (y - pad) / body
        dy_box = cy0 - y if y < cy0 else (y - cy1 if y > cy1 else 0.0)
        ys = y - sh_dy
        dy_sh = cy0 - ys if ys < cy0 else (ys - cy1 if ys > cy1 else 0.0)

        active_bar = None
        for bx0, bx1, by0, by1, ba in bars:
            if by0 - 0.01 <= ny <= by1 + 0.01:
                active_bar = (bx0, bx1, by0, by1, ba)
                break

        for x in range(w):
            dx_box = cx0 - x if x < cx0 else (x - cx1 if x > cx1 else 0.0)
            dist = (dx_box * dx_box + dy_box * dy_box) ** 0.5 - radius

            if dist > 1.0:
                dist_sh = (dx_box * dx_box + dy_sh * dy_sh) ** 0.5 - radius
                if 0.0 < dist_sh < sh_blur:
                    t_sh = 1.0 - dist_sh / sh_blur
                    sa = int(72 * t_sh * t_sh)
                    row.extend((8, 28, 24, sa))
                elif dist_sh <= 0.0:
                    row.extend((8, 28, 24, 72))
                else:
                    row.extend((0, 0, 0, 0))
                continue

            alpha = 255 if dist <= 0.0 else int((1.0 - dist) * 255)
            nx = (x - pad) / body

            t = max(0.0, min(1.0, (nx + ny) * 0.5))
            r = 34.0 + (18.0 - 34.0) * t
            g = 163.0 + (107.0 - 163.0) * t
            b = 134.0 + (88.0 - 134.0) * t

            if -2.5 <= dist <= 0.0 and ny < 0.35:
                hi = 0.16 * (1.0 - ny / 0.35)
                r = r * (1.0 - hi) + 255.0 * hi
                g = g * (1.0 - hi) + 255.0 * hi
                b = b * (1.0 - hi) + 255.0 * hi

            if active_bar is not None:
                bx0, bx1, by0, by1, ba = active_bar
                br = (by1 - by0) * 0.5
                bcy = (by0 + by1) * 0.5
                bcx0 = bx0 + br
                bcx1 = bx1 - br
                bdx = bcx0 - nx if nx < bcx0 else (nx - bcx1 if nx > bcx1 else 0.0)
                bdy = ny - bcy
                bdist = ((bdx * bdx + bdy * bdy) ** 0.5 - br) * body
                if bdist < 1.0:
                    cov = 1.0 if bdist <= 0.0 else (1.0 - bdist)
                    mix = ba * cov
                    r = r * (1.0 - mix) + 255.0 * mix
                    g = g * (1.0 - mix) + 255.0 * mix
                    b = b * (1.0 - mix) + 255.0 * mix

            row.extend((int(r), int(g), int(b), alpha))
        rows.append(bytes(row))

    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    idat = zlib.compress(b"".join(rows), 6)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def _build_icns(dest_icns: str) -> bool:
    """Build a standard macOS .icns file directly with embedded PNG chunks (128/256/512px)."""
    try:
        chunks = []
        for tag, sz in ((b"ic07", 128), (b"ic08", 256), (b"ic09", 512)):
            png = _make_png_bytes(sz)
            chunks.append(tag + struct.pack(">I", len(png) + 8) + png)
        body = b"".join(chunks)
        icns_bytes = b"icns" + struct.pack(">I", len(body) + 8) + body
        with open(dest_icns, "wb") as fh:
            fh.write(icns_bytes)
        return os.path.isfile(dest_icns) and os.path.getsize(dest_icns) > 1000
    except Exception:
        return False


def _is_agent_loaded() -> bool:
    if sys.platform != "darwin":
        return False
    try:
        proc = subprocess.run(
            ["launchctl", "list", LAUNCH_AGENT_LABEL],
            capture_output=True,
            text=True,
            timeout=5,
        )
        return proc.returncode == 0
    except Exception:
        return False


def get_mac_status() -> dict:
    return {
        "is_mac": sys.platform == "darwin",
        "app_installed": os.path.isdir(APP_BUNDLE_PATH),
        "app_path": APP_BUNDLE_PATH,
        "autostart_installed": os.path.isfile(LAUNCH_AGENT_PATH),
        "autostart_loaded": _is_agent_loaded(),
        "autostart_path": LAUNCH_AGENT_PATH,
        "python_path": _detect_python(),
    }


@api("GET", "/api/system/mac-status")
def system_mac_status(req):
    return get_mac_status()


@api("POST", "/api/system/install-app")
def system_install_app(req):
    if sys.platform != "darwin":
        raise ApiError(400, "启动台应用图标仅支持 macOS 系统")
    contents_dir = os.path.join(APP_BUNDLE_PATH, "Contents")
    macos_dir = os.path.join(contents_dir, "MacOS")
    res_dir = os.path.join(contents_dir, "Resources")
    os.makedirs(macos_dir, exist_ok=True)
    os.makedirs(res_dir, exist_ok=True)

    has_icon = _build_icns(os.path.join(res_dir, "AppIcon.icns"))
    info_plist = {
        "CFBundleName": "知行台",
        "CFBundleDisplayName": "知行台",
        "CFBundleIdentifier": "com.dreamsong.knoflow.app",
        "CFBundleVersion": "3.0",
        "CFBundleShortVersionString": "3.0",
        "CFBundleExecutable": "launcher",
        "CFBundlePackageType": "APPL",
        "LSUIElement": False,
        "NSHighResolutionCapable": True,
    }
    if has_icon:
        info_plist["CFBundleIconFile"] = "AppIcon"
    with open(os.path.join(contents_dir, "Info.plist"), "wb") as fh:
        plistlib.dump(info_plist, fh)

    py_bin = _detect_python()
    port = int(req.body.get("port") or DEFAULT_PORT)
    launcher_path = os.path.join(macos_dir, "launcher")
    launcher_code = f"""#!/bin/zsh
APP_DIR="{APP_DIR}"
PY_BIN="{py_bin}"
if [ ! -x "$PY_BIN" ]; then
  PY_BIN="/usr/bin/python3"
fi
HOST="127.0.0.1"
PORT="{port}"
URL="http://${{HOST}}:${{PORT}}"
LOG_FILE="${{APP_DIR}}/data/server.log"
mkdir -p "${{APP_DIR}}/data"

if ! /usr/bin/nc -z "$HOST" "$PORT" >/dev/null 2>&1; then
  cd "$APP_DIR"
  nohup "$PY_BIN" "${{APP_DIR}}/server.py" --host "$HOST" --port "$PORT" >> "$LOG_FILE" 2>&1 &
  for i in $(seq 1 25); do
    if /usr/bin/nc -z "$HOST" "$PORT" >/dev/null 2>&1; then
      break
    fi
    sleep 0.2
  done
fi

/usr/bin/open "$URL"
"""
    with open(launcher_path, "w", encoding="utf-8") as fh:
        fh.write(launcher_code)
    os.chmod(launcher_path, 0o755)
    # Remove legacy 个人工作台.app so Launchpad cleanly displays 知行台
    legacy_app = os.path.expanduser("~/Applications/个人工作台.app")
    lsreg = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
    if os.path.isdir(legacy_app):
        if os.path.isfile(lsreg):
            subprocess.run([lsreg, "-u", legacy_app], capture_output=True)
        shutil.rmtree(legacy_app, ignore_errors=True)
    # Refresh Finder / Launchpad icon cache
    subprocess.run(["touch", APP_BUNDLE_PATH], capture_output=True)
    if os.path.isfile(lsreg):
        subprocess.run([lsreg, "-f", APP_BUNDLE_PATH], capture_output=True)
    return {"ok": True, "status": get_mac_status()}


@api("POST", "/api/system/uninstall-app")
def system_uninstall_app(req):
    if os.path.isdir(APP_BUNDLE_PATH):
        shutil.rmtree(APP_BUNDLE_PATH, ignore_errors=True)
    return {"ok": True, "status": get_mac_status()}


@api("POST", "/api/system/install-autostart")
def system_install_autostart(req):
    if sys.platform != "darwin":
        raise ApiError(400, "开机自启服务仅支持 macOS 系统")
    os.makedirs(os.path.dirname(LAUNCH_AGENT_PATH), exist_ok=True)
    log_dir = os.path.join(APP_DIR, "data")
    os.makedirs(log_dir, exist_ok=True)
    py_bin = _detect_python()
    port = int(req.body.get("port") or DEFAULT_PORT)

    plist_data = {
        "Label": LAUNCH_AGENT_LABEL,
        "ProgramArguments": [
            py_bin,
            os.path.join(APP_DIR, "server.py"),
            "--host", "127.0.0.1",
            "--port", str(port),
        ],
        "WorkingDirectory": APP_DIR,
        "RunAtLoad": True,
        "KeepAlive": {"SuccessfulExit": False},
        "StandardOutPath": os.path.join(log_dir, "server.log"),
        "StandardErrorPath": os.path.join(log_dir, "server.log"),
        "EnvironmentVariables": {
            "PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
            "PYTHONUNBUFFERED": "1",
        },
    }
    with open(LAUNCH_AGENT_PATH, "wb") as fh:
        plistlib.dump(plist_data, fh)

    uid = str(os.getuid())
    subprocess.run(["launchctl", "bootout", f"gui/{uid}", LAUNCH_AGENT_PATH], capture_output=True)
    proc = subprocess.run(["launchctl", "bootstrap", f"gui/{uid}", LAUNCH_AGENT_PATH], capture_output=True, text=True)
    if proc.returncode != 0:
        subprocess.run(["launchctl", "load", "-w", LAUNCH_AGENT_PATH], capture_output=True)
    return {"ok": True, "status": get_mac_status()}


@api("POST", "/api/system/uninstall-autostart")
def system_uninstall_autostart(req):
    if sys.platform == "darwin":
        uid = str(os.getuid())
        subprocess.run(["launchctl", "bootout", f"gui/{uid}", LAUNCH_AGENT_PATH], capture_output=True)
        subprocess.run(["launchctl", "unload", "-w", LAUNCH_AGENT_PATH], capture_output=True)
    if os.path.isfile(LAUNCH_AGENT_PATH):
        os.remove(LAUNCH_AGENT_PATH)
    return {"ok": True, "status": get_mac_status()}
