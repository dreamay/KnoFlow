from __future__ import annotations
import base64
import hashlib
import json
import mimetypes
import os
import re
import subprocess
import sys
import shutil
import tempfile
import threading
import webbrowser
from datetime import datetime
from .api import api
from .file_index import index as text_index
from .common import ApiError, get_db, like_pattern, now_iso, optional_id, require_project, row_of

TEXT_EXTS = {
    ".md", ".markdown", ".txt", ".json", ".yaml", ".yml", ".toml", ".ini", ".cfg",
    ".py", ".js", ".ts", ".jsx", ".tsx", ".html", ".htm", ".css", ".scss", ".sql",
    ".sh", ".zsh", ".bash", ".csv", ".tsv", ".xml", ".java", ".go", ".rs", ".swift",
    ".c", ".cpp", ".h", ".hpp", ".log", ".env", ".gitignore",
}
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".ico"}


def normalize_tags(raw) -> str:
    parts = []
    for part in re.split(r"[,，]", str(raw or "")):
        part = part.strip()
        if part and part not in parts:
            parts.append(part)
    return ",".join(parts)


def _open_native(path: str, reveal: bool = False) -> None:
    if not os.path.exists(path):
        raise ApiError(404, f"路径不存在：{path}")
    try:
        if sys.platform == "darwin":
            cmd = ["open", "-R", path] if reveal else ["open", path]
            subprocess.Popen(cmd)
        elif sys.platform.startswith("win"):
            if reveal:
                subprocess.Popen(["explorer", "/select,", path])
            else:
                os.startfile(path)
        else:
            target = os.path.dirname(path) if (reveal and os.path.isfile(path)) else path
            subprocess.Popen(["xdg-open", target])
    except OSError as exc:
        raise ApiError(500, f"无法调用本机程序打开：{exc}")


def _resolve_mount_path(conn, mount_id: int, rel: str = "") -> tuple[dict, str, str]:
    mount = dict(row_of(conn, "kb_mounts", mount_id, "知识库挂载目录"))
    root_real = os.path.realpath(os.path.expanduser(mount["root_path"]))
    if not os.path.isdir(root_real):
        raise ApiError(404, f"本机目录不存在或无法访问：{mount['root_path']}")
    clean_rel = str(rel or "").strip().strip("/")
    if clean_rel in ("", "."):
        return mount, root_real, ""
    candidate = os.path.realpath(os.path.join(root_real, clean_rel))
    if candidate != root_real and not candidate.startswith(root_real + os.sep):
        raise ApiError(403, "非法路径访问")
    norm_rel = os.path.relpath(candidate, root_real).replace(os.sep, "/")
    if norm_rel == ".":
        norm_rel = ""
    return mount, candidate, norm_rel


def _safe_entry_name(raw: str, label: str = "名称") -> str:
    name = str(raw or "").strip()
    if not name or name in (".", ".."):
        raise ApiError(400, f"{label}不能为空")
    if "/" in name or "\\" in name or "\x00" in name:
        raise ApiError(400, f"{label}不能包含路径分隔符")
    if len(name) > 120:
        raise ApiError(400, f"{label}过长")
    return name


# ==================== Local Mounted Knowledge Base APIs ====================

@api("GET", "/api/kb/mounts")
def kb_mount_list(req):
    conn = get_db()
    try:
        rows = conn.execute("SELECT * FROM kb_mounts ORDER BY sort_order ASC, id ASC").fetchall()
        items = []
        for row in rows:
            item = dict(row)
            expanded = os.path.expanduser(item["root_path"])
            item["exists"] = os.path.isdir(expanded)
            items.append(item)
        return {"items": items}
    finally:
        conn.close()


