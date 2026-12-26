from __future__ import annotations

from datetime import datetime, timedelta

from .api import api
from .common import ApiError, get_db, now_iso, optional_id, require_project, row_of


def _local_time(raw, label):
    try:
        # Python 3.9 does not parse the Z suffix emitted by Date.toISOString().
        stamp = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
        return stamp.astimezone().replace(microsecond=0)
    except (ValueError, OverflowError):
        raise ApiError(400, f"{label}时间不合法")


@api("POST", "/api/focus")
def focus_create(req):
    body = req.body
    key = str(body.get("session_key") or "").strip() or None
    if key and len(key) > 100:
        raise ApiError(400, "专注记录标识过长")
    conn = get_db()
    try:
        conn.execute("BEGIN IMMEDIATE")
        if key:
            existing = conn.execute("SELECT * FROM focus_sessions WHERE session_key=?", (key,)).fetchone()
            if existing:
                return {"item": dict(existing)}
        task_id = optional_id(body.get("task_id"), "任务")
        project_id = optional_id(body.get("project_id"), "项目")
        task = None
        if task_id is not None:
            task = conn.execute("SELECT * FROM todos WHERE id=?", (task_id,)).fetchone()
            if not task:
                raise ApiError(400, "关联的任务不存在")
            if project_id is None:
                project_id = task["project_id"]
        require_project(conn, project_id)
        end_dt = (_local_time(body["ended_at"], "结束") if body.get("ended_at")
                  else datetime.now().astimezone().replace(microsecond=0))
        start_dt = _local_time(body["started_at"], "开始") if body.get("started_at") else None
        raw_minutes = body.get("minutes")
        if raw_minutes in (None, "") and start_dt:
            raw_minutes = max(1, round((end_dt - start_dt).total_seconds() / 60))
        try:
            minutes = int(raw_minutes or 0)
        except (TypeError, ValueError):
            raise ApiError(400, "专注时长不合法")
        if minutes < 1 or minutes > 240:
            raise ApiError(400, "专注时长需在 1–240 分钟之间")
        if not start_dt:
            start_dt = end_dt - timedelta(minutes=minutes)
        if end_dt <= start_dt:
            raise ApiError(400, "结束时间需晚于开始时间")
        label = str(body.get("label") or (task["content"] if task else "")).strip()[:60]
        cur = conn.execute(
            "INSERT INTO focus_sessions (started_at,ended_at,minutes,label,created_at,task_id,project_id,session_key)"
            " VALUES (?,?,?,?,?,?,?,?)",
            (start_dt.isoformat(), end_dt.isoformat(), minutes, label, now_iso(), task_id, project_id, key),
        )
        item = dict(row_of(conn, "focus_sessions", cur.lastrowid, "专注记录"))
        conn.commit()
        return {"item": item}
    finally:
        conn.close()
