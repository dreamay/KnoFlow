from __future__ import annotations

import base64
from datetime import datetime
import hashlib
import mimetypes
import os
import re
import shutil
import subprocess
import sys
import tempfile
import uuid
import zipfile

from .api import api
from .common import ApiError, get_db, now_iso, require_project, row_of

from .db import DATA_DIR

VERSIONS_ROOT = os.path.join(DATA_DIR, "file_versions")

TEXT_EXTS = {
    ".md", ".markdown", ".txt", ".json", ".yaml", ".yml", ".toml", ".ini", ".cfg",
    ".py", ".js", ".ts", ".tsx", ".jsx", ".html", ".css", ".scss", ".sql", ".sh",
    ".zsh", ".xml", ".csv", ".tsv", ".log", ".env", ".java", ".go", ".rs", ".swift",
}
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"}
ARCHIVE_SKIP_DIRS = {
    ".git", ".svn", ".hg", ".venv", "venv", "node_modules", "__pycache__",
    ".pytest_cache", ".mypy_cache", ".next", "dist", "build", "target", ".idea", ".vscode",
}


def _project_root(conn, pid: int) -> tuple[dict, str]:
    proj = dict(row_of(conn, "projects", pid, "项目"))
    raw = (proj.get("local_path") or "").strip()
    if not raw:
        raise ApiError(400, "该项目尚未绑定本机工作目录，请先在项目编辑中选择文件夹")
    root = os.path.realpath(os.path.expanduser(raw))
    if not os.path.isdir(root):
        raise ApiError(404, f"绑定的本机目录不存在：{root}")
    return proj, root


def _safe_join(root: str, rel: str) -> tuple[str, str]:
    clean = (rel or "").strip().replace("\\", "/").lstrip("/")
    target = os.path.realpath(os.path.join(root, clean)) if clean else root
    if target != root and not target.startswith(root + os.sep):
        raise ApiError(403, "不允许访问项目工作目录以外的路径")
    norm_rel = "" if target == root else os.path.relpath(target, root).replace("\\", "/")
    return target, norm_rel


def _file_ext(name: str) -> str:
    _, ext = os.path.splitext(name)
    return ext.lstrip(".").upper() or "FILE"


def _sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _run_git(root: str, args: list[str], timeout: int = 20) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(
            ["git", "-C", root, *args],
            capture_output=True,
            text=True,
            timeout=timeout,
        )
    except FileNotFoundError:
        raise ApiError(500, "本机未检测到 git 命令")
    except subprocess.TimeoutExpired:
        raise ApiError(504, "Git 命令执行超时")


def _open_native(path: str, reveal: bool = False) -> None:
    if sys.platform == "darwin":
        cmd = ["open", "-R", path] if reveal else ["open", path]
    elif os.name == "nt":
        cmd = ["explorer", "/select,", path] if reveal else ["cmd", "/c", "start", "", path]
    else:
        cmd = ["xdg-open", os.path.dirname(path) if reveal else path]
    subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def _open_in_app(path: str, app_key: str) -> str:
    app_key = (app_key or "finder").strip().lower()
    if sys.platform != "darwin":
        _open_native(path, reveal=False)
        return "默认文件管理器"
    app_map = {
        "finder": ("访达", ["open", path]),
        "terminal": ("终端", ["open", "-a", "Terminal", path]),
        "vscode": ("VS Code", ["open", "-a", "Visual Studio Code", path]),
        "cursor": ("Cursor", ["open", "-a", "Cursor", path]),
        "xcode": ("Xcode", ["open", "-a", "Xcode", path]),
    }
    label, cmd = app_map.get(app_key, ("访达", ["open", path]))
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=10)
    if proc.returncode != 0:
        if app_key != "finder":
            raise ApiError(400, f"未能启动 {label}，请确认本机已安装该应用，或改用「访达打开」")
        raise ApiError(500, proc.stderr.strip() or "打开目录失败")
    return label


def _suggest_next_version(conn, pid: int, rel: str) -> str:
    row = conn.execute(
        "SELECT version_tag FROM file_versions WHERE project_id=? AND rel_path=? ORDER BY id DESC LIMIT 1",
        (pid, rel),
    ).fetchone()
    if not row:
        return "v1.0"
    m = re.match(r"^v?(\d+)\.(\d+)$", str(row["version_tag"]).strip(), re.I)
    if m:
        return f"v{m.group(1)}.{int(m.group(2)) + 1}"
    cnt = conn.execute(
        "SELECT COUNT(*) FROM file_versions WHERE project_id=? AND rel_path=?",
        (pid, rel),
    ).fetchone()[0]
    return f"v1.{cnt}"


