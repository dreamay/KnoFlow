from __future__ import annotations

from datetime import datetime
import os

from .api import api
from .common import ApiError, COLOR_RE, PROJECT_STATUSES, get_db, like_pattern, now_iso, optional_date, require_project, row_of

PREFERRED_APPS = {"finder", "terminal", "vscode", "cursor", "xcode"}


def _project_fields(body: dict, row=None):
    base = dict(row) if row else {
        "name": "", "description": "", "category": "工作", "color": "#2d725f",
        "status": "active", "target_date": "", "progress": 0, "next_action": "",
        "local_path": "", "preferred_app": "finder",
    }
    name = str(body.get("name", base["name"]) or "").strip()
    if not name:
        raise ApiError(400, "项目名称不能为空")
    if len(name) > 120:
        raise ApiError(400, "项目名称最多 120 字")
    description = str(body.get("description", base["description"]) or "").strip()[:4000]
    category = str(body.get("category", base["category"]) or "").strip()[:30] or "工作"
    color = str(body.get("color", base["color"]) or "#2d725f")
    if not COLOR_RE.match(color):
        raise ApiError(400, "项目颜色格式应为 #RRGGBB")
    status = str(body.get("status", base["status"]) or "active")
    if status not in PROJECT_STATUSES:
        raise ApiError(400, "项目状态不合法")
    target_date = optional_date(body.get("target_date", base["target_date"]))
    next_action = str(body.get("next_action", base["next_action"]) or "").strip()[:500]
    local_path = str(body.get("local_path", base.get("local_path", "")) or "").strip()[:1000]
    if local_path:
        local_path = os.path.expanduser(local_path).rstrip("/") or "/"
    preferred_app = str(body.get("preferred_app", base.get("preferred_app", "finder")) or "finder").strip().lower()
    if preferred_app not in PREFERRED_APPS:
        preferred_app = "finder"
    try:
        progress = int(body.get("progress", base["progress"]) or 0)
    except (TypeError, ValueError):
        raise ApiError(400, "项目进度不合法")
    progress = max(0, min(progress, 100))
    if status == "done":
        progress = 100
    return name, description, category, color, status, target_date, progress, next_action, local_path, preferred_app


def _project_summaries(conn, rows):
    projects = {row["id"]: dict(row) for row in rows}
    if not projects:
        return []
    for table, metric in (("todos", "task_total"), ("articles", "note_count"),
                          ("milestones", "milestone_total"), ("project_files", "pinned_file_count"),
                          ("file_versions", "version_count")):
        extra = ", SUM(status!='done') AS task_open" if table == "todos" else ""
        for item in projects.values():
            item[metric] = 0
        where = " WHERE project_id=?" if len(projects) == 1 else ""
        params = tuple(projects) if where else ()
        for row in conn.execute(f"SELECT project_id, COUNT(*) AS n{extra} FROM {table}{where} GROUP BY project_id", params):
            item = projects.get(row["project_id"])
            if item is not None:
                item[metric] = row["n"]
                if table == "todos":
                    item["task_open"] = row["task_open"]
    return [_workspace_info(item) for item in projects.values()]


def _project_summary(conn, row):
    return _project_summaries(conn, [row])[0]


def _workspace_info(item):
    item.setdefault("task_open", 0)
    lp = (item.get("local_path") or "").strip()
    item["local_exists"] = bool(lp and os.path.isdir(os.path.expanduser(lp)))
    item["is_git"] = bool(item["local_exists"] and os.path.exists(os.path.join(os.path.expanduser(lp), ".git")))
    return item


@api("GET", "/api/projects")
def project_list(req):
    conn = get_db()
    try:
        clauses, params = [], []
        status = req.q("status")
        query = req.q("q").strip()
        if status:
            if status not in PROJECT_STATUSES:
                raise ApiError(400, "项目状态不合法")
            clauses.append("status=?")
            params.append(status)
        if query:
            like = like_pattern(query)
            clauses.append("(name LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR category LIKE ? ESCAPE '\\')")
            params.extend((like, like, like))
        sql = "SELECT * FROM projects"
        if clauses:
            sql += " WHERE " + " AND ".join(clauses)
        sql += " ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 WHEN 'done' THEN 2 ELSE 3 END, updated_at DESC, id DESC"
        return {"items": _project_summaries(conn, conn.execute(sql, params))}
    finally:
        conn.close()


@api("POST", "/api/projects")
def project_create(req):
    fields = _project_fields(req.body)
    now = now_iso()
    conn = get_db()
    try:
        cur = conn.execute(
            "INSERT INTO projects (name,description,category,color,status,target_date,progress,next_action,local_path,preferred_app,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            (*fields, now, now),
        )
        conn.commit()
        return {"item": _project_summary(conn, row_of(conn, "projects", cur.lastrowid, "项目"))}
    finally:
        conn.close()


