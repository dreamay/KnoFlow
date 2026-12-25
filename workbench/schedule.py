from __future__ import annotations
import json
import subprocess
import sys
from datetime import date, timedelta
from .api import api
from .common import ApiError, check_date, check_time, get_db, now_iso, optional_id, require_project, row_of

JXA_PULL_SCRIPT = r"""
ObjC.import('stdlib');
function pad(n) { return (n < 10 ? '0' : '') + n; }
function fmtDate(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function fmtTime(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); }

function run(argv) {
  var fromStr = argv[0];
  var toStr = argv[1];
  var filterCal = argv[2] || '';
  var fromParts = fromStr.split('-').map(Number);
  var toParts = toStr.split('-').map(Number);
  var startDate = new Date(fromParts[0], fromParts[1] - 1, fromParts[2], 0, 0, 0);
  var endDate = new Date(toParts[0], toParts[1] - 1, toParts[2], 23, 59, 59);

  var app = Application('Calendar');
  var cals = app.calendars();
  var out = [];
  var calNames = [];

  for (var i = 0; i < cals.length; i++) {
    var cal = cals[i];
    var calName = '';
    try { calName = String(cal.name()); } catch (e) { continue; }
    calNames.push(calName);
    if (filterCal && calName !== filterCal) continue;
    var evs = [];
    try {
      evs = cal.events.whose({
        _and: [
          { startDate: { _greaterThanEquals: startDate } },
          { startDate: { _lessThanEquals: endDate } }
        ]
      })();
    } catch (e) {
      continue;
    }
    for (var j = 0; j < evs.length; j++) {
      var ev = evs[j];
      try {
        var sd = ev.startDate();
        var ed = ev.endDate();
        var allDay = false;
        try { allDay = Boolean(ev.alldayEvent()); } catch (e) {}
        var uid = '';
        try { uid = String(ev.uid() || ''); } catch (e) {}
        var title = String(ev.summary() || '').trim();
        if (!title || !sd) continue;
        var loc = '';
        try { loc = String(ev.location() || ''); } catch (e) {}
        var desc = '';
        try { desc = String(ev.description() || ''); } catch (e) {}
        var st = allDay ? '' : fmtTime(sd);
        var et = '';
        if (!allDay && ed && fmtDate(ed) === fmtDate(sd)) {
          var endT = fmtTime(ed);
          if (endT > st) et = endT;
        }
        out.push({
          uid: uid || (calName + '|' + fmtDate(sd) + '|' + st + '|' + title),
          calendar: calName,
          title: title.slice(0, 120),
          date: fmtDate(sd),
          start_time: st,
          end_time: et,
          location: loc.slice(0, 120),
          note: desc.slice(0, 1000)
        });
      } catch (e) {}
    }
  }
  return JSON.stringify({ calendars: calNames, events: out });
}
"""

JXA_PUSH_SCRIPT = r"""
function run(argv) {
  var payload = JSON.parse(argv[0]);
  var app = Application('Calendar');
  var cals = app.calendars();
  var target = null;
  for (var i = 0; i < cals.length; i++) {
    try {
      if (!cals[i].writable()) continue;
      if (payload.calendar && String(cals[i].name()) === payload.calendar) {
        target = cals[i];
        break;
      }
      if (!target) target = cals[i];
    } catch (e) {}
  }
  if (!target) throw new Error('未找到可写入的苹果日历账户');
  var dp = payload.date.split('-').map(Number);
  var allDay = !payload.start_time;
  var sd, ed;
  if (allDay) {
    sd = new Date(dp[0], dp[1] - 1, dp[2], 0, 0, 0);
    ed = new Date(dp[0], dp[1] - 1, dp[2], 23, 59, 0);
  } else {
    var sp = payload.start_time.split(':').map(Number);
    sd = new Date(dp[0], dp[1] - 1, dp[2], sp[0], sp[1], 0);
    if (payload.end_time) {
      var ep = payload.end_time.split(':').map(Number);
      ed = new Date(dp[0], dp[1] - 1, dp[2], ep[0], ep[1], 0);
    } else {
      ed = new Date(sd.getTime() + 60 * 60 * 1000);
    }
  }
  var props = {
    summary: payload.title,
    startDate: sd,
    endDate: ed,
    alldayEvent: allDay
  };
  if (payload.location) props.location = payload.location;
  if (payload.note) props.description = payload.note;
  var ev = app.Event(props);
  target.events.push(ev);
  var uid = '';
  try { uid = String(ev.uid() || ''); } catch (e) {}
  return JSON.stringify({ uid: uid, calendar: String(target.name()) });
}
"""