def _create_file_snapshot(conn, pid: int, root: str, rel: str, version_tag: str, note: str) -> dict:
    target, norm_rel = _safe_join(root, rel)
    if not os.path.isfile(target):
        raise ApiError(404, "目标文件不存在，无法创建版本快照")
    stat = os.stat(target)
    if stat.st_size > 100 * 1024 * 1024:
        raise ApiError(400, "单个文件超过 100MB，暂不支持创建快照")
    tag = (version_tag or "").strip()[:40] or _suggest_next_version(conn, pid, norm_rel)
    proj_dir = os.path.join(VERSIONS_ROOT, f"project_{pid}")
    os.makedirs(proj_dir, exist_ok=True)
    stored_name = uuid.uuid4().hex + os.path.splitext(target)[1]
    stored_path = os.path.join(proj_dir, stored_name)
    shutil.copy2(target, stored_path)
    digest = _sha256(stored_path)
    stat = os.stat(stored_path)

    now = now_iso()
    cur = conn.execute(
        "INSERT INTO file_versions (project_id,rel_path,version_tag,note,file_size,sha256,stored_path,created_at) VALUES (?,?,?,?,?,?,?,?)",
        (pid, norm_rel, tag, (note or "").strip()[:500], stat.st_size, digest, stored_path, now),
    )
    conn.commit()
    return dict(row_of(conn, "file_versions", cur.lastrowid, "文件版本"))


# ==================== 1. 目录选择与一键打开 ====================


@api("POST", "/api/projects/pick-dir")
def project_pick_dir(req):
    if sys.platform != "darwin":
        raise ApiError(400, "当前系统不支持访达选目录，请直接粘贴路径")
    try:
        proc = subprocess.run(
            ["osascript", "-e", 'POSIX path of (choose folder with prompt "选择项目对应的本机工作目录")'],
            capture_output=True,
            text=True,
            timeout=120,
        )
    except Exception as exc:
        raise ApiError(500, f"打开目录选择器失败：{exc}")
    if proc.returncode != 0 or not proc.stdout.strip():
        return {"cancelled": True}
    path = proc.stdout.strip().rstrip("/")
    return {"cancelled": False, "path": path, "name": os.path.basename(path)}


@api("POST", "/api/projects/<int:pid>/open-workspace")
def project_open_workspace(req):
    pid = int(req.p("pid"))
    conn = get_db()
    try:
        proj, root = _project_root(conn, pid)
    finally:
        conn.close()
    target = str((req.body or {}).get("app") or proj.get("preferred_app") or "finder")
    opened_by = _open_in_app(root, target)
    return {"ok": True, "opened_by": opened_by, "path": root}


# ==================== 2. 项目工作目录文件浏览 & 重要文件置顶 ====================


@api("GET", "/api/projects/<int:pid>/fs/list")
def project_fs_list(req):
    pid = int(req.p("pid"))
    rel = req.q("rel")
    conn = get_db()
    try:
        proj, root = _project_root(conn, pid)
        target, norm_rel = _safe_join(root, rel)
        if not os.path.isdir(target):
            raise ApiError(404, "目录不存在")
        pin_rows = conn.execute(
            "SELECT id, rel_path, label FROM project_files WHERE project_id=?",
            (pid,),
        ).fetchall()
        pin_map = {r["rel_path"]: {"id": r["id"], "label": r["label"]} for r in pin_rows}
        ver_rows = conn.execute(
            "SELECT rel_path, COUNT(*) AS cnt FROM file_versions WHERE project_id=? GROUP BY rel_path",
            (pid,),
        ).fetchall()
        ver_map = {r["rel_path"]: r["cnt"] for r in ver_rows}
    finally:
        conn.close()

    dirs, files = [], []
    try:
        entries = list(os.scandir(target))
    except PermissionError:
        raise ApiError(403, "没有读取该目录的权限")

    for entry in entries:
        if entry.name.startswith("."):
            continue
        try:
            st = entry.stat()
        except OSError:
            continue
        entry_rel = f"{norm_rel}/{entry.name}" if norm_rel else entry.name
        mtime = datetime.fromtimestamp(st.st_mtime).isoformat(timespec="seconds")
        if entry.is_dir():
            dirs.append({"name": entry.name, "rel": entry_rel, "mtime": mtime})
        elif entry.is_file():
            ext_low = os.path.splitext(entry.name)[1].lower()
            pin = pin_map.get(entry_rel)
            files.append({
                "name": entry.name,
                "rel": entry_rel,
                "ext": _file_ext(entry.name),
                "size": st.st_size,
                "mtime": mtime,
                "is_text": ext_low in TEXT_EXTS,
                "is_image": ext_low in IMAGE_EXTS,
                "is_pinned": bool(pin),
                "pin_id": pin["id"] if pin else None,
                "pin_label": pin["label"] if pin else "",
                "version_count": ver_map.get(entry_rel, 0),
            })

    dirs.sort(key=lambda d: d["name"].lower())
    files.sort(key=lambda f: (0 if f["is_pinned"] else 1, f["name"].lower()))

    breadcrumbs = [{"name": os.path.basename(root) or proj["name"], "rel": ""}]
    if norm_rel:
        acc = ""
        for part in norm_rel.split("/"):
            acc = f"{acc}/{part}" if acc else part
            breadcrumbs.append({"name": part, "rel": acc})
    return {
        "root": root,
        "rel": norm_rel,
        "breadcrumbs": breadcrumbs,
        "dirs": dirs,
        "files": files,
    }


