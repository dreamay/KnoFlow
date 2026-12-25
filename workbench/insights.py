
from __future__ import annotations
from datetime import date, timedelta
from .api import api
from .common import ApiError, TASK_STATUSES, get_db, get_setting, now_iso, row_of, week_info_from_key, week_key_for
from .growth import habit_list
STATUSES = TASK_STATUSES

@api("GET", "/api/overview")
def api_overview(req):
    conn = get_db()
    try:
        today = date.today()
        t = today.isoformat()
        wk = week_key_for(today)

        todo_order = (
            " ORDER BY done ASC, "
            "CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, due_date ASC, id DESC"
        )
        # 今日待办 = 未完成且到期 ≤ 今天 + 今天完成的（不回显历史已完成项，避免列表无限膨胀）
        todos = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM todos WHERE (done = 0 AND due_date <= ?) "
                "OR (done = 1 AND substr(COALESCE(completed_at, ''), 1, 10) = ?)" + todo_order,
                (t, t),
            ).fetchall()
        ]
        events = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM events WHERE date = ? "
                "ORDER BY (start_time = '') DESC, start_time ASC, id ASC",
                (t,),
            ).fetchall()
        ]
        week_items = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM week_items WHERE week_key = ? ORDER BY id ASC", (wk,)
            ).fetchall()
        ]
        goals = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM goals WHERE status = 'active' "
                "ORDER BY (target_date = '') ASC, target_date ASC, id ASC LIMIT 3"
            ).fetchall()
        ]
        goal_active_count = conn.execute(
            "SELECT COUNT(*) AS c FROM goals WHERE status = 'active'"
        ).fetchone()["c"]
        habits = habit_list(conn, today, days=14)
        quick_notes = [
            dict(r)
            for r in conn.execute("SELECT * FROM quick_notes ORDER BY id DESC LIMIT 3").fetchall()
        ]
        article_count = conn.execute("SELECT COUNT(*) AS c FROM articles").fetchone()["c"]
        quick_count = conn.execute("SELECT COUNT(*) AS c FROM quick_notes WHERE processed_at IS NULL").fetchone()["c"]
        focus_row = conn.execute(
            "SELECT COALESCE(SUM(minutes), 0) AS m, COUNT(*) AS c FROM focus_sessions "
            "WHERE substr(started_at, 1, 10) = ?",
            (t,),
        ).fetchone()
        return {
            "today": t,
            "week_key": wk,
            "user_name": get_setting(conn, "user_name", "Dreamsong"),
            "todos": todos,
            "events": events,
            "week_items": week_items,
            "goals": goals,
            "habits": habits,
            "quick_notes": quick_notes,
            "stats": {
                "todos_total": len(todos),
                "todos_done": sum(1 for x in todos if x["done"]),
                "week_total": len(week_items),
                "week_done": sum(1 for x in week_items if x["status"] == "done"),
                "best_streak": max((h["streak"] for h in habits), default=0),
                "article_count": article_count,
                "quick_count": quick_count,
                "events_today": len(events),
                "goals_active": goal_active_count,
                "focus_today_minutes": focus_row["m"] or 0,
                "focus_today_sessions": focus_row["c"],
            },
        }
    finally:
        conn.close()

@api("GET", "/api/week")
def api_week(req):
    key = req.q("week").strip()
    if key:
        info = week_info_from_key(key)
    else:
        today = date.today()
        info = week_info_from_key(week_key_for(today))
    conn = get_db()
    try:
        rows = conn.execute(
            "SELECT * FROM week_items WHERE week_key = ? ORDER BY id ASC", (info["week_key"],)
        ).fetchall()
        info["items"] = [dict(r) for r in rows]
        info["is_current"] = info["week_key"] == week_key_for(date.today())
        return info
    finally:
        conn.close()

