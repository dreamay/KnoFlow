from __future__ import annotations
from datetime import date, datetime
import os
import re
import sqlite3
import subprocess
import sys
import threading
import time
from .api import api
from .common import ApiError, get_db, get_setting, now_iso, set_setting

from .db import DATA_DIR, snapshot_database

DEFAULT_BACKUP_DIR = os.path.join(DATA_DIR, "backups")
_BACKUP_THREAD_STARTED = False
_BACKUP_LOCK = threading.Lock()
EXPORT_VERSION = 7

EXPORT_TABLES = {
    "projects": ["id", "name", "description", "category", "color", "status", "target_date", "progress", "next_action", "local_path", "preferred_app", "created_at", "updated_at"],
    "milestones": ["id", "project_id", "title", "due_date", "done", "note", "created_at", "updated_at", "completed_at"],
    "project_files": ["id", "project_id", "rel_path", "label", "pinned", "sort_order", "created_at"],
    "file_versions": ["id", "project_id", "rel_path", "version_tag", "note", "file_size", "sha256", "stored_path", "created_at"],
    "kb_folders": ["id", "name", "parent_id", "sort_order", "created_at", "updated_at"],
    "kb_mounts": ["id", "name", "root_path", "sort_order", "created_at", "updated_at"],
    "todos": ["id", "content", "priority", "due_date", "done", "created_at", "completed_at", "project_id", "status", "note", "estimate_minutes", "focus_date", "sort_order", "updated_at"],
    "quick_notes": ["id", "content", "created_at", "processed_at", "converted_type", "converted_id"],
    "links": ["id", "name", "url", "description", "group_name", "sort_order", "created_at", "project_id"],
    "articles": ["id", "title", "content", "tags", "pinned", "created_at", "updated_at", "project_id", "folder_id"],
    "habits": ["id", "name", "emoji", "weekly_target", "created_at"],
    "habit_checks": ["habit_id", "day"],
    "week_items": ["id", "week_key", "title", "status", "progress", "note", "created_at", "updated_at"],
    "events": ["id", "title", "date", "start_time", "end_time", "category", "location", "note", "created_at", "updated_at", "project_id", "external_uid", "external_calendar"],
    "goals": ["id", "title", "description", "category", "target_date", "progress", "status", "created_at", "updated_at"],
    "focus_sessions": ["id", "session_key", "started_at", "ended_at", "minutes", "label", "created_at", "task_id", "project_id"],
    "week_reviews": ["week_key", "wins", "improvements", "next_focus", "updated_at"],
    "claw_sessions": ["id", "title", "kind", "created_at", "updated_at"],
    "claw_messages": ["id", "session_id", "role", "content", "steps_json", "created_at"],
}

TABLE_CLEAR_ORDER = [
    "research_jobs", "claw_approvals", "claw_messages", "claw_sessions", "habit_checks", "focus_sessions", "milestones", "project_files", "file_versions", "todos", "quick_notes", "links", "articles",
    "kb_folders", "kb_mounts", "events", "projects", "habits", "week_items", "goals", "week_reviews",
]

TABLE_INSERT_ORDER = [
    "projects", "milestones", "project_files", "file_versions", "kb_folders", "kb_mounts", "links", "articles", "todos", "quick_notes", "habits", "habit_checks",
    "week_items", "events", "goals", "focus_sessions", "week_reviews", "claw_sessions", "claw_messages",
]


def _backup_config(conn) -> dict:
    enabled = get_setting(conn, "auto_backup_enabled", "1") == "1"
    backup_dir = get_setting(conn, "auto_backup_dir", DEFAULT_BACKUP_DIR) or DEFAULT_BACKUP_DIR
    keep_days = 14
    try:
        keep_days = max(3, min(90, int(get_setting(conn, "auto_backup_keep", "14"))))
    except ValueError:
        keep_days = 14
    last_at = get_setting(conn, "auto_backup_last_at", "")
    last_file = get_setting(conn, "auto_backup_last_file", "")
    return {
        "enabled": enabled,
        "dir": backup_dir,
        "keep_days": keep_days,
        "last_at": last_at,
        "last_file": last_file,
    }