@api("GET", "/api/projects/<int:pid>/fs/read")
def project_fs_read(req):
    pid = int(req.p("pid"))
    rel = req.q("rel")
    conn = get_db()
    try:
        _, root = _project_root(conn, pid)
    finally:
        conn.close()
    target, norm_rel = _safe_join(root, rel)
    if not os.path.isfile(target):
        raise ApiError(404, "文件不存在")
    st = os.stat(target)
    name = os.path.basename(target)
    ext_low = os.path.splitext(name)[1].lower()
    mtime = datetime.fromtimestamp(st.st_mtime).isoformat(timespec="seconds")
    base = {
        "rel": norm_rel,
        "name": name,
        "abs_path": target,
        "ext": _file_ext(name),
        "size": st.st_size,
        "mtime": mtime,
    }
    if ext_low in IMAGE_EXTS and st.st_size <= 8 * 1024 * 1024:
        mime = mimetypes.guess_type(target)[0] or "image/png"
        with open(target, "rb") as fh:
            b64 = base64.b64encode(fh.read()).decode("ascii")
        return {**base, "kind": "image", "data_url": f"data:{mime};base64,{b64}"}
    if ext_low in TEXT_EXTS and st.st_size <= 2 * 1024 * 1024:
        with open(target, "r", encoding="utf-8", errors="replace") as fh:
            content = fh.read()
        return {**base, "kind": "markdown" if ext_low in (".md", ".markdown") else "text", "content": content}
    return {**base, "kind": "binary"}


@api("POST", "/api/projects/<int:pid>/fs/open")
def project_fs_open(req):
    pid = int(req.p("pid"))
    rel = str((req.body or {}).get("rel") or "")
    reveal = bool((req.body or {}).get("reveal"))
    conn = get_db()
    try:
        _, root = _project_root(conn, pid)
    finally:
        conn.close()
    target, _ = _safe_join(root, rel)
    if not os.path.exists(target):
        raise ApiError(404, "文件或文件夹不存在")
    _open_native(target, reveal=reveal)
    return {"ok": True}


@api("POST", "/api/projects/<int:pid>/files/pin")
def project_file_pin(req):
    pid = int(req.p("pid"))
    body = req.body or {}
    rel = str(body.get("rel_path") or body.get("rel") or "").strip()
    label = str(body.get("label") or "").strip()[:80]
    if not rel:
        raise ApiError(400, "缺少文件路径")
    conn = get_db()
    try:
        _, root = _project_root(conn, pid)
        target, norm_rel = _safe_join(root, rel)
        if not os.path.exists(target):
            raise ApiError(404, "指定的文件不存在")
        now = now_iso()
        conn.execute(
            """
            INSERT INTO project_files (project_id, rel_path, label, pinned, sort_order, created_at)
            VALUES (?, ?, ?, 1, 0, ?)
            ON CONFLICT(project_id, rel_path) DO UPDATE SET label=excluded.label, pinned=1
            """,
            (pid, norm_rel, label, now),
        )
        conn.commit()
        row = conn.execute(
            "SELECT * FROM project_files WHERE project_id=? AND rel_path=?",
            (pid, norm_rel),
        ).fetchone()
        return {"ok": True, "item": dict(row)}
    finally:
        conn.close()


