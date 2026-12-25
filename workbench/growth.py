
from __future__ import annotations
from datetime import date, timedelta
from .api import api
from .common import ApiError, GOAL_STATUSES, check_date, get_db, now_iso, row_of

def enrich_habit(conn: sqlite3.Connection, row: sqlite3.Row, today: date, days: int = 14) -> dict:
    checks = {
        r["day"]
        for r in conn.execute("SELECT day FROM habit_checks WHERE habit_id = ?", (row["id"],)).fetchall()
    }
    grid = []
    for offset in range(days - 1, -1, -1):
        d = today - timedelta(days=offset)
        key = d.isoformat()
        grid.append({"day": key, "checked": key in checks, "today": offset == 0, "weekday": d.isoweekday()})

    # 连续打卡：今天没打则从昨天往前数（不立即中断记录）
    cursor = today if today.isoformat() in checks else today - timedelta(days=1)
    streak = 0
    while cursor.isoformat() in checks:
        streak += 1
        cursor -= timedelta(days=1)

    monday = today - timedelta(days=today.isoweekday() - 1)
    week_count = sum(1 for i in range(7) if (monday + timedelta(days=i)).isoformat() in checks)

    # 历史最长连续打卡
    best_streak = 0
    run = 0
    prev_day = None
    for d in sorted(date.fromisoformat(x) for x in checks):
        run = run + 1 if prev_day is not None and (d - prev_day).days == 1 else 1
        if run > best_streak:
            best_streak = run
        prev_day = d

    return {
        "id": row["id"],
        "name": row["name"],
        "emoji": row["emoji"],
        "weekly_target": row["weekly_target"],
        "streak": streak,
        "best_streak": best_streak,
        "week_count": week_count,
        "checked_today": today.isoformat() in checks,
        "days": grid,
    }

def habit_list(conn: sqlite3.Connection, today: date, days: int = 14) -> list:
    rows = conn.execute("SELECT * FROM habits ORDER BY id ASC").fetchall()
    return [enrich_habit(conn, r, today, days) for r in rows]

@api("GET", "/api/habits")
def api_habit_list(req):
    try:
        days = int(req.q("days", "14"))
    except ValueError:
        days = 14
    days = max(7, min(days, 60))
    conn = get_db()
    try:
        return {"items": habit_list(conn, date.today(), days), "today": date.today().isoformat()}
    finally:
        conn.close()

@api("POST", "/api/habits")
def api_habit_create(req):
    body = req.body
    name = str(body.get("name") or "").strip()
    if not name:
        raise ApiError(400, "习惯名称不能为空")
    if len(name) > 30:
        raise ApiError(400, "习惯名称最多 30 字")
    emoji = str(body.get("emoji") or "✅").strip()[:8] or "✅"
    try:
        target = int(body.get("weekly_target") or 7)
    except (TypeError, ValueError):
        raise ApiError(400, "每周目标天数不合法")
    target = max(1, min(target, 7))
    conn = get_db()
    try:
        cur = conn.execute(
            "INSERT INTO habits (name, emoji, weekly_target, created_at) VALUES (?,?,?,?)",
            (name, emoji, target, now_iso()),
        )
        conn.commit()
        row = row_of(conn, "habits", cur.lastrowid, "习惯")
        return {"item": enrich_habit(conn, row, date.today())}
    finally:
        conn.close()

@api("PUT", "/api/habits/<int:hid>")
def api_habit_update(req):
    hid = int(req.p("hid"))
    body = req.body
    conn = get_db()
    try:
        row = row_of(conn, "habits", hid, "习惯")
        name, emoji, target = row["name"], row["emoji"], row["weekly_target"]
        if "name" in body:
            name = str(body.get("name") or "").strip()
            if not name:
                raise ApiError(400, "习惯名称不能为空")
            name = name[:30]
        if "emoji" in body:
            emoji = str(body.get("emoji") or "✅").strip()[:8] or "✅"
        if "weekly_target" in body:
            try:
                target = max(1, min(int(body.get("weekly_target") or 7), 7))
            except (TypeError, ValueError):
                raise ApiError(400, "每周目标天数不合法")
        conn.execute(
            "UPDATE habits SET name=?, emoji=?, weekly_target=? WHERE id=?",
            (name, emoji, target, hid),
        )
        conn.commit()
        return {"item": enrich_habit(conn, row_of(conn, "habits", hid, "习惯"), date.today())}
    finally:
        conn.close()

