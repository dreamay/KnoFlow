
from __future__ import annotations
from datetime import datetime, timedelta
from .api import api
from .common import ApiError, get_db, now_iso, optional_id, require_project, row_of

@api("POST", "/api/focus")
def focus_create(req):
    body = req.body
    conn = get_db()
    try:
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
        end_dt = datetime.now().replace(microsecond=0)
        if body.get("ended_at"):
            try:
                end_dt = datetime.fromisoformat(str(body["ended_at"])).replace(microsecond=0)
            except ValueError:
                raise ApiError(400, "结束时间不合法")
        raw_minutes = body.get("minutes")
        if raw_minutes in (None, "") and body.get("started_at"):
            try:
                start_dt = datetime.fromisoformat(str(body["started_at"])).replace(microsecond=0)
            except ValueError:
                raise ApiError(400, "开始时间不合法")
            raw_minutes = max(1, round((end_dt - start_dt).total_seconds() / 60))
        try:
            minutes = int(raw_minutes or 0)
        except (TypeError, ValueError):
            raise ApiError(400, "专注时长不合法")
        if minutes < 1 or minutes > 240:
            raise ApiError(400, "专注时长需在 1–240 分钟之间")
        if body.get("started_at"):
            try:
                start_dt = datetime.fromisoformat(str(body["started_at"])).replace(microsecond=0)
            except ValueError:
                raise ApiError(400, "开始时间不合法")
        else:
            start_dt = end_dt - timedelta(minutes=minutes)
        if end_dt <= start_dt:
            raise ApiError(400, "结束时间需晚于开始时间")
        label = str(body.get("label") or (task["content"] if task else "")).strip()[:60]
        now = now_iso()
        cur = conn.execute(
            "INSERT INTO focus_sessions (started_at,ended_at,minutes,label,created_at,task_id,project_id) VALUES (?,?,?,?,?,?,?)",
            (start_dt.isoformat(), end_dt.isoformat(), minutes, label, now, task_id, project_id),
        )
        conn.commit()
        return {"item": dict(row_of(conn, "focus_sessions", cur.lastrowid, "专注记录"))}
    finally:
        conn.close()