@api("GET", "/api/projects/<int:pid>")
def project_detail(req):
    pid = int(req.p("pid"))
    conn = get_db()
    try:
        project = _project_summary(conn, row_of(conn, "projects", pid, "项目"))

        def rows(sql):
            return [dict(row) for row in conn.execute(sql, (pid,)).fetchall()]

        focus = conn.execute(
            "SELECT COUNT(*) AS sessions, COALESCE(SUM(minutes),0) AS minutes FROM focus_sessions WHERE project_id=?",
            (pid,),
        ).fetchone()
        activities = rows("""
            SELECT 'task' AS kind, content AS title, COALESCE(completed_at,updated_at,created_at) AS happened_at
            FROM todos WHERE project_id=? AND status='done'
            ORDER BY happened_at DESC LIMIT 8
        """)
        ver_map = {
            r["rel_path"]: r["cnt"]
            for r in conn.execute("SELECT rel_path, COUNT(*) AS cnt FROM file_versions WHERE project_id=? GROUP BY rel_path", (pid,)).fetchall()
        }
        root = os.path.realpath(os.path.expanduser(project["local_path"])) if project.get("local_exists") else ""
        pinned_files = []
        for pf in rows("SELECT * FROM project_files WHERE project_id=? ORDER BY pinned DESC, sort_order ASC, id DESC"):
            full = os.path.join(root, pf["rel_path"]) if root else ""
            exists = bool(full and os.path.exists(full))
            size, mtime = 0, ""
            if exists:
                try:
                    st = os.stat(full)
                    size = st.st_size
                    mtime = datetime.fromtimestamp(st.st_mtime).isoformat(timespec="seconds")
                except OSError:
                    pass
            pf["name"] = os.path.basename(pf["rel_path"])
            pf["ext"] = os.path.splitext(pf["name"])[1].lstrip(".").upper() or "FILE"
            pf["exists"] = exists
            pf["size"] = size
            pf["mtime"] = mtime
            pf["version_count"] = ver_map.get(pf["rel_path"], 0)
            pinned_files.append(pf)

        return {
            "item": project,
            "pinned_files": pinned_files,
            "milestones": rows("SELECT * FROM milestones WHERE project_id=? ORDER BY done ASC, due_date ASC, id ASC"),
            "todos": rows("SELECT * FROM todos WHERE project_id=? ORDER BY done ASC, due_date ASC, id DESC"),
            "articles": rows("SELECT * FROM articles WHERE project_id=? ORDER BY pinned DESC, updated_at DESC"),
            "links": rows("SELECT * FROM links WHERE project_id=? ORDER BY sort_order ASC, id ASC"),
            "events": rows("SELECT * FROM events WHERE project_id=? ORDER BY date DESC, start_time ASC LIMIT 20"),
            "focus": {"sessions": focus["sessions"], "minutes": focus["minutes"]},
            "activities": activities,
        }
    finally:
        conn.close()


@api("PUT", "/api/projects/<int:pid>")
def project_update(req):
    pid = int(req.p("pid"))
    conn = get_db()
    try:
        row = row_of(conn, "projects", pid, "项目")
        fields = _project_fields(req.body, row)
        conn.execute(
            "UPDATE projects SET name=?,description=?,category=?,color=?,status=?,target_date=?,progress=?,next_action=?,local_path=?,preferred_app=?,updated_at=? WHERE id=?",
            (*fields, now_iso(), pid),
        )
        conn.commit()
        return {"item": _project_summary(conn, row_of(conn, "projects", pid, "项目"))}
    finally:
        conn.close()


@api("DELETE", "/api/projects/<int:pid>")
def project_delete(req):
    pid = int(req.p("pid"))
    conn = get_db()
    try:
        row_of(conn, "projects", pid, "项目")
        for table in ("todos", "articles", "links", "events", "focus_sessions"):
            conn.execute(f"UPDATE {table} SET project_id=NULL WHERE project_id=?", (pid,))
        conn.execute("DELETE FROM projects WHERE id=?", (pid,))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


def _milestone_fields(body, row=None):
    base = dict(row) if row else {"title": "", "due_date": "", "done": 0, "note": ""}
    title = str(body.get("title", base["title"]) or "").strip()
    if not title:
        raise ApiError(400, "里程碑标题不能为空")
    if len(title) > 200:
        raise ApiError(400, "里程碑标题最多 200 字")
    due = optional_date(body.get("due_date", base["due_date"]))
    done = 1 if body.get("done", base["done"]) else 0
    note = str(body.get("note", base["note"]) or "").strip()[:2000]
    return title, due, done, note


@api("POST", "/api/projects/<int:pid>/milestones")
def milestone_create(req):
    pid = int(req.p("pid"))
    title, due, done, note = _milestone_fields(req.body)
    now = now_iso()
    conn = get_db()
    try:
        require_project(conn, pid)
        cur = conn.execute(
            "INSERT INTO milestones (project_id,title,due_date,done,note,created_at,updated_at,completed_at) VALUES (?,?,?,?,?,?,?,?)",
            (pid, title, due, done, note, now, now, now if done else None),
        )
        conn.commit()
        return {"item": dict(row_of(conn, "milestones", cur.lastrowid, "里程碑"))}
    finally:
        conn.close()


@api("PUT", "/api/milestones/<int:mid>")
def milestone_update(req):
    mid = int(req.p("mid"))
    conn = get_db()
    try:
        row = row_of(conn, "milestones", mid, "里程碑")
        title, due, done, note = _milestone_fields(req.body, row)
        completed = now_iso() if done and not row["done"] else (row["completed_at"] if done else None)
        conn.execute(
            "UPDATE milestones SET title=?,due_date=?,done=?,note=?,updated_at=?,completed_at=? WHERE id=?",
            (title, due, done, note, now_iso(), completed, mid),
        )
        conn.commit()
        return {"item": dict(row_of(conn, "milestones", mid, "里程碑"))}
    finally:
        conn.close()


@api("DELETE", "/api/milestones/<int:mid>")
def milestone_delete(req):
    mid = int(req.p("mid"))
    conn = get_db()
    try:
        row_of(conn, "milestones", mid, "里程碑")
        conn.execute("DELETE FROM milestones WHERE id=?", (mid,))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()