@api("POST", "/api/week-items")
def api_week_item_create(req):
    body = req.body
    week = req.q("week") or str(body.get("week_key") or "").strip()
    if not week:
        week = week_key_for(date.today())
    week = week_info_from_key(week)["week_key"]
    title = str(body.get("title") or "").strip()
    if not title:
        raise ApiError(400, "重点事项标题不能为空")
    if len(title) > 200:
        raise ApiError(400, "标题过长（最多 200 字）")
    status = body.get("status") or "todo"
    if status not in STATUSES:
        raise ApiError(400, "状态不合法")
    try:
        progress = max(0, min(int(body.get("progress") or 0), 100))
    except (TypeError, ValueError):
        raise ApiError(400, "进度不合法")
    note = str(body.get("note") or "").strip()[:2000]
    now = now_iso()
    conn = get_db()
    try:
        cur = conn.execute(
            "INSERT INTO week_items (week_key, title, status, progress, note, created_at, updated_at) "
            "VALUES (?,?,?,?,?,?,?)",
            (week, title, status, progress, note, now, now),
        )
        conn.commit()
        return {"item": dict(row_of(conn, "week_items", cur.lastrowid, "重点事项"))}
    finally:
        conn.close()

@api("PUT", "/api/week-items/<int:wid>")
def api_week_item_update(req):
    wid = int(req.p("wid"))
    body = req.body
    conn = get_db()
    try:
        row = row_of(conn, "week_items", wid, "重点事项")
        title, status, progress, note = row["title"], row["status"], row["progress"], row["note"]
        if "title" in body:
            title = str(body.get("title") or "").strip()
            if not title:
                raise ApiError(400, "重点事项标题不能为空")
            title = title[:200]
        if "status" in body:
            status = body.get("status")
            if status not in STATUSES:
                raise ApiError(400, "状态不合法")
        if "progress" in body:
            try:
                progress = max(0, min(int(body.get("progress") or 0), 100))
            except (TypeError, ValueError):
                raise ApiError(400, "进度不合法")
        if "note" in body:
            note = str(body.get("note") or "").strip()[:2000]
        conn.execute(
            "UPDATE week_items SET title=?, status=?, progress=?, note=?, updated_at=? WHERE id=?",
            (title, status, progress, note, now_iso(), wid),
        )
        conn.commit()
        return {"item": dict(row_of(conn, "week_items", wid, "重点事项"))}
    finally:
        conn.close()

@api("DELETE", "/api/week-items/<int:wid>")
def api_week_item_delete(req):
    wid = int(req.p("wid"))
    conn = get_db()
    try:
        conn.execute("DELETE FROM week_items WHERE id = ?", (wid,))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()

@api("POST", "/api/week/carry-over")
def api_week_carry_over(req):
    body = req.body
    src = week_info_from_key(str(body.get("from_week") or ""))["week_key"]
    dst = week_info_from_key(str(body.get("to_week") or ""))["week_key"]
    if src == dst:
        raise ApiError(400, "源周与目标周不能相同")
    conn = get_db()
    try:
        src_rows = conn.execute(
            "SELECT * FROM week_items WHERE week_key = ? ORDER BY id ASC", (src,)
        ).fetchall()
        existing = {
            r["title"]
            for r in conn.execute("SELECT title FROM week_items WHERE week_key = ?", (dst,)).fetchall()
        }
        copied = 0
        now = now_iso()
        for r in src_rows:
            if r["status"] == "done" or r["title"] in existing:
                continue
            conn.execute(
                "INSERT INTO week_items (week_key, title, status, progress, note, created_at, updated_at) "
                "VALUES (?,?,?,?,?,?,?)",
                (dst, r["title"], r["status"], r["progress"], r["note"], now, now),
            )
            existing.add(r["title"])
            copied += 1
        conn.commit()
        return {"copied": copied}
    finally:
        conn.close()

def _week_review_row(conn, week_key: str) -> dict:
    row = conn.execute("SELECT * FROM week_reviews WHERE week_key = ?", (week_key,)).fetchone()
    if row:
        return dict(row)
    return {"week_key": week_key, "wins": "", "improvements": "", "next_focus": "", "updated_at": ""}