@api("DELETE", "/api/habits/<int:hid>")
def api_habit_delete(req):
    hid = int(req.p("hid"))
    conn = get_db()
    try:
        conn.execute("DELETE FROM habits WHERE id = ?", (hid,))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()

@api("POST", "/api/habits/<int:hid>/toggle")
def api_habit_toggle(req):
    hid = int(req.p("hid"))
    day = check_date(req.body.get("day") or date.today().isoformat())
    conn = get_db()
    try:
        row_of(conn, "habits", hid, "习惯")
        exists = conn.execute(
            "SELECT 1 FROM habit_checks WHERE habit_id = ? AND day = ?", (hid, day)
        ).fetchone()
        if exists:
            conn.execute("DELETE FROM habit_checks WHERE habit_id = ? AND day = ?", (hid, day))
        else:
            conn.execute("INSERT INTO habit_checks (habit_id, day) VALUES (?,?)", (hid, day))
        conn.commit()
        return {"habit": enrich_habit(conn, row_of(conn, "habits", hid, "习惯"), date.today())}
    finally:
        conn.close()

def _goal_fields(body: dict, row: dict | None = None):
    base = row or {
        "title": "",
        "description": "",
        "category": "成长",
        "target_date": "",
        "progress": 0,
        "status": "active",
    }
    title, desc = base["title"], base["description"]
    category, target = base["category"], base["target_date"]
    progress, status = base["progress"], base["status"]

    if "title" in body:
        title = str(body.get("title") or "").strip()
    if not str(title).strip():
        raise ApiError(400, "目标标题不能为空")
    if len(str(title)) > 120:
        raise ApiError(400, "目标标题过长（最多 120 字）")
    if "description" in body:
        desc = str(body.get("description") or "").strip()[:2000]
    if "category" in body:
        category = str(body.get("category") or "").strip()[:20] or "成长"
    if "target_date" in body:
        raw = str(body.get("target_date") or "").strip()
        target = check_date(raw) if raw else ""
    if "progress" in body:
        try:
            progress = int(body.get("progress"))
        except (TypeError, ValueError):
            raise ApiError(400, "进度不合法")
        progress = max(0, min(progress, 100))
    if "status" in body:
        status = str(body.get("status") or "active")
        if status not in GOAL_STATUSES:
            raise ApiError(400, "目标状态不合法")
    if status == "done":
        progress = 100
    return str(title).strip(), desc, category, target, int(progress), status

@api("GET", "/api/goals")
def api_goals_list(req):
    conn = get_db()
    try:
        rows = conn.execute(
            "SELECT * FROM goals ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, "
            "CASE WHEN target_date = '' THEN 1 ELSE 0 END, target_date ASC, id DESC"
        ).fetchall()
        return {"items": [dict(r) for r in rows]}
    finally:
        conn.close()

@api("POST", "/api/goals")
def api_goal_create(req):
    title, desc, category, target, progress, status = _goal_fields(req.body)
    now = now_iso()
    conn = get_db()
    try:
        cur = conn.execute(
            "INSERT INTO goals (title, description, category, target_date, progress, status, created_at, updated_at) "
            "VALUES (?,?,?,?,?,?,?,?)",
            (title, desc, category, target, progress, status, now, now),
        )
        conn.commit()
        return {"item": dict(row_of(conn, "goals", cur.lastrowid, "目标"))}
    finally:
        conn.close()

@api("PUT", "/api/goals/<int:gid>")
def api_goal_update(req):
    gid = int(req.p("gid"))
    conn = get_db()
    try:
        row = row_of(conn, "goals", gid, "目标")
        title, desc, category, target, progress, status = _goal_fields(req.body, dict(row))
        conn.execute(
            "UPDATE goals SET title=?, description=?, category=?, target_date=?, progress=?, status=?, "
            "updated_at=? WHERE id=?",
            (title, desc, category, target, progress, status, now_iso(), gid),
        )
        conn.commit()
        return {"item": dict(row_of(conn, "goals", gid, "目标"))}
    finally:
        conn.close()

@api("DELETE", "/api/goals/<int:gid>")
def api_goal_delete(req):
    gid = int(req.p("gid"))
    conn = get_db()
    try:
        conn.execute("DELETE FROM goals WHERE id = ?", (gid,))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()

