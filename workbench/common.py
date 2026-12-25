from __future__ import annotations

import re
import sqlite3
from datetime import date, timedelta

from .api import ApiError
from .db import get_db, get_setting, now_iso, set_setting, week_key_for

PRIORITIES = ("high", "medium", "low")
TASK_STATUSES = ("todo", "doing", "done", "blocked")
PROJECT_STATUSES = ("active", "paused", "done", "archived")
GOAL_STATUSES = ("active", "paused", "done")
EVENT_CATEGORIES = ("work", "meeting", "personal", "study", "other")
TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")


def row_of(conn: sqlite3.Connection, table: str, rid: int, label: str) -> sqlite3.Row:
    row = conn.execute(f"SELECT * FROM {table} WHERE id=?", (rid,)).fetchone()
    if row is None:
        raise ApiError(404, f"{label}不存在")
    return row


def check_date(value) -> str:
    try:
        return date.fromisoformat(str(value)).isoformat()
    except (TypeError, ValueError):
        raise ApiError(400, "日期格式应为 YYYY-MM-DD")


def optional_date(value) -> str:
    text = str(value or "").strip()
    return check_date(text) if text else ""


def check_time(value, label: str) -> str:
    text = str(value or "").strip()
    if text and not TIME_RE.match(text):
        raise ApiError(400, f"{label}格式应为 HH:MM")
    return text


def like_pattern(query: str) -> str:
    query = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{query}%"


def normalize_tags(raw) -> str:
    parts = []
    for part in re.split(r"[,，]", str(raw or "")):
        part = part.strip()
        if part and part not in parts:
            parts.append(part)
    return ",".join(parts)


def optional_id(value, label="关联对象") -> int | None:
    if value in (None, "", 0, "0"):
        return None
    try:
        result = int(value)
    except (TypeError, ValueError):
        raise ApiError(400, f"{label}不合法")
    if result < 1:
        raise ApiError(400, f"{label}不合法")
    return result


def require_project(conn, project_id) -> None:
    if project_id is not None and not conn.execute(
        "SELECT 1 FROM projects WHERE id=?", (project_id,)
    ).fetchone():
        raise ApiError(400, "关联的项目不存在")


def week_info_from_key(key: str) -> dict:
    match = re.fullmatch(r"(\d{4})-W(\d{2})", key or "")
    if not match:
        raise ApiError(400, "周格式应为 YYYY-Www，例如 2026-W52")
    year, week = int(match.group(1)), int(match.group(2))
    try:
        start = date.fromisocalendar(year, week, 1)
    except ValueError:
        raise ApiError(400, "无效的周")
    end = start + timedelta(days=6)
    return {
        "week_key": week_key_for(start),
        "start": start.isoformat(),
        "end": end.isoformat(),
        "prev": week_key_for(start - timedelta(days=7)),
        "next": week_key_for(start + timedelta(days=7)),
        "week_no": start.isocalendar()[1],
        "year": start.isocalendar()[0],
    }
