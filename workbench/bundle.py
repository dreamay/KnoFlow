"""Portable, local-only archives. Restore into a fresh directory, never a running database."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import tempfile
from datetime import datetime
from zipfile import BadZipFile, ZipFile, ZIP_DEFLATED

from . import db
from .api import ApiError, api
from .backup import _BACKUP_LOCK

_FORMAT = "knoflow/1"
_NAME = re.compile(r"knoflow-[0-9]{8}-[0-9]{6}-[0-9]{6}\.zip")


def _digest(file):
    result = hashlib.sha256()
    with file.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            result.update(block)
    return result.hexdigest()


def _check_db(conn, restoring=False):
    versions = (9, db.SCHEMA_VERSION) if restoring else (db.SCHEMA_VERSION,)
    if conn.execute("PRAGMA user_version").fetchone()[0] not in versions:
        raise ApiError(400, "备份数据库版本不匹配")
    if conn.execute("PRAGMA integrity_check").fetchone()[0] != "ok" or conn.execute(
        "PRAGMA foreign_key_check"
    ).fetchone():
        raise ApiError(400, "备份数据库校验失败")


def _allowed(name):
    if "\\" in name or ":" in name or name.split("/")[-1] in (".", ".."):
        return False
    return (name in ("workbench.db", "claw/MEMORY.md", "claw/HEARTBEAT.md")
            or re.fullmatch(r"claw/skills/[^/]+\.md", name)
            or re.fullmatch(r"file_versions/project_[0-9]+/(archives/)?[^/]+", name))


def _pack(root, temp, archive):
    snapshot = temp / "workbench.db"
    source = db.get_db()
    conn = sqlite3.connect(snapshot)
    try:
        source.backup(conn)
        _check_db(conn)
        files = {"workbench.db": snapshot}
        versions = {}
        for rowid, pid, raw, digest in conn.execute(
            "SELECT id,project_id,stored_path,sha256 FROM file_versions"
        ).fetchall():
            path = Path(raw)
            folder = root / "file_versions" / f"project_{pid}"
            if not path.is_file() or folder not in path.resolve().parents or path.is_symlink():
                raise ApiError(409, f"文档快照 #{rowid} 缺失或位置异常，请先检查版本记录")
            name = path.resolve().relative_to(root).as_posix()
            if not _allowed(name) or versions.get(name, digest) != digest:
                raise ApiError(409, f"文档快照 #{rowid} 校验失败")
            versions[name] = digest
            files[name] = path
            conn.execute("UPDATE file_versions SET stored_path=? WHERE id=?", (name, rowid))
        conn.commit()
        conn.execute("PRAGMA journal_mode=DELETE")
    finally:
        conn.close()
        source.close()

    claw = root / "claw"
    for file in [claw / "MEMORY.md", claw / "HEARTBEAT.md", *(claw / "skills").glob("*.md")]:
        if file.is_symlink() or file.resolve() != file:
            raise ApiError(409, "Claw 备份目录中存在符号链接")
        if file.is_file():
            files[file.relative_to(root).as_posix()] = file
    manifest = {}
    with ZipFile(archive, "x", ZIP_DEFLATED, compresslevel=3) as out:
        for name, file in files.items():
            before = file.stat()
            # Hash the bytes actually written to the archive in the same pass.
            digest = hashlib.sha256()
            with file.open("rb") as source, out.open(name, "w", force_zip64=True) as target:
                for block in iter(lambda: source.read(1024 * 1024), b""):
                    target.write(block)
                    digest.update(block)
            manifest[name] = digest.hexdigest()
            if name in versions and versions[name] != manifest[name]:
                raise ApiError(409, "文档快照校验失败，请检查版本记录")
            after = file.stat()
            if (before.st_ino, before.st_mtime_ns, before.st_size) != (
                after.st_ino, after.st_mtime_ns, after.st_size
            ):
                raise ApiError(409, "备份期间文件发生变更，请稍后重试")
        out.writestr("manifest.json", json.dumps({"format": _FORMAT, "files": manifest}))


def create_bundle():
    root = Path(db.DATA_DIR).resolve()
    folder = root / "backups"
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    with _BACKUP_LOCK, tempfile.TemporaryDirectory(dir=folder) as tmp:
        name = datetime.now().strftime("knoflow-%Y%m%d-%H%M%S-%f.zip")
        archive = Path(tmp) / name
        _pack(root, Path(tmp), archive)
        archive.chmod(0o600)
        archive.rename(folder / name)
        return folder / name


def _unpack(archive, temp):
    with ZipFile(archive) as src:
        entries = src.namelist()
        if (len(entries) != len(set(entries)) or "manifest.json" not in entries
                or src.getinfo("manifest.json").file_size > 16 * 1024 * 1024):
            raise ApiError(400, "备份清单无效")
        metadata = json.loads(src.read("manifest.json"))
        if not isinstance(metadata, dict) or metadata.get("format") != _FORMAT:
            raise ApiError(400, "无法识别备份格式")
        files = metadata.get("files")
        if (not isinstance(files, dict) or "workbench.db" not in files
                or set(entries) != set(files) | {"manifest.json"}):
            raise ApiError(400, "备份文件不完整")
        if sum(entry.file_size for entry in src.infolist()) > shutil.disk_usage(temp).free:
            raise ApiError(400, "剩余磁盘空间不足")
        for name, digest in files.items():
            dest = temp / name
            if not _allowed(name) or dest.resolve() != dest or temp not in dest.parents:
                raise ApiError(400, "备份中存在不支持的文件")
            dest.parent.mkdir(parents=True, exist_ok=True)
            with src.open(name) as source, dest.open("xb") as out:
                shutil.copyfileobj(source, out)
            if _digest(dest) != digest:
                raise ApiError(400, "文件校验失败，已取消恢复")
    return files


def restore_bundle(archive, destination):
    dest = Path(destination).absolute()
    if dest.exists() or dest.is_symlink():
        raise ApiError(409, "恢复目录已存在，请选择新目录")
    dest = dest.resolve()
    try:
        with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
            temp = Path(tmp) / "staged"
            temp.mkdir(mode=0o700)
            files = _unpack(archive, temp)
            conn = sqlite3.connect(temp / "workbench.db")
            try:
                _check_db(conn, restoring=True)
                if conn.execute("PRAGMA user_version").fetchone()[0] >= 10:
                    conn.execute("UPDATE research_jobs SET status='paused',token='',next_run='',detail='恢复后已暂停'")
                for rowid, pid, name, digest in conn.execute(
                    "SELECT id,project_id,stored_path,sha256 FROM file_versions"
                ).fetchall():
                    if not name.startswith(f"file_versions/project_{pid}/") or files.get(name) != digest:
                        raise ApiError(400, "版本快照与数据库不匹配")
                    conn.execute("UPDATE file_versions SET stored_path=? WHERE id=?", (str(dest/name), rowid))
                conn.execute("DELETE FROM claw_approvals")
                conn.execute("DELETE FROM meta WHERE key IN ('auto_backup_dir','auto_backup_last_at','auto_backup_last_file')")
                db.set_setting(conn, "claw_heartbeat_enabled", "0")
                conn.commit()
            finally:
                conn.close()
            if dest.exists():
                raise ApiError(409, "恢复目录已存在")
            temp.rename(dest)
    except (BadZipFile, ValueError, sqlite3.Error, OSError, RuntimeError, NotImplementedError) as error:
        raise ApiError(400, "恢复失败，请检查备份文件和目录权限") from error
    return dest


@api("POST", "/api/backup/bundle")
def bundle_create(req):
    try:
        archive = create_bundle()
    except (sqlite3.Error, OSError) as error:
        raise ApiError(500, "备份失败，请检查文件权限与剩余空间") from error
    return {"name": archive.name, "size": archive.stat().st_size}


@api("GET", "/api/backup/bundles")
def bundles(req):
    folder = Path(db.DATA_DIR).resolve() / "backups"
    files = sorted((f for f in folder.glob("knoflow-*.zip") if _NAME.fullmatch(f.name)
                    and f.is_file() and not f.is_symlink()), reverse=True)
    return {"dir": str(folder), "items": [{"name": f.name, "size": f.stat().st_size} for f in files]}


@api("POST", "/api/backup/restore-copy")
def restore_copy(req):
    name = str(req.body.get("name", ""))
    if not _NAME.fullmatch(name) or req.body.get("confirm") is not True:
        raise ApiError(400, "请先确认备份名称")
    root = Path(db.DATA_DIR).resolve()
    file = root / "backups" / name
    if file.is_symlink() or not file.is_file():
        raise ApiError(404, "备份文件不存在")
    folder = root / "restored"
    folder.mkdir(mode=0o700, exist_ok=True)
    dest = restore_bundle(file, folder / datetime.now().strftime("%Y%m%d-%H%M%S-%f"))
    return {"dir": str(dest)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="将可信的知行台备份恢复到新目录")
    parser.add_argument("archive")
    parser.add_argument("destination")
    args = parser.parse_args()
    try:
        restore_bundle(args.archive, args.destination)
    except ApiError as error:
        parser.error(error.message)
    print("校验通过，已恢复到指定目录。")