@api("POST", "/api/kb/mounts/pick")
def kb_mount_pick(req):
    if sys.platform != "darwin":
        raise ApiError(400, "当前系统不支持原生弹窗选目录，请直接输入本机文件夹路径")
    try:
        proc = subprocess.run(
            ["osascript", "-e", 'POSIX path of (choose folder with prompt "选择要同步到知识库的本机文件夹")'],
            capture_output=True,
            text=True,
            timeout=120,
        )
    except subprocess.TimeoutExpired:
        raise ApiError(408, "选择文件夹超时")
    except OSError as exc:
        raise ApiError(500, f"无法打开访达选择器：{exc}")
    if proc.returncode != 0:
        return {"cancelled": True}
    chosen = proc.stdout.strip().rstrip("/")
    if not chosen:
        return {"cancelled": True}
    return {"cancelled": False, "path": chosen, "name": os.path.basename(chosen) or chosen}


@api("POST", "/api/kb/mounts")
def kb_mount_create(req):
    raw_path = str(req.body.get("path") or req.body.get("root_path") or "").strip()
    if not raw_path:
        raise ApiError(400, "请填写本机文件夹路径")
    expanded = os.path.realpath(os.path.expanduser(raw_path))
    if not os.path.isdir(expanded):
        raise ApiError(400, f"文件夹不存在：{raw_path}")
    name = str(req.body.get("name") or "").strip()[:60] or os.path.basename(expanded) or expanded
    conn = get_db()
    try:
        dup = conn.execute("SELECT id FROM kb_mounts WHERE root_path=?", (expanded,)).fetchone()
        if dup:
            raise ApiError(400, "该本机目录已同步到知识库")
        max_order = conn.execute("SELECT COALESCE(MAX(sort_order), -1) AS m FROM kb_mounts").fetchone()["m"]
        now = now_iso()
        cur = conn.execute(
            "INSERT INTO kb_mounts (name, root_path, sort_order, created_at, updated_at) VALUES (?,?,?,?,?)",
            (name, expanded, max_order + 1, now, now),
        )
        conn.commit()
        item = dict(row_of(conn, "kb_mounts", cur.lastrowid, "知识库挂载目录"))
        item["exists"] = True
        return {"item": item}
    finally:
        conn.close()


@api("PUT", "/api/kb/mounts/<int:mid>")
def kb_mount_update(req):
    mid = int(req.p("mid"))
    conn = get_db()
    try:
        row = row_of(conn, "kb_mounts", mid, "知识库挂载目录")
        name = str(req.body.get("name", row["name"]) or "").strip()[:60]
        if not name:
            raise ApiError(400, "显示名称不能为空")
        conn.execute("UPDATE kb_mounts SET name=?, updated_at=? WHERE id=?", (name, now_iso(), mid))
        conn.commit()
        item = dict(row_of(conn, "kb_mounts", mid, "知识库挂载目录"))
        item["exists"] = os.path.isdir(os.path.expanduser(item["root_path"]))
        return {"item": item}
    finally:
        conn.close()


@api("DELETE", "/api/kb/mounts/<int:mid>")
def kb_mount_delete(req):
    mid = int(req.p("mid"))
    conn = get_db()
    try:
        row_of(conn, "kb_mounts", mid, "知识库挂载目录")
        text_index.clear()
        conn.execute("DELETE FROM kb_mounts WHERE id=?", (mid,))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


@api("GET", "/api/kb/fs/list")
def kb_fs_list(req):
    mid = optional_id(req.q("mount_id"), "知识库目录")
    if mid is None:
        raise ApiError(400, "缺少 mount_id")
    rel = req.q("rel")
    show_hidden = req.q("hidden") == "1"
    conn = get_db()
    try:
        mount, target_dir, norm_rel = _resolve_mount_path(conn, mid, rel)
    finally:
        conn.close()
    if not os.path.isdir(target_dir):
        raise ApiError(404, "目录不存在")
    dirs, files = [], []
    try:
        with os.scandir(target_dir) as it:
            for entry in it:
                name = entry.name
                if name == ".DS_Store" or (not show_hidden and name.startswith(".")):
                    continue
                try:
                    st = entry.stat(follow_symlinks=True)
                except OSError:
                    continue
                child_rel = f"{norm_rel}/{name}" if norm_rel else name
                mtime = datetime.fromtimestamp(st.st_mtime).isoformat(timespec="seconds")
                if entry.is_dir(follow_symlinks=True):
                    dirs.append({"name": name, "rel": child_rel, "mtime": mtime})
                elif entry.is_file(follow_symlinks=True):
                    ext = os.path.splitext(name)[1].lower()
                    files.append({
                        "name": name,
                        "rel": child_rel,
                        "ext": ext.lstrip(".").upper() or "FILE",
                        "size": st.st_size,
                        "mtime": mtime,
                        "is_text": ext in TEXT_EXTS or (ext == "" and st.st_size < 100_000),
                        "is_markdown": ext in (".md", ".markdown"),
                        "is_image": ext in IMAGE_EXTS,
                    })
    except PermissionError:
        raise ApiError(403, "没有权限读取该目录")
    dirs.sort(key=lambda x: x["name"].lower())
    files.sort(key=lambda x: x["name"].lower())
    parts = [p for p in norm_rel.split("/") if p]
    breadcrumbs = [{"name": mount["name"], "rel": ""}]
    acc = []
    for part in parts:
        acc.append(part)
        breadcrumbs.append({"name": part, "rel": "/".join(acc)})
    return {
        "mount": mount,
        "rel": norm_rel,
        "abs_path": target_dir,
        "breadcrumbs": breadcrumbs,
        "dirs": dirs,
        "files": files,
    }