def _daily_files(directory):
    return sorted(
        (name for name in os.listdir(directory)
         if re.fullmatch(r"workbench-\d{4}-\d{2}-\d{2}\.db", name)
         and os.path.isfile(os.path.join(directory, name))),
        reverse=True,
    )


def perform_sqlite_backup(force: bool = False) -> dict:
    with _BACKUP_LOCK:
        return _perform_sqlite_backup(force)


def _perform_sqlite_backup(force: bool) -> dict:
    conn = get_db()
    try:
        cfg = _backup_config(conn)
        if not force and not cfg["enabled"]:
            return {"skipped": True, "reason": "disabled"}
        target_dir = os.path.realpath(os.path.expanduser(cfg["dir"]))
        os.makedirs(target_dir, exist_ok=True)
        today_str = date.today().isoformat()
        dest_name = f"workbench-{today_str}.db"
        dest_path = os.path.join(target_dir, dest_name)
        if not force and os.path.isfile(dest_path):
            return {"skipped": True, "file": dest_path}
        tmp_path = dest_path + ".tmp"
        dst = sqlite3.connect(tmp_path)
        try:
            conn.backup(dst)
        finally:
            dst.close()
        os.replace(tmp_path, dest_path)

        previous = [name for name in _daily_files(target_dir) if name != dest_name]
        for old in previous[cfg["keep_days"] - 1:]:
            try:
                os.remove(os.path.join(target_dir, old))
            except OSError:
                pass
        snaps = _daily_files(target_dir)
        if dest_name not in snaps:
            raise ApiError(500, "未找到刚写入的备份，请检查备份目录")

        ts = datetime.now().isoformat(timespec="seconds")
        set_setting(conn, "auto_backup_last_at", ts)
        set_setting(conn, "auto_backup_last_file", dest_path)
        conn.commit()
        return {"ok": True, "file": dest_path, "time": ts, "count": len(snaps)}
    finally:
        conn.close()


def start_auto_backup_loop() -> None:
    global _BACKUP_THREAD_STARTED
    if _BACKUP_THREAD_STARTED:
        return
    _BACKUP_THREAD_STARTED = True

    def _worker():
        time.sleep(8)
        while True:
            try:
                perform_sqlite_backup(force=False)
            except Exception:
                pass
            time.sleep(3600)

    t = threading.Thread(target=_worker, name="AutoBackup", daemon=True)
    t.start()


@api("GET", "/api/backup/auto")
def api_backup_auto_get(req):
    conn = get_db()
    try:
        cfg = _backup_config(conn)
        target_dir = os.path.expanduser(cfg["dir"])
        files = []
        if os.path.isdir(target_dir):
            files = _daily_files(target_dir)
        cfg["files"] = files
        return cfg
    finally:
        conn.close()


@api("PUT", "/api/backup/auto")
def api_backup_auto_put(req):
    conn = get_db()
    try:
        body = req.body or {}
        if "enabled" in body:
            set_setting(conn, "auto_backup_enabled", "1" if body["enabled"] else "0")
        if "dir" in body:
            raw_dir = str(body.get("dir") or "").strip() or DEFAULT_BACKUP_DIR
            expanded = os.path.realpath(os.path.expanduser(raw_dir))
            try:
                os.makedirs(expanded, exist_ok=True)
            except OSError as exc:
                raise ApiError(400, f"无法使用该备份目录：{exc}")
            set_setting(conn, "auto_backup_dir", expanded)
        if "keep_days" in body:
            try:
                kd = max(3, min(90, int(body["keep_days"])))
            except (TypeError, ValueError):
                raise ApiError(400, "保留天数需为整数")
            set_setting(conn, "auto_backup_keep", str(kd))
        conn.commit()
        return _backup_config(conn)
    finally:
        conn.close()