@api("GET", "/api/week-review")
def api_week_review_get(req):
    week = req.q("week").strip()
    info = week_info_from_key(week) if week else week_info_from_key(week_key_for(date.today()))
    conn = get_db()
    try:
        return _week_review_row(conn, info["week_key"])
    finally:
        conn.close()

@api("PUT", "/api/week-review")
def api_week_review_save(req):
    body = req.body
    week = str(body.get("week") or req.q("week") or "").strip()
    info = week_info_from_key(week) if week else week_info_from_key(week_key_for(date.today()))
    conn = get_db()
    try:
        cur = _week_review_row(conn, info["week_key"])
        vals = {
            "wins": cur["wins"],
            "improvements": cur["improvements"],
            "next_focus": cur["next_focus"],
        }
        for key in ("wins", "improvements", "next_focus"):
            if key in body:
                vals[key] = str(body.get(key) or "").strip()[:4000]
        conn.execute(
            "INSERT INTO week_reviews (week_key, wins, improvements, next_focus, updated_at) VALUES (?,?,?,?,?) "
            "ON CONFLICT(week_key) DO UPDATE SET wins=excluded.wins, improvements=excluded.improvements, "
            "next_focus=excluded.next_focus, updated_at=excluded.updated_at",
            (info["week_key"], vals["wins"], vals["improvements"], vals["next_focus"], now_iso()),
        )
        conn.commit()
        return _week_review_row(conn, info["week_key"])
    finally:
        conn.close()

def _range_totals(conn, start_iso: str, end_iso: str) -> dict:
    def one(sql: str, params) -> int:
        row = conn.execute(sql, params).fetchone()
        return int(row[0] or 0)

    return {
        "todos_completed": one(
            "SELECT COUNT(*) FROM todos WHERE done = 1 AND substr(COALESCE(completed_at, ''), 1, 10) BETWEEN ? AND ?",
            (start_iso, end_iso),
        ),
        "todos_created": one(
            "SELECT COUNT(*) FROM todos WHERE substr(created_at, 1, 10) BETWEEN ? AND ?",
            (start_iso, end_iso),
        ),
        "focus_minutes": one(
            "SELECT COALESCE(SUM(minutes), 0) FROM focus_sessions WHERE substr(started_at, 1, 10) BETWEEN ? AND ?",
            (start_iso, end_iso),
        ),
        "focus_sessions": one(
            "SELECT COUNT(*) FROM focus_sessions WHERE substr(started_at, 1, 10) BETWEEN ? AND ?",
            (start_iso, end_iso),
        ),
        "habit_checks": one(
            "SELECT COUNT(*) FROM habit_checks WHERE day BETWEEN ? AND ?", (start_iso, end_iso)
        ),
        "notes_created": one(
            "SELECT COUNT(*) FROM articles WHERE substr(created_at, 1, 10) BETWEEN ? AND ?",
            (start_iso, end_iso),
        ),
        "quick_created": one(
            "SELECT COUNT(*) FROM quick_notes WHERE substr(created_at, 1, 10) BETWEEN ? AND ?",
            (start_iso, end_iso),
        ),
        "events_count": one(
            "SELECT COUNT(*) FROM events WHERE date BETWEEN ? AND ?", (start_iso, end_iso)
        ),
    }