@api("POST", "/api/kb/fs/mkdir")
def kb_fs_mkdir(req):
    mid = optional_id(req.body.get("mount_id"), "知识库目录")
    if mid is None:
        raise ApiError(400, "缺少 mount_id")
    rel = str(req.body.get("rel") or "")
    name = _safe_entry_name(req.body.get("name"), "文件夹名称")
    conn = get_db()
    try:
        mount, parent_dir, norm_rel = _resolve_mount_path(conn, mid, rel)
    finally:
        conn.close()
    if not os.path.isdir(parent_dir):
        raise ApiError(404, "上级目录不存在")
    new_dir = os.path.join(parent_dir, name)
    if os.path.exists(new_dir):
        raise ApiError(400, f"「{name}」已存在")
    try:
        os.mkdir(new_dir)
    except OSError as exc:
        raise ApiError(500, f"创建文件夹失败：{exc}")
    child_rel = f"{norm_rel}/{name}" if norm_rel else name
    return {"ok": True, "name": name, "rel": child_rel, "mount_id": mount["id"]}


@api("POST", "/api/kb/fs/create-file")
def kb_fs_create_file(req):
    mid = optional_id(req.body.get("mount_id"), "知识库目录")
    if mid is None:
        raise ApiError(400, "缺少 mount_id")
    rel = str(req.body.get("rel") or "")
    name = _safe_entry_name(req.body.get("name"), "文件名")
    if "." not in name:
        name += ".md"
    content = str(req.body.get("content") or f"# {os.path.splitext(name)[0]}\n\n")
    conn = get_db()
    try:
        mount, parent_dir, norm_rel = _resolve_mount_path(conn, mid, rel)
    finally:
        conn.close()
    if not os.path.isdir(parent_dir):
        raise ApiError(404, "目录不存在")
    new_file = os.path.join(parent_dir, name)
    if os.path.exists(new_file):
        raise ApiError(400, f"文件「{name}」已存在")
    try:
        with open(new_file, "w", encoding="utf-8") as fh:
            fh.write(content)
    except OSError as exc:
        raise ApiError(500, f"创建文件失败：{exc}")
    child_rel = f"{norm_rel}/{name}" if norm_rel else name
    return {"ok": True, "name": name, "rel": child_rel, "mount_id": mount["id"]}


_FILE_WRITE_LOCK = threading.Lock()


def _file_revision(st):
    return f"{st.st_ino}-{st.st_mtime_ns}-{st.st_size}"


