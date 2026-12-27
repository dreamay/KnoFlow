
from __future__ import annotations
from datetime import date
from .api import api
from .tasks import save_task
from .common import ApiError, check_date, check_time, get_db, like_pattern, now_iso, optional_date, optional_id, require_project, row_of

@api("GET", "/api/quick-notes")
def quick_note_list(req):
    view = req.q("view", "pending")
    if view not in ("pending", "processed", "all"):
        raise ApiError(400, "收集箱视图不合法")
    query = req.q("q").strip()
    clauses, params = [], []
    if view == "pending":
        clauses.append("processed_at IS NULL")
    elif view == "processed":
        clauses.append("processed_at IS NOT NULL")
    if query:
        clauses.append("content LIKE ? ESCAPE '\\'")
        params.append(like_pattern(query))
    sql = "SELECT * FROM quick_notes"
    if clauses:
        sql += " WHERE " + " AND ".join(clauses)
    sql += " ORDER BY id DESC"
    conn = get_db()
    try:
        conn.execute("BEGIN")
        items = [dict(row) for row in conn.execute(sql, params)]
        count = len(items) if view == "pending" and not query else conn.execute(
            "SELECT COUNT(*) FROM quick_notes WHERE processed_at IS NULL"
        ).fetchone()[0]
        return {"items": items, "pending_count": count}
    finally:
        conn.close()

@api("POST", "/api/quick-notes/<int:nid>/convert")
def quick_note_convert(req):
    nid = int(req.p("nid"))
    target = req.body.get("to")
    if target not in ("todo", "article", "event", "milestone"):
        raise ApiError(400, "转换目标不合法")
    conn = get_db()
    try:
        conn.execute("BEGIN IMMEDIATE")
        note = row_of(conn, "quick_notes", nid, "记录")
        if note["processed_at"]:
            raise ApiError(409, "这条记录已经处理过了")
        text = note["content"].strip()
        now = now_iso()
        project_id = optional_id(req.body.get("project_id"), "项目")
        require_project(conn, project_id)
        custom_title = str(req.body.get("title") or "").strip()
        custom_content = str(req.body.get("content") or "").strip()
        custom_priority = req.body.get("priority") if req.body.get("priority") in ("high", "medium", "low") else "medium"
        if target == "todo":
            due = optional_date(req.body.get("due_date", date.today().isoformat()))
            title = custom_title or text
            task = save_task(conn, {
                "content": title[:500], "priority": custom_priority, "due_date": due,
                "project_id": project_id, "note": custom_content or (text if len(title) > 500 else ""),
            })
        elif target == "article":
            title = custom_title or (" ".join(text.split())[:40] or "未命名笔记")
            cur = conn.execute(
                "INSERT INTO articles (title,content,tags,pinned,created_at,updated_at,project_id) VALUES (?,?,?,?,?,?,?)",
                (title, custom_content or text, "AI整理" if custom_title else "", 0, now, now, project_id),
            )
        elif target == "event":
            event_date = check_date(req.body.get("date") or date.today().isoformat())
            start = check_time(req.body.get("start_time"), "开始时间")
            end = check_time(req.body.get("end_time"), "结束时间")
            if end and not start:
                raise ApiError(400, "请先填写开始时间")
            if start and end and end <= start:
                raise ApiError(400, "结束时间需晚于开始时间")
            cur = conn.execute(
                "INSERT INTO events (title,date,start_time,end_time,category,location,note,created_at,updated_at,project_id) VALUES (?,?,?,?,?,?,?,?,?,?)",
                ((custom_title or text)[:120], event_date, start, end, "other", "", custom_content or text, now, now, project_id),
            )
        else:
            if project_id is None:
                raise ApiError(400, "转换为里程碑前请选择项目")
            cur = conn.execute(
                "INSERT INTO milestones (project_id,title,due_date,done,note,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
                (project_id, text[:200], optional_date(req.body.get("due_date")), 0, text, now, now),
            )
        target_id = task["id"] if target == "todo" else cur.lastrowid
        conn.execute(
            "UPDATE quick_notes SET converted_type=?,converted_id=?,processed_at=? WHERE id=?",
            (target, target_id, now, nid),
        )
        table = {"todo": "todos", "article": "articles", "event": "events", "milestone": "milestones"}[target]
        item = dict(row_of(conn, table, target_id, "转换目标"))
        conn.commit()
        return {"kind": target, "item": item}
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()



@api("POST", "/api/quick-notes")
def quick_note_create(req):
    content = str(req.body.get("content") or "").strip()
    if not content:
        raise ApiError(400, "记录内容不能为空")
    if len(content) > 2000:
        raise ApiError(400, "记录内容最多 2000 字")
    conn = get_db()
    try:
        cur = conn.execute("INSERT INTO quick_notes (content,created_at) VALUES (?,?)", (content, now_iso()))
        conn.commit()
        return {"item": dict(row_of(conn, "quick_notes", cur.lastrowid, "记录"))}
    finally:
        conn.close()


@api("DELETE", "/api/quick-notes/<int:nid>")
def quick_note_delete(req):
    nid = int(req.p("nid"))
    conn = get_db()
    try:
        row_of(conn, "quick_notes", nid, "记录")
        conn.execute("DELETE FROM quick_notes WHERE id=?", (nid,))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()
