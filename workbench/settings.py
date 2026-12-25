
from __future__ import annotations
from .api import api
from .common import get_db, get_setting, set_setting

@api("GET", "/api/settings")
def settings_get(req):
    from .db import get_setting
    conn = get_db()
    try:
        return {"user_name": get_setting(conn, "user_name", "Dreamsong"), "theme": get_setting(conn, "theme", "light")}
    finally:
        conn.close()

@api("PUT", "/api/settings")
def settings_put(req):
    from .db import get_setting, set_setting
    conn = get_db()
    try:
        if "user_name" in req.body:
            name = str(req.body.get("user_name") or "").strip()
            if not name or len(name) > 20:
                raise ApiError(400, "昵称需为 1–20 个字")
            set_setting(conn, "user_name", name)
        if "theme" in req.body:
            theme = req.body.get("theme")
            if theme not in ("light", "dark"):
                raise ApiError(400, "主题不合法")
            set_setting(conn, "theme", theme)
        conn.commit()
        return {"user_name": get_setting(conn, "user_name", "Dreamsong"), "theme": get_setting(conn, "theme", "light")}
    finally:
        conn.close()

