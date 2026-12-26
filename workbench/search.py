
from __future__ import annotations
from .api import api
from .common import get_db, like_pattern
from .knowledge import search_local_kb

@api("GET", "/api/search")
def global_search(req):
    query = req.q("q").strip()
    result = {
        "todos": [], "articles": [], "local_files": [], "sparks": [],
        "links": [], "events": [], "goals": [], "week_items": [],
        "projects": [], "milestones": [],
    }
    if not query:
        return result
    like = like_pattern(query)
    conn = get_db()
    try:
        definitions = {
            "todos": ("SELECT * FROM todos WHERE content LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\' ORDER BY done ASC,id DESC LIMIT 5", 2),
            "articles": ("SELECT id,title,updated_at FROM articles WHERE title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\' ORDER BY pinned DESC,updated_at DESC LIMIT 5", 3),
            "sparks": ("SELECT * FROM quick_notes WHERE content LIKE ? ESCAPE '\\' ORDER BY id DESC LIMIT 5", 1),
            "links": ("SELECT * FROM links WHERE name LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR url LIKE ? ESCAPE '\\' ORDER BY sort_order ASC,id ASC LIMIT 7", 3),
            "events": ("SELECT * FROM events WHERE title LIKE ? ESCAPE '\\' OR location LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\' ORDER BY date DESC,start_time ASC LIMIT 5", 3),
            "goals": ("SELECT * FROM goals WHERE title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR category LIKE ? ESCAPE '\\' ORDER BY id DESC LIMIT 5", 3),
            "week_items": ("SELECT * FROM week_items WHERE title LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\' ORDER BY id DESC LIMIT 5", 2),
            "projects": ("SELECT * FROM projects WHERE name LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR next_action LIKE ? ESCAPE '\\' ORDER BY updated_at DESC LIMIT 5", 3),
            "milestones": ("SELECT * FROM milestones WHERE title LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\' ORDER BY id DESC LIMIT 5", 2),
        }
        for kind, (sql, count) in definitions.items():
            result[kind] = [dict(row) for row in conn.execute(sql, (like,) * count).fetchall()]
        if req.q("local") != "0":
            result["local_files"] = search_local_kb(conn, query, limit=6)
        return result
    finally:
        conn.close()