@api("DELETE", "/api/projects/<int:pid>/files/<int:fid>")
def project_file_unpin(req):
    pid = int(req.p("pid"))
    fid = int(req.p("fid"))
    conn = get_db()
    try:
        conn.execute("DELETE FROM project_files WHERE id=? AND project_id=?", (fid, pid))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


# ==================== 3. 版本管理：模式 A（Git 仓库面板） ====================


@api("GET", "/api/projects/<int:pid>/git/status")
def project_git_status(req):
    pid = int(req.p("pid"))
    conn = get_db()
    try:
        _, root = _project_root(conn, pid)
    finally:
        conn.close()
    if not os.path.exists(os.path.join(root, ".git")):
        return {"is_git": False}

    br = _run_git(root, ["rev-parse", "--abbrev-ref", "HEAD"])
    branch = br.stdout.strip() if br.returncode == 0 else "main"

    rem = _run_git(root, ["remote"])
    remotes = [r.strip() for r in (rem.stdout or "").splitlines() if r.strip()]

    st = _run_git(root, ["status", "--porcelain"])
    changes = []
    status_names = {"M": "修改", "A": "新增", "D": "删除", "R": "重命名", "?": "未跟踪", "U": "冲突"}
    for line in (st.stdout or "").splitlines():
        if len(line) < 4:
            continue
        code = line[:2]
        path = line[3:].strip().strip('"')
        key = "?" if "?" in code else (code.strip()[:1] or "M")
        changes.append({"code": code.strip() or "M", "status": status_names.get(key, "变更"), "path": path})

    lg = _run_git(root, ["log", "-n", "20", "--pretty=format:%H\t%h\t%ad\t%an\t%s", "--date=format:%Y-%m-%d %H:%M"])
    commits = []
    if lg.returncode == 0:
        for line in (lg.stdout or "").splitlines():
            parts = line.split("\t", 4)
            if len(parts) == 5:
                commits.append({
                    "hash": parts[0],
                    "short_hash": parts[1],
                    "date": parts[2],
                    "author": parts[3],
                    "subject": parts[4],
                })
    return {
        "is_git": True,
        "branch": branch,
        "has_remote": bool(remotes),
        "remotes": remotes,
        "dirty": bool(changes),
        "changes": changes[:100],
        "commits": commits,
    }


@api("GET", "/api/projects/<int:pid>/git/diff")
def project_git_diff(req):
    pid = int(req.p("pid"))
    commit = req.q("commit").strip()
    conn = get_db()
    try:
        _, root = _project_root(conn, pid)
    finally:
        conn.close()
    if not os.path.exists(os.path.join(root, ".git")):
        raise ApiError(400, "当前目录不是 Git 仓库")

    if commit:
        if not re.match(r"^[0-9a-fA-F]{4,40}$", commit):
            raise ApiError(400, "无效的提交哈希")
        proc = _run_git(root, ["show", "--stat", "--patch", "--no-color", commit])
        return {"commit": commit, "diff": (proc.stdout or "")[:12000]}

    st = _run_git(root, ["status", "--short"])
    df = _run_git(root, ["diff", "--stat", "HEAD"])
    patch = _run_git(root, ["diff", "--no-color", "HEAD"])
    text = f"【文件状态】\n{st.stdout.strip()}\n\n【改动统计】\n{df.stdout.strip()}\n\n【差异片段】\n{patch.stdout[:8000]}"
    return {"diff": text.strip()}


@api("POST", "/api/projects/<int:pid>/git/commit")
def project_git_commit(req):
    pid = int(req.p("pid"))
    msg = str((req.body or {}).get("message") or "").strip()
    if not msg:
        raise ApiError(400, "请输入提交说明")
    conn = get_db()
    try:
        _, root = _project_root(conn, pid)
    finally:
        conn.close()
    if not os.path.exists(os.path.join(root, ".git")):
        raise ApiError(400, "当前目录不是 Git 仓库")
    add_proc = _run_git(root, ["add", "-A"])
    if add_proc.returncode != 0:
        raise ApiError(500, f"git add 失败：{add_proc.stderr.strip()}")
    cm_proc = _run_git(root, ["commit", "-m", msg])
    if cm_proc.returncode != 0:
        err = (cm_proc.stderr or cm_proc.stdout or "").strip()
        if "nothing to commit" in err.lower():
            raise ApiError(400, "当前没有可提交的改动")
        raise ApiError(500, f"git commit 失败：{err[:240]}")
    return {"ok": True, "output": (cm_proc.stdout or "").strip()[:300]}