@api("GET", "/api/kb/fs/read")
def kb_fs_read(req):
    mid = optional_id(req.q("mount_id"), "知识库目录")
    if mid is None:
        raise ApiError(400, "缺少 mount_id")
    rel = req.q("rel")
    conn = get_db()
    try:
        mount, target_file, norm_rel = _resolve_mount_path(conn, mid, rel)
    finally:
        conn.close()
    if not os.path.isfile(target_file):
        raise ApiError(404, "文件不存在")
    st = os.stat(target_file)
    name = os.path.basename(target_file)
    ext = os.path.splitext(name)[1].lower()
    mtime = datetime.fromtimestamp(st.st_mtime).isoformat(timespec="seconds")
    if ext in IMAGE_EXTS:
        if st.st_size > 4_000_000:
            return {"kind": "binary", "name": name, "rel": norm_rel, "abs_path": target_file, "size": st.st_size, "mtime": mtime, "ext": ext.lstrip(".").upper()}
        mime = mimetypes.guess_type(target_file)[0] or "image/png"
        with open(target_file, "rb") as fh:
            b64 = base64.b64encode(fh.read()).decode("ascii")
        return {"kind": "image", "name": name, "rel": norm_rel, "abs_path": target_file, "size": st.st_size, "mtime": mtime, "ext": ext.lstrip(".").upper(), "data_url": f"data:{mime};base64,{b64}"}
    if ext in TEXT_EXTS or (ext == "" and st.st_size < 100_000):
        if st.st_size > 1_000_000:
            raise ApiError(400, "文件超过 1MB，请使用本机应用程序打开")
        try:
            with open(target_file, "r", encoding="utf-8") as fh:
                st = os.fstat(fh.fileno())
                content = fh.read()
        except UnicodeDecodeError:
            return {"kind": "binary", "name": name, "rel": norm_rel, "abs_path": target_file, "size": st.st_size, "mtime": mtime, "ext": ext.lstrip(".").upper() or "FILE"}
        return {
            "revision": _file_revision(st),
            "kind": "markdown" if ext in (".md", ".markdown") else "text",
            "name": name,
            "rel": norm_rel,
            "abs_path": target_file,
            "size": st.st_size,
            "mtime": mtime,
            "ext": ext.lstrip(".").upper() or "TXT",
            "content": content,
        }
    return {"kind": "binary", "name": name, "rel": norm_rel, "abs_path": target_file, "size": st.st_size, "mtime": mtime, "ext": ext.lstrip(".").upper() or "FILE"}


@api("PUT", "/api/kb/fs/write")
def kb_fs_write(req):
    mid = optional_id(req.body.get("mount_id"), "知识库目录")
    if mid is None:
        raise ApiError(400, "缺少 mount_id")
    rel = str(req.body.get("rel") or "")
    content = str(req.body.get("content") or "")
    if len(content.encode("utf-8")) > 1_000_000:
        raise ApiError(400, "内容过大")
    conn = get_db()
    try:
        _, target_file, norm_rel = _resolve_mount_path(conn, mid, rel)
    finally:
        conn.close()
    if not os.path.isfile(target_file):
        raise ApiError(404, "文件不存在")
    revision = req.body.get("revision")
    try:
        with _FILE_WRITE_LOCK:
            fd, staging = tempfile.mkstemp(dir=os.path.dirname(target_file))
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as fh:
                    fh.write(content)
                    fh.flush()
                    os.fsync(fh.fileno())
                shutil.copymode(target_file, staging)
                if revision is not None and revision != _file_revision(os.stat(target_file)):
                    raise ApiError(409, "文件已在其他地方修改。请先复制当前草稿，再重新打开文件合并修改")
                os.replace(staging, target_file)
                st = os.stat(target_file)
            finally:
                if os.path.exists(staging):
                    os.unlink(staging)
    except OSError as exc:
        raise ApiError(500, f"写入文件失败：{exc}")
    return {"ok": True, "rel": norm_rel, "size": st.st_size, "revision": _file_revision(st),
            "mtime": datetime.fromtimestamp(st.st_mtime).isoformat(timespec="seconds")}


@api("POST", "/api/kb/fs/open")
def kb_fs_open(req):
    mid = optional_id(req.body.get("mount_id"), "知识库目录")
    if mid is None:
        raise ApiError(400, "缺少 mount_id")
    rel = str(req.body.get("rel") or "")
    reveal = bool(req.body.get("reveal"))
    conn = get_db()
    try:
        _, target_path, _ = _resolve_mount_path(conn, mid, rel)
    finally:
        conn.close()
    _open_native(target_path, reveal=reveal)
    return {"ok": True, "target": target_path, "reveal": reveal}