@api("GET", "/api/stats")
def api_stats(req):
    week = req.q("week").strip()
    info = week_info_from_key(week) if week else week_info_from_key(week_key_for(date.today()))
    start = date.fromisoformat(info["start"])
    end = date.fromisoformat(info["end"])
    start_iso, end_iso = start.isoformat(), end.isoformat()
    prev_start_iso = (start - timedelta(days=7)).isoformat()
    prev_end_iso = (end - timedelta(days=7)).isoformat()

    conn = get_db()
    try:
        def grouped(sql: str) -> dict:
            return {r[0]: r[1] for r in conn.execute(sql, (start_iso, end_iso)).fetchall()}

        todos_done = grouped(
            "SELECT substr(COALESCE(completed_at, ''), 1, 10) d, COUNT(*) FROM todos "
            "WHERE done = 1 AND substr(COALESCE(completed_at, ''), 1, 10) BETWEEN ? AND ? GROUP BY d"
        )
        focus_min = grouped(
            "SELECT substr(started_at, 1, 10) d, COALESCE(SUM(minutes), 0) FROM focus_sessions "
            "WHERE substr(started_at, 1, 10) BETWEEN ? AND ? GROUP BY d"
        )
        habit_cnt = grouped(
            "SELECT day d, COUNT(*) FROM habit_checks WHERE day BETWEEN ? AND ? GROUP BY d"
        )
        notes_cnt = grouped(
            "SELECT substr(created_at, 1, 10) d, COUNT(*) FROM articles "
            "WHERE substr(created_at, 1, 10) BETWEEN ? AND ? GROUP BY d"
        )

        days = []
        for i in range(7):
            d = start + timedelta(days=i)
            key = d.isoformat()
            days.append(
                {
                    "date": key,
                    "weekday": d.isoweekday(),
                    "todos": todos_done.get(key, 0),
                    "focus": int(focus_min.get(key, 0) or 0),
                    "habits": habit_cnt.get(key, 0),
                    "notes": notes_cnt.get(key, 0),
                }
            )

        habit_rows = conn.execute(
            "SELECT h.id, h.name, h.emoji, h.weekly_target, COUNT(c.day) AS count FROM habits h "
            "LEFT JOIN habit_checks c ON c.habit_id = h.id AND c.day BETWEEN ? AND ? "
            "GROUP BY h.id ORDER BY h.id ASC",
            (start_iso, end_iso),
        ).fetchall()
        goals_row = conn.execute(
            "SELECT COUNT(*) AS c, COALESCE(AVG(progress), 0) AS p FROM goals WHERE status = 'active'"
        ).fetchone()
        goals_done = conn.execute("SELECT COUNT(*) AS c FROM goals WHERE status = 'done'").fetchone()["c"]
        project_progress = [dict(r) for r in conn.execute(
            "SELECT p.id, p.name, p.color, "
            "(SELECT COUNT(*) FROM todos t WHERE t.project_id=p.id AND t.status='done' "
            "AND substr(COALESCE(t.completed_at,''),1,10) BETWEEN ? AND ?) AS tasks_done, "
            "(SELECT COUNT(*) FROM milestones m WHERE m.project_id=p.id AND m.done=1 "
            "AND substr(COALESCE(m.completed_at,''),1,10) BETWEEN ? AND ?) AS milestones_done, "
            "(SELECT COALESCE(SUM(f.minutes),0) FROM focus_sessions f WHERE f.project_id=p.id "
            "AND substr(f.started_at,1,10) BETWEEN ? AND ?) AS focus_minutes, "
            "(SELECT COUNT(*) FROM articles a WHERE a.project_id=p.id "
            "AND substr(a.created_at,1,10) BETWEEN ? AND ?) AS notes_created "
            "FROM projects p ORDER BY p.updated_at DESC",
            (start_iso, end_iso, start_iso, end_iso, start_iso, end_iso, start_iso, end_iso),
        ).fetchall()]

        return {
            "week_key": info["week_key"],
            "start": start_iso,
            "end": end_iso,
            "prev": info["prev"],
            "next": info["next"],
            "week_no": info["week_no"],
            "year": info["year"],
            "is_current": info["week_key"] == week_key_for(date.today()),
            "days": days,
            "totals": _range_totals(conn, start_iso, end_iso),
            "prev_totals": _range_totals(conn, prev_start_iso, prev_end_iso),
            "habits": [dict(r) for r in habit_rows],
            "goals": {
                "active": int(goals_row["c"] or 0),
                "avg_progress": int(round(goals_row["p"] or 0)),
                "done": int(goals_done or 0),
            },
            "project_progress": project_progress,
            "review": _week_review_row(conn, info["week_key"]),
        }
    finally:
        conn.close()