@api("POST", "/api/projects/<int:pid>/git/sync")
def project_git_sync(req):
    pid = int(req.p("pid"))
    action = str((req.body or {}).get("action") or "").strip().lower()
    if action not in ("pull", "push"):
        raise ApiError(400, "操作类型仅支持 pull 或 push")
    conn = get_db()
    try:
        _, root = _project_root(conn, pid)
    finally:
        conn.close()
    if not os.path.exists(os.path.join(root, ".git")):
        raise ApiError(400, "当前目录不是 Git 仓库")
    args = ["pull", "--rebase"] if action == "pull" else ["push"]
    proc = _run_git(root, args, timeout=45)
    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or "").strip()
        raise ApiError(500, f"git {action} 失败：{err[:280]}")
    return {"ok": True, "output": (proc.stdout or proc.stderr or "完成").strip()[:300]}


# ==================== 4. 版本管理：模式 B（文档文件快照 + 目录封版） ====================


def _snapshot_path(row):
    root = os.path.realpath(os.path.join(VERSIONS_ROOT, f"project_{row['project_id']}"))
    path = os.path.realpath(row["stored_path"])
    if not path.startswith(root + os.sep):
        return None
    return path


@api("GET", "/api/projects/<int:pid>/versions")
def project_versions_list(req):
    pid = int(req.p("pid"))
    rel = req.q("rel").strip()
    conn = get_db()
    try:
        require_project(conn, pid)
        if rel:
            rows = conn.execute(
                "SELECT * FROM file_versions WHERE project_id=? AND rel_path=? ORDER BY id DESC",
                (pid, rel),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM file_versions WHERE project_id=? ORDER BY id DESC LIMIT 100",
                (pid,),
            ).fetchall()
        items = []
        for r in rows:
            d = dict(r)
            d["exists"] = os.path.isfile(_snapshot_path(r) or "")
            d["file_name"] = "项目目录封版 (.zip)" if d["rel_path"] == "__ARCHIVE__" else os.path.basename(d["rel_path"])
            items.append(d)
        return {"items": items}
    finally:
        conn.close()


@api("POST", "/api/projects/<int:pid>/versions")
def project_version_create(req):
    pid = int(req.p("pid"))
    body = req.body or {}
    rel = str(body.get("rel_path") or body.get("rel") or "").strip()
    if not rel:
        raise ApiError(400, "请选择要保存版本的文件")
    conn = get_db()
    try:
        _, root = _project_root(conn, pid)
        item = _create_file_snapshot(
            conn,
            pid,
            root,
            rel,
            str(body.get("version_tag") or ""),
            str(body.get("note") or ""),
        )
        return {"ok": True, "item": item}
    finally:
        conn.close()


@api("POST", "/api/projects/<int:pid>/versions/<int:vid>/open")
def project_version_open(req):
    pid = int(req.p("pid"))
    vid = int(req.p("vid"))
    reveal = bool((req.body or {}).get("reveal"))
    conn = get_db()
    try:
        row = conn.execute("SELECT * FROM file_versions WHERE id=? AND project_id=?", (vid, pid)).fetchone()
        if not row:
            raise ApiError(404, "未找到该版本记录")
        path = _snapshot_path(row)
        if not path or not os.path.isfile(path):
            raise ApiError(404, "该版本的快照文件已丢失")
        _open_native(path, reveal=reveal)
        return {"ok": True}
    finally:
        conn.close()