SKIP_SEARCH_DIRS = {
    ".git", ".hg", ".svn", "node_modules", ".venv", "venv", "__pycache__",
    "dist", "build", ".next", ".nuxt", ".cache", "target", ".Trash",
}


def search_local_kb(conn, query: str, mount_id: int | None = None, limit: int = 30, stats=None) -> list[dict]:
    q = (query or "").strip().lower()
    if not q:
        return []
    if mount_id is not None:
        rows = conn.execute("SELECT * FROM kb_mounts WHERE id=?", (mount_id,)).fetchall()
    else:
        rows = conn.execute("SELECT * FROM kb_mounts ORDER BY sort_order ASC, id ASC").fetchall()
    hits: list[dict] = []
    for row in rows:
        scanned_files = 0
        mount = dict(row)
        root_real = os.path.realpath(os.path.expanduser(mount["root_path"]))
        if not os.path.isdir(root_real):
            continue
        for dirpath, dirnames, filenames in os.walk(root_real):
            dirnames[:] = [d for d in dirnames if not d.startswith(".") and d not in SKIP_SEARCH_DIRS]
            rel_dir = os.path.relpath(dirpath, root_real).replace(os.sep, "/")
            if rel_dir == ".":
                rel_dir = ""
            if scanned_files > 2000:
                break
            for fname in filenames:
                if fname.startswith(".") or os.path.islink(os.path.join(dirpath, fname)):
                    continue
                scanned_files += 1
                if scanned_files > 2000:
                    if stats is not None:
                        stats["truncated"] = True
                    break
                full_path = os.path.join(dirpath, fname)
                rel_path = f"{rel_dir}/{fname}" if rel_dir else fname
                ext = os.path.splitext(fname)[1].lower()
                name_match = q in fname.lower()
                snippet = ""
                if not name_match and ext in TEXT_EXTS:
                    try:
                        text, lower = text_index.read(full_path)
                        idx = lower.find(q)
                        if idx != -1:
                            start = max(0, idx - 36)
                            end = min(len(text), idx + len(q) + 64)
                            snippet = text[start:end].replace("\n", " ").strip()
                    except OSError:
                        pass
                if name_match or snippet:
                    hits.append({
                        "mount_id": mount["id"],
                        "mount_name": mount["name"],
                        "name": fname,
                        "rel": rel_path,
                        "dir_rel": rel_dir,
                        "ext": ext.lstrip(".").upper() or "FILE",
                        "match_type": "filename" if name_match else "content",
                        "snippet": snippet,
                    })
                    if len(hits) >= limit:
                        return hits
    return hits


def collect_local_kb_context(conn, mount_id: int, rel: str = "", is_file: bool = False, max_chars: int = 14000) -> tuple[str, list[str]]:
    mount, target, norm_rel = _resolve_mount_path(conn, mount_id, rel)
    parts: list[str] = []
    used_files: list[str] = []
    total = 0

    def _add_file(path: str, label: str):
        nonlocal total
        if total >= max_chars:
            return
        ext = os.path.splitext(path)[1].lower()
        if ext not in TEXT_EXTS and ext != "":
            return
        try:
            if os.path.getsize(path) > 512_000:
                return
            with open(path, "r", encoding="utf-8", errors="ignore") as fh:
                content = fh.read().strip()
        except OSError:
            return
        if not content:
            return
        budget = max_chars - total
        chunk = content[:budget]
        parts.append(f"=== 文件：{label} ===\n{chunk}")
        used_files.append(label)
        total += len(chunk)

    if is_file and os.path.isfile(target):
        _add_file(target, norm_rel or os.path.basename(target))
    elif os.path.isdir(target):
        candidates = []
        for dirpath, dirnames, filenames in os.walk(target):
            dirnames[:] = [d for d in dirnames if not d.startswith(".") and d not in SKIP_SEARCH_DIRS]
            for fname in sorted(filenames):
                if fname.startswith("."):
                    continue
                ext = os.path.splitext(fname)[1].lower()
                if ext in TEXT_EXTS:
                    full_p = os.path.join(dirpath, fname)
                    rel_p = os.path.relpath(full_p, target).replace(os.sep, "/")
                    try:
                        mtime = os.path.getmtime(full_p)
                    except OSError:
                        mtime = 0
                    candidates.append((mtime, full_p, rel_p))
            if len(candidates) >= 60:
                break
        candidates.sort(key=lambda x: x[0], reverse=True)
        for _, full_p, rel_p in candidates[:12]:
            _add_file(full_p, rel_p)
            if total >= max_chars:
                break
    return "\n\n".join(parts), used_files