@api("POST", "/api/backup/pick-dir")
def api_backup_pick_dir(req):
    if sys.platform != "darwin":
        raise ApiError(400, "当前系统不支持访达选目录，请直接输入备份路径")
    try:
        proc = subprocess.run(
            ["osascript", "-e", 'POSIX path of (choose folder with prompt "选择自动备份存放目录（例如 iCloud 云盘中的文件夹）")'],
            capture_output=True,
            text=True,
            timeout=120,
        )
    except Exception as exc:
        raise ApiError(500, f"打开目录选择器失败：{exc}")
    if proc.returncode != 0 or not proc.stdout.strip():
        return {"cancelled": True}
    return {"cancelled": False, "path": proc.stdout.strip().rstrip("/")}


@api("POST", "/api/backup/run-now")
def api_backup_run_now(req):
    return perform_sqlite_backup(force=True)


@api("GET", "/api/export")
def api_export(req):
    conn = get_db()
    try:
        conn.execute("BEGIN")
        data = {}
        for table in TABLE_INSERT_ORDER:
            rows = conn.execute(f"SELECT * FROM {table}").fetchall()
            data[table] = [dict(r) for r in rows]
        return {
            "app": "personal-workbench",
            "version": EXPORT_VERSION,
            "exported_at": now_iso(),
            "data": data,
            "settings": {
                "user_name": get_setting(conn, "user_name", "Dreamsong"),
                "theme": get_setting(conn, "theme", "light"),
            },
        }
    finally:
        conn.close()


def _validated_backup(body):
    version = body.get("version")
    if body.get("app") != "personal-workbench" or version not in (6, EXPORT_VERSION):
        raise ApiError(400, "无法识别工作台备份或备份版本不受支持")
    data = body.get("data")
    settings = body.get("settings")
    if not isinstance(data, dict) or not isinstance(settings, dict):
        raise ApiError(400, "备份缺少数据或设置")
    required = set(EXPORT_TABLES)
    # The original v6 export predates Claw. Its two tables must be absent together.
    if version == 6 and not {"claw_sessions", "claw_messages"}.intersection(data):
        required -= {"claw_sessions", "claw_messages"}
    if set(data) != required:
        raise ApiError(400, "备份表不完整或包含未知数据，已取消恢复")
    for table, rows in data.items():
        if not isinstance(rows, list):
            raise ApiError(400, f"备份中 {table} 格式不正确")
        columns = set(EXPORT_TABLES[table])
        if version == 6 and table == "focus_sessions":
            columns.remove("session_key")
        for row in rows:
            if not isinstance(row, dict) or set(row) != columns:
                raise ApiError(400, f"备份中 {table} 字段不完整或不受支持")
    return data, settings


@api("POST", "/api/import")
def api_import(req):
    data, settings = _validated_backup(req.body)
    conn = get_db()
    try:
        conn.execute("BEGIN IMMEDIATE")
        snapshot_database("import")
        conn.execute("PRAGMA defer_foreign_keys = ON")
        for table in TABLE_CLEAR_ORDER:
            conn.execute(f"DELETE FROM {table}")
        conn.execute(
            "DELETE FROM sqlite_sequence WHERE name IN (%s)" % ",".join("?" * len(TABLE_INSERT_ORDER)),
            TABLE_INSERT_ORDER,
        )
        imported = {}
        for table in TABLE_INSERT_ORDER:
            rows = data.get(table, [])
            cols = EXPORT_TABLES[table]
            sql = f"INSERT INTO {table} ({','.join(cols)}) VALUES ({','.join('?' * len(cols))})"
            conn.executemany(sql, ([row.get(c) for c in cols] for row in rows))
            imported[table] = len(rows)
        fk_errors = conn.execute("PRAGMA foreign_key_check").fetchall()
        if fk_errors:
            raise ApiError(400, "导入失败：备份中存在无效的关联引用")
        name = str(settings.get("user_name") or "").strip()[:20]
        if name:
            set_setting(conn, "user_name", name)
        theme = str(settings.get("theme") or "").strip()
        if theme in ("light", "dark"):
            set_setting(conn, "theme", theme)
        conn.commit()
        return {"ok": True, "imported": imported}
    except ApiError:
        conn.rollback()
        raise
    except (sqlite3.Error, OverflowError) as exc:
        conn.rollback()
        raise ApiError(400, f"导入失败：数据与表结构不匹配（{exc}）")
    finally:
        conn.close()