@api("POST", "/api/projects/<int:pid>/versions/<int:vid>/restore")
def project_version_restore(req):
    pid = int(req.p("pid"))
    vid = int(req.p("vid"))
    conn = get_db()
    try:
        _, root = _project_root(conn, pid)
        row = conn.execute("SELECT * FROM file_versions WHERE id=? AND project_id=?", (vid, pid)).fetchone()
        if not row:
            raise ApiError(404, "未找到该版本记录")
        if row["rel_path"] == "__ARCHIVE__":
            raise ApiError(400, "项目打包归档不支持直接覆盖，请点击「访达定位」手动解压查看")
        src = _snapshot_path(row)
        if not src or not os.path.isfile(src):
            raise ApiError(404, "该版本的快照文件已丢失")
        dest, norm_rel = _safe_join(root, row["rel_path"])
        folder = os.path.dirname(dest)
        os.makedirs(folder, exist_ok=True)
        fd, staging = tempfile.mkstemp(dir=folder)
        os.close(fd)
        try:
            shutil.copy2(src, staging)
            if not row["sha256"] or _sha256(staging) != row["sha256"]:
                raise ApiError(409, "快照校验失败，原文件未修改")
            if os.path.isfile(dest):
                _create_file_snapshot(
                    conn, pid, root, norm_rel,
                    f"auto-backup-{datetime.now().strftime('%m%d-%H%M')}",
                    f"恢复到 {row['version_tag']} 前自动备份",
                )
            os.replace(staging, dest)
        finally:
            if os.path.exists(staging):
                os.unlink(staging)
        return {"ok": True, "restored_tag": row["version_tag"], "rel_path": norm_rel}
    finally:
        conn.close()


@api("DELETE", "/api/projects/<int:pid>/versions/<int:vid>")
def project_version_delete(req):
    pid = int(req.p("pid"))
    vid = int(req.p("vid"))
    conn = get_db()
    try:
        row = conn.execute("SELECT * FROM file_versions WHERE id=? AND project_id=?", (vid, pid)).fetchone()
        if not row:
            raise ApiError(404, "未找到该版本记录")
        stored = _snapshot_path(row)
        conn.execute("DELETE FROM file_versions WHERE id=? AND project_id=?", (vid, pid))
        conn.commit()
        if stored and os.path.isfile(stored) and not conn.execute(
            "SELECT 1 FROM file_versions WHERE stored_path=?", (row["stored_path"],)
        ).fetchone():
            try:
                os.remove(stored)
            except OSError:
                pass
        return {"ok": True}
    finally:
        conn.close()


@api("POST", "/api/projects/<int:pid>/archive")
def project_archive_create(req):
    pid = int(req.p("pid"))
    body = req.body or {}
    tag = str(body.get("version_tag") or "").strip()[:40] or f"archive-{datetime.now().strftime('%Y%m%d')}"
    note = str(body.get("note") or "").strip()[:500]
    conn = get_db()
    try:
        proj, root = _project_root(conn, pid)
        arch_dir = os.path.join(VERSIONS_ROOT, f"project_{pid}", "archives")
        os.makedirs(arch_dir, exist_ok=True)
        safe_tag = re.sub(r"[^a-zA-Z0-9._\u4e00-\u9fff-]", "_", tag)
        safe_name = re.sub(r"[^a-zA-Z0-9._\u4e00-\u9fff-]", "_", proj["name"])[:40]
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        zip_path = os.path.join(arch_dir, f"{safe_name}_{safe_tag}_{stamp}_{uuid.uuid4().hex}.zip")

        file_count = 0
        with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for cur_root, dirnames, filenames in os.walk(root):
                dirnames[:] = [
                    d for d in dirnames if not d.startswith(".") and d not in ARCHIVE_SKIP_DIRS
                    and os.path.realpath(os.path.join(cur_root, d)) != os.path.realpath(VERSIONS_ROOT)
                ]
                for fname in filenames:
                    if fname.startswith(".") or os.path.islink(os.path.join(cur_root, fname)):
                        continue
                    full = os.path.join(cur_root, fname)
                    try:
                        if os.path.getsize(full) > 50 * 1024 * 1024:
                            continue
                    except OSError:
                        continue
                    arcname = os.path.relpath(full, root)
                    zf.write(full, arcname)
                    file_count += 1
                    if file_count >= 1500:
                        break
                if file_count >= 1500:
                    break

        size = os.path.getsize(zip_path)
        digest = _sha256(zip_path)
        now = now_iso()
        desc = f"{note}（打包 {file_count} 个文件）" if note else f"打包 {file_count} 个文件"
        cur = conn.execute(
            "INSERT INTO file_versions (project_id,rel_path,version_tag,note,file_size,sha256,stored_path,created_at) VALUES (?,?,?,?,?,?,?,?)",
            (pid, "__ARCHIVE__", tag, desc[:500], size, digest, zip_path, now),
        )
        conn.commit()
        return {"ok": True, "item": dict(row_of(conn, "file_versions", cur.lastrowid, "归档版本")), "file_count": file_count}
    finally:
        conn.close()