@api("GET", "/api/kb/fs/search")
def kb_fs_search(req):
    query = req.q("q").strip()
    mid = optional_id(req.q("mount_id"), "知识库目录") if req.q("mount_id") else None
    if not query:
        return {"items": []}
    conn = get_db()
    try:
        stats = {"truncated": False}
        limit = 6 if req.q("compact") == "1" else 40
        items = search_local_kb(conn, query, mount_id=mid, limit=limit, stats=stats)
        return {"items": items, **stats}
    finally:
        conn.close()


# ==================== Built-in SQLite Knowledge Base Folders & Articles ====================

def _require_folder(conn, folder_id):
    if folder_id is not None:
        row_of(conn, "kb_folders", folder_id, "知识库文件夹")


def _check_folder_cycle(conn, folder_id, new_parent_id):
    cursor = new_parent_id
    visited = {folder_id}
    while cursor is not None:
        if cursor in visited:
            raise ApiError(400, "不能将文件夹移动到自身或其子文件夹下")
        visited.add(cursor)
        row = conn.execute("SELECT parent_id FROM kb_folders WHERE id=?", (cursor,)).fetchone()
        cursor = row["parent_id"] if row else None


@api("GET", "/api/kb/folders")
def kb_folder_list(req):
    conn = get_db()
    try:
        rows = conn.execute(
            "SELECT f.*, (SELECT COUNT(*) FROM articles a WHERE a.folder_id = f.id) AS doc_count "
            "FROM kb_folders f ORDER BY f.sort_order ASC, f.name COLLATE NOCASE ASC, f.id ASC"
        ).fetchall()
        return {"items": [dict(row) for row in rows]}
    finally:
        conn.close()


@api("POST", "/api/kb/folders")
def kb_folder_create(req):
    conn = get_db()
    try:
        name = str(req.body.get("name", "") or "").strip()[:60]
        if not name:
            raise ApiError(400, "文件夹名称不能为空")
        parent_id = optional_id(req.body.get("parent_id"), "上级文件夹")
        _require_folder(conn, parent_id)
        max_order = conn.execute(
            "SELECT COALESCE(MAX(sort_order), -1) AS m FROM kb_folders WHERE parent_id IS ?",
            (parent_id,),
        ).fetchone()["m"]
        now = now_iso()
        cur = conn.execute(
            "INSERT INTO kb_folders (name, parent_id, sort_order, created_at, updated_at) VALUES (?,?,?,?,?)",
            (name, parent_id, max_order + 1, now, now),
        )
        conn.commit()
        item = dict(row_of(conn, "kb_folders", cur.lastrowid, "知识库文件夹"))
        item["doc_count"] = 0
        return {"item": item}
    finally:
        conn.close()


@api("PUT", "/api/kb/folders/<int:fid>")
def kb_folder_update(req):
    fid = int(req.p("fid"))
    conn = get_db()
    try:
        row = row_of(conn, "kb_folders", fid, "知识库文件夹")
        name = str(req.body.get("name", row["name"]) or "").strip()[:60]
        if not name:
            raise ApiError(400, "文件夹名称不能为空")
        parent_id = optional_id(req.body.get("parent_id", row["parent_id"]), "上级文件夹")
        _require_folder(conn, parent_id)
        _check_folder_cycle(conn, fid, parent_id)
        sort_order = int(req.body.get("sort_order", row["sort_order"]) or 0)
        conn.execute(
            "UPDATE kb_folders SET name=?, parent_id=?, sort_order=?, updated_at=? WHERE id=?",
            (name, parent_id, sort_order, now_iso(), fid),
        )
        conn.commit()
        item = dict(row_of(conn, "kb_folders", fid, "知识库文件夹"))
        item["doc_count"] = conn.execute(
            "SELECT COUNT(*) FROM articles WHERE folder_id=?", (fid,)
        ).fetchone()[0]
        return {"item": item}
    finally:
        conn.close()