def _run_jxa(script: str, args: list[str], timeout: int = 35) -> dict:
    if sys.platform != "darwin":
        raise ApiError(400, "苹果日历同步仅支持 macOS 系统")
    try:
        proc = subprocess.run(
            ["osascript", "-l", "JavaScript", "-e", script, *args],
            capture_output=True,
            text=True,
            timeout=timeout,
        )
    except subprocess.TimeoutExpired:
        raise ApiError(408, "同步苹果日历超时，请确认 macOS「日历」应用已响应授权弹窗")
    except OSError as exc:
        raise ApiError(500, f"无法调用 macOS 日历接口：{exc}")
    if proc.returncode != 0:
        err = (proc.stderr or "").strip()
        if "not authorized" in err.lower() or "1743" in err:
            raise ApiError(403, "未获得苹果日历权限：请在「系统设置 → 隐私与安全性 → 自动化」中允许终端/Python 控制「日历」")
        raise ApiError(500, f"读取苹果日历失败：{err or '未知错误'}")
    raw = (proc.stdout or "").strip()
    try:
        return json.loads(raw) if raw else {}
    except json.JSONDecodeError:
        raise ApiError(500, "苹果日历返回数据解析失败")


def _infer_category(cal_name: str, title: str) -> str:
    text = f"{cal_name} {title}".lower()
    if any(k in text for k in ("会", "meeting", "sync", "评审", "1:1", "周会", "站会")):
        return "meeting"
    if any(k in text for k in ("学", "课", "读", "study", "培训")):
        return "study"
    if any(k in text for k in ("个人", "家", "生日", "约", "休", "personal", "home")):
        return "personal"
    return "work"


def _event_fields(conn, body, row=None):
    base = dict(row) if row else {
        "title": "", "date": date.today().isoformat(), "start_time": "", "end_time": "",
        "category": "work", "location": "", "note": "", "project_id": None,
    }
    title = str(body.get("title", base["title"]) or "").strip()
    if not title or len(title) > 120:
        raise ApiError(400, "日程标题不能为空且最多 120 字")
    day = check_date(body.get("date", base["date"]))
    start = check_time(body.get("start_time", base["start_time"]), "开始时间")
    end = check_time(body.get("end_time", base["end_time"]), "结束时间")
    if end and not start:
        raise ApiError(400, "请先填写开始时间")
    if start and end and end <= start:
        raise ApiError(400, "结束时间需晚于开始时间")
    category = str(body.get("category", base["category"]) or "work")
    if category not in ("work", "meeting", "personal", "study", "other"):
        raise ApiError(400, "日程分类不合法")
    location = str(body.get("location", base["location"]) or "").strip()[:120]
    note = str(body.get("note", base["note"]) or "").strip()[:1000]
    project_id = optional_id(body.get("project_id", base["project_id"]), "项目")
    require_project(conn, project_id)
    return title, day, start, end, category, location, note, project_id


@api("POST", "/api/events")
def event_create(req):
    conn = get_db()
    try:
        fields = _event_fields(conn, req.body)
        ext_uid = ""
        ext_cal = ""
        if req.body.get("sync_apple"):
            pushed = _run_jxa(JXA_PUSH_SCRIPT, [json.dumps({
                "title": fields[0],
                "date": fields[1],
                "start_time": fields[2],
                "end_time": fields[3],
                "location": fields[5],
                "note": fields[6],
                "calendar": str(req.body.get("apple_calendar") or ""),
            }, ensure_ascii=False)])
            ext_uid = str(pushed.get("uid") or "")
            ext_cal = str(pushed.get("calendar") or "")
        now = now_iso()
        cur = conn.execute(
            "INSERT INTO events (title,date,start_time,end_time,category,location,note,created_at,updated_at,project_id,external_uid,external_calendar) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            (*fields[:7], now, now, fields[7], ext_uid, ext_cal),
        )
        conn.commit()
        return {"item": dict(row_of(conn, "events", cur.lastrowid, "日程"))}
    finally:
        conn.close()


