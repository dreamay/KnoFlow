
from __future__ import annotations
from datetime import date, timedelta
from .api import api
from .common import ApiError, PRIORITIES, TASK_STATUSES, get_db, like_pattern, now_iso, optional_date, optional_id, require_project, row_of

def _todo_fields(conn, body, row=None, tid=0):
    base = dict(row) if row else {
        "content": "", "priority": "medium", "due_date": date.today().isoformat(), "done": 0,
        "status": "todo", "project_id": None, "note": "", "estimate_minutes": 0,
        "focus_date": "", "sort_order": 0, "completed_at": None,
    }
    content = str(body.get("content", base["content"]) or "").strip()
    if not content:
        raise ApiError(400, "任务内容不能为空")
    if len(content) > 500:
        raise ApiError(400, "任务内容最多 500 字")
    priority = body.get("priority", base["priority"])
    if priority not in PRIORITIES:
        raise ApiError(400, "优先级不合法")
    due = optional_date(body.get("due_date", base["due_date"]))
    project_id = optional_id(body.get("project_id", base["project_id"]), "项目")
    require_project(conn, project_id)
    if "status" in body:
        status = body.get("status")
    elif "done" in body:
        status = "done" if body.get("done") else "todo"
    else:
        status = base["status"]
    if status not in TASK_STATUSES:
        raise ApiError(400, "任务状态不合法")
    done = 1 if status == "done" else 0
    completed = base["completed_at"]
    if done and not base["done"]:
        completed = now_iso()
    elif not done:
        completed = None
    note = str(body.get("note", base["note"]) or "").strip()[:4000]
    try:
        estimate = int(body.get("estimate_minutes", base["estimate_minutes"]) or 0)
        sort_order = int(body.get("sort_order", base["sort_order"]) or 0)
    except (TypeError, ValueError):
        raise ApiError(400, "预计时长或排序不合法")
    if estimate < 0 or estimate > 480:
        raise ApiError(400, "预计时长需在 0–480 分钟之间")
    focus_date = optional_date(body.get("focus_date", base["focus_date"]))
    if focus_date and status != "done":
        count = conn.execute(
            "SELECT COUNT(*) FROM todos WHERE focus_date=? AND status!='done' AND id<>?",
            (focus_date, tid),
        ).fetchone()[0]
        if count >= 3:
            raise ApiError(400, "每天最多设置三项今日焦点")
    return content, priority, due, done, status, project_id, note, estimate, focus_date, sort_order, completed

@api("GET", "/api/todos")
def todo_list(req):
    scope = req.q("scope", "today")
    today = date.today()
    clauses, params = [], []
    if scope == "inbox":
        clauses.append("project_id IS NULL AND due_date='' AND status!='done'")
    elif scope == "today":
        clauses.append("((due_date!='' AND due_date<=? AND status!='done') OR focus_date=? OR (done=1 AND substr(COALESCE(completed_at,''),1,10)=?))")
        params.extend((today.isoformat(), today.isoformat(), today.isoformat()))
    elif scope == "upcoming":
        clauses.append("due_date>? AND due_date<=? AND status!='done'")
        params.extend(((today + timedelta(days=1)).isoformat(), (today + timedelta(days=7)).isoformat()))
    elif scope == "done":
        clauses.append("status='done'")
    elif scope != "all":
        raise ApiError(400, "任务视图不合法")
    query = req.q("q").strip()
    if query:
        clauses.append("(content LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\')")
        like = like_pattern(query)
        params.extend((like, like))
    project_id = optional_id(req.q("project_id"), "项目") if req.q("project_id") else None
    if project_id is not None:
        clauses.append("project_id=?")
        params.append(project_id)
    status = req.q("status")
    if status:
        if status not in TASK_STATUSES:
            raise ApiError(400, "任务状态不合法")
        clauses.append("status=?")
        params.append(status)
    sql = "SELECT * FROM todos"
    if clauses:
        sql += " WHERE " + " AND ".join("(" + clause + ")" for clause in clauses)
    sql += " ORDER BY done ASC, (focus_date='') ASC, CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, CASE WHEN due_date='' THEN 1 ELSE 0 END, due_date ASC, sort_order ASC, id DESC"
    conn = get_db()
    try:
        return {"items": [dict(row) for row in conn.execute(sql, params).fetchall()]}
    finally:
        conn.close()

@api("POST", "/api/todos")
def todo_create(req):
    conn = get_db()
    try:
        fields = _todo_fields(conn, req.body)
        content, priority, due, done, status, project_id, note, estimate, focus_date, sort_order, completed = fields
        now = now_iso()
        cur = conn.execute(
            "INSERT INTO todos (content,priority,due_date,done,created_at,completed_at,project_id,status,note,estimate_minutes,focus_date,sort_order,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (content, priority, due, done, now, completed, project_id, status, note, estimate, focus_date, sort_order, now),
        )
        conn.commit()
        return {"item": dict(row_of(conn, "todos", cur.lastrowid, "任务"))}
    finally:
        conn.close()

@api("PUT", "/api/todos/<int:tid>")
def todo_update(req):
    tid = int(req.p("tid"))
    conn = get_db()
    try:
        row = row_of(conn, "todos", tid, "任务")
        fields = _todo_fields(conn, req.body, row, tid)
        content, priority, due, done, status, project_id, note, estimate, focus_date, sort_order, completed = fields
        conn.execute(
            "UPDATE todos SET content=?,priority=?,due_date=?,done=?,completed_at=?,project_id=?,status=?,note=?,estimate_minutes=?,focus_date=?,sort_order=?,updated_at=? WHERE id=?",
            (content, priority, due, done, completed, project_id, status, note, estimate, focus_date, sort_order, now_iso(), tid),
        )
        conn.commit()
        return {"item": dict(row_of(conn, "todos", tid, "任务"))}
    finally:
        conn.close()



@api("DELETE", "/api/todos/<int:tid>")
def todo_delete(req):
    tid = int(req.p("tid"))
    conn = get_db()
    try:
        row_of(conn, "todos", tid, "任务")
        conn.execute("DELETE FROM todos WHERE id=?", (tid,))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()