@api("DELETE", "/api/kb/folders/<int:fid>")
def kb_folder_delete(req):
    fid = int(req.p("fid"))
    conn = get_db()
    try:
        row = row_of(conn, "kb_folders", fid, "知识库文件夹")
        parent_id = row["parent_id"]
        now = now_iso()
        conn.execute(
            "UPDATE kb_folders SET parent_id=?, updated_at=? WHERE parent_id=?",
            (parent_id, now, fid),
        )
        conn.execute(
            "UPDATE articles SET folder_id=? WHERE folder_id=?",
            (parent_id, fid),
        )
        conn.execute("DELETE FROM kb_folders WHERE id=?", (fid,))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


def _article_fields(conn, body, row=None):
    base = dict(row) if row else {
        "title": "", "content": "", "tags": "", "pinned": 0, "project_id": None, "folder_id": None,
    }
    title = str(body.get("title", base["title"]) or "").strip()[:120] or "未命名文档"
    content = str(body.get("content", base["content"]) or "")
    if len(content) > 200_000:
        raise ApiError(400, "文档内容过长")
    tags = normalize_tags(body.get("tags", base["tags"]))
    pinned = 1 if body.get("pinned", base["pinned"]) else 0
    project_id = optional_id(body.get("project_id", base["project_id"]), "项目")
    require_project(conn, project_id)
    folder_id = optional_id(body.get("folder_id", base.get("folder_id")), "知识库文件夹")
    _require_folder(conn, folder_id)
    return title, content, tags, pinned, project_id, folder_id


@api("GET", "/api/articles")
def article_list(req):
    clauses, params = [], []
    query = req.q("q").strip()
    if query:
        like = like_pattern(query)
        clauses.append("(title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\')")
        params.extend((like, like, like))
    if req.q("project_id"):
        project_id = optional_id(req.q("project_id"), "项目")
        clauses.append("project_id=?")
        params.append(project_id)
    folder_q = req.q("folder_id").strip()
    if folder_q:
        if folder_q == "unfiled":
            clauses.append("folder_id IS NULL")
        else:
            folder_id = optional_id(folder_q, "知识库文件夹")
            clauses.append("folder_id=?")
            params.append(folder_id)
    columns = "id,title,pinned,folder_id,updated_at" if req.q("summary") == "1" else "*"
    sql = f"SELECT {columns} FROM articles"
    if clauses:
        sql += " WHERE " + " AND ".join(clauses)
    sql += " ORDER BY pinned DESC,updated_at DESC,id DESC"
    conn = get_db()
    try:
        return {"items": [dict(row) for row in conn.execute(sql, params).fetchall()]}
    finally:
        conn.close()


def _article_detail(conn, aid, expected=None):
    item = dict(row_of(conn, "articles", aid, "笔记"))
    # Timestamps have second precision. Include fields changed by other writers
    # (e.g. removing a folder or project) even when updated_at is unchanged.
    encoded = json.dumps(item, sort_keys=True, ensure_ascii=False).encode("utf-8")
    item["revision"] = hashlib.sha256(encoded).hexdigest()
    if expected is not None and expected != item["revision"]:
        raise ApiError(409, "笔记已在其他位置修改，请另存副本或读取最新版本")
    return item


@api("GET", "/api/articles/<int:aid>")
def article_detail(req):
    conn = get_db()
    try:
        return {"item": _article_detail(conn, int(req.p("aid")))}
    finally:
        conn.close()


@api("POST", "/api/articles")
def article_create(req):
    conn = get_db()
    try:
        fields = _article_fields(conn, req.body)
        now = now_iso()
        cur = conn.execute(
            "INSERT INTO articles (title,content,tags,pinned,created_at,updated_at,project_id,folder_id) VALUES (?,?,?,?,?,?,?,?)",
            (*fields[:4], now, now, fields[4], fields[5]),
        )
        item = _article_detail(conn, cur.lastrowid)
        conn.commit()
        return {"item": item}
    finally:
        conn.close()