@api("PUT", "/api/events/<int:eid>")
def event_update(req):
    eid = int(req.p("eid"))
    conn = get_db()
    try:
        row = row_of(conn, "events", eid, "日程")
        fields = _event_fields(conn, req.body, row)
        conn.execute(
            "UPDATE events SET title=?,date=?,start_time=?,end_time=?,category=?,location=?,note=?,project_id=?,updated_at=? WHERE id=?",
            (*fields, now_iso(), eid),
        )
        conn.commit()
        return {"item": dict(row_of(conn, "events", eid, "日程"))}
    finally:
        conn.close()


@api("GET", "/api/events")
def event_list(req):
    start = req.q("from").strip()
    end = req.q("to").strip()
    sql = "SELECT * FROM events"
    params = ()
    if start and end:
        sql += " WHERE date>=? AND date<=?"
        params = (check_date(start), check_date(end))
    sql += " ORDER BY date ASC,(start_time='') DESC,start_time ASC,id ASC"
    conn = get_db()
    try:
        return {"items": [dict(row) for row in conn.execute(sql, params).fetchall()]}
    finally:
        conn.close()


@api("DELETE", "/api/events/<int:eid>")
def event_delete(req):
    eid = int(req.p("eid"))
    conn = get_db()
    try:
        row_of(conn, "events", eid, "日程")
        conn.execute("DELETE FROM events WHERE id=?", (eid,))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


@api("POST", "/api/calendar/apple-sync")
def apple_calendar_sync(req):
    today = date.today()
    start = check_date(req.body.get("from")) if req.body.get("from") else (today - timedelta(days=15)).isoformat()
    end = check_date(req.body.get("to")) if req.body.get("to") else (today + timedelta(days=45)).isoformat()
    cal_filter = str(req.body.get("calendar") or "").strip()

    data = _run_jxa(JXA_PULL_SCRIPT, [start, end, cal_filter])
    incoming = data.get("events") or []
    calendars = data.get("calendars") or []

    conn = get_db()
    added = 0
    updated = 0
    try:
        now = now_iso()
        for ev in incoming:
            uid = str(ev.get("uid") or "").strip()
            title = str(ev.get("title") or "").strip()[:120]
            ev_date = str(ev.get("date") or "").strip()
            if not uid or not title or not ev_date:
                continue
            st = str(ev.get("start_time") or "")
            et = str(ev.get("end_time") or "")
            loc = str(ev.get("location") or "")[:120]
            note = str(ev.get("note") or "")[:1000]
            cal_name = str(ev.get("calendar") or "")[:60]
            existing = conn.execute("SELECT * FROM events WHERE external_uid=?", (uid,)).fetchone()
            if existing:
                if (
                    existing["title"] != title
                    or existing["date"] != ev_date
                    or existing["start_time"] != st
                    or existing["end_time"] != et
                    or existing["location"] != loc
                    or existing["note"] != note
                    or existing["external_calendar"] != cal_name
                ):
                    conn.execute(
                        "UPDATE events SET title=?,date=?,start_time=?,end_time=?,location=?,note=?,external_calendar=?,updated_at=? WHERE id=?",
                        (title, ev_date, st, et, loc, note, cal_name, now, existing["id"]),
                    )
                    updated += 1
            else:
                cat = _infer_category(cal_name, title)
                conn.execute(
                    "INSERT INTO events (title,date,start_time,end_time,category,location,note,created_at,updated_at,project_id,external_uid,external_calendar) "
                    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                    (title, ev_date, st, et, cat, loc, note, now, now, None, uid, cal_name),
                )
                added += 1
        conn.commit()
        return {"ok": True, "added": added, "updated": updated, "total": len(incoming), "calendars": calendars}
    finally:
        conn.close()


@api("POST", "/api/calendar/notify")
def calendar_notify(req):
    title = str(req.body.get("title") or "日程提醒").strip()[:80]
    message = str(req.body.get("message") or "").strip()[:200]
    if sys.platform == "darwin":
        safe_title = title.replace("\\", "\\\\").replace('"', '\\"')
        safe_msg = message.replace("\\", "\\\\").replace('"', '\\"')
        script = f'display notification "{safe_msg}" with title "{safe_title}" sound name "Glass"'
        try:
            subprocess.Popen(["osascript", "-e", script], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except OSError:
            pass
    return {"ok": True}