@api("PUT", "/api/articles/<int:aid>")
def article_update(req):
    aid = int(req.p("aid"))
    conn = get_db()
    try:
        conn.execute("BEGIN IMMEDIATE")
        row = _article_detail(conn, aid, req.body.get("revision"))
        fields = _article_fields(conn, req.body, row)
        conn.execute(
            "UPDATE articles SET title=?,content=?,tags=?,pinned=?,updated_at=?,project_id=?,folder_id=? WHERE id=?",
            (*fields[:4], now_iso(), fields[4], fields[5], aid),
        )
        item = _article_detail(conn, aid)
        conn.commit()
        return {"item": item}
    finally:
        conn.close()


def _link_fields(conn, body, row=None):
    base = dict(row) if row else {"name": "", "url": "", "description": "", "group_name": "常用", "project_id": None}
    name = str(body.get("name", base["name"]) or "").strip()
    url = str(body.get("url", base["url"]) or "").strip()
    if not name or not url:
        raise ApiError(400, "名称和地址不能为空")
    if len(name) > 60 or len(url) > 1000:
        raise ApiError(400, "名称或地址过长")
    description = str(body.get("description", base["description"]) or "").strip()[:200]
    group = str(body.get("group_name", base["group_name"]) or "").strip()[:30] or "常用"
    project_id = optional_id(body.get("project_id", base["project_id"]), "项目")
    require_project(conn, project_id)
    return name, url, description, group, project_id


@api("POST", "/api/links")
def link_create(req):
    conn = get_db()
    try:
        fields = _link_fields(conn, req.body)
        max_order = conn.execute("SELECT COALESCE(MAX(sort_order),-1) AS m FROM links").fetchone()["m"]
        cur = conn.execute(
            "INSERT INTO links (name,url,description,group_name,sort_order,created_at,project_id) VALUES (?,?,?,?,?,?,?)",
            (*fields[:4], max_order + 1, now_iso(), fields[4]),
        )
        conn.commit()
        return {"item": dict(row_of(conn, "links", cur.lastrowid, "链接"))}
    finally:
        conn.close()


@api("PUT", "/api/links/<int:lid>")
def link_update(req):
    lid = int(req.p("lid"))
    conn = get_db()
    try:
        row = row_of(conn, "links", lid, "链接")
        fields = _link_fields(conn, req.body, row)
        conn.execute(
            "UPDATE links SET name=?,url=?,description=?,group_name=?,project_id=? WHERE id=?",
            (*fields, lid),
        )
        conn.commit()
        return {"item": dict(row_of(conn, "links", lid, "链接"))}
    finally:
        conn.close()


@api("DELETE", "/api/articles/<int:aid>")
def article_delete(req):
    aid = int(req.p("aid"))
    conn = get_db()
    try:
        conn.execute("BEGIN IMMEDIATE")
        _article_detail(conn, aid, req.q("revision", None))
        conn.execute("DELETE FROM articles WHERE id=?", (aid,))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


@api("GET", "/api/links")
def link_list(req):
    conn = get_db()
    try:
        rows = conn.execute("SELECT * FROM links ORDER BY sort_order ASC,id ASC").fetchall()
        return {"items": [dict(row) for row in rows]}
    finally:
        conn.close()


@api("DELETE", "/api/links/<int:lid>")
def link_delete(req):
    lid = int(req.p("lid"))
    conn = get_db()
    try:
        row_of(conn, "links", lid, "链接")
        conn.execute("DELETE FROM links WHERE id=?", (lid,))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


@api("POST", "/api/links/<int:lid>/launch")
def link_launch(req):
    lid = int(req.p("lid"))
    conn = get_db()
    try:
        row = row_of(conn, "links", lid, "链接")
    finally:
        conn.close()
    url = row["url"]
    if re.match(r"^https?://", url, re.I):
        webbrowser.open(url)
        return {"opened": "browser", "target": url}
    path = os.path.expanduser(url)
    _open_native(path, reveal=False)
    return {"opened": "path", "target": path}
