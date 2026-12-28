from __future__ import annotations

import os
import sqlite3
from datetime import date, datetime

APP_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.abspath(os.environ.get("WORKBENCH_DATA_DIR") or os.path.join(APP_DIR, "data"))
DB_PATH = os.path.abspath(os.environ.get("WORKBENCH_DB") or os.path.join(DATA_DIR, "workbench.db"))
SCHEMA_VERSION = 10

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS kb_folders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  parent_id INTEGER REFERENCES kb_folders(id) ON DELETE SET NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS kb_mounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '工作',
  color TEXT NOT NULL DEFAULT '#2d725f',
  status TEXT NOT NULL DEFAULT 'active',
  target_date TEXT NOT NULL DEFAULT '',
  progress INTEGER NOT NULL DEFAULT 0,
  next_action TEXT NOT NULL DEFAULT '',
  local_path TEXT NOT NULL DEFAULT '',
  preferred_app TEXT NOT NULL DEFAULT 'finder',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  pinned INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(project_id, rel_path)
);
CREATE TABLE IF NOT EXISTS file_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL,
  version_tag TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  file_size INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL DEFAULT '',
  stored_path TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS milestones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  due_date TEXT NOT NULL DEFAULT '',
  done INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE TABLE IF NOT EXISTS todos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  content TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'medium',
  due_date TEXT NOT NULL DEFAULT '',
  done INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  completed_at TEXT,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'todo',
  note TEXT NOT NULL DEFAULT '',
  estimate_minutes INTEGER NOT NULL DEFAULT 0,
  focus_date TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS quick_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL,
  processed_at TEXT,
  converted_type TEXT NOT NULL DEFAULT '',
  converted_id INTEGER
);
CREATE TABLE IF NOT EXISTS links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  group_name TEXT NOT NULL DEFAULT '常用',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '',
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  folder_id INTEGER REFERENCES kb_folders(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS research_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  url TEXT NOT NULL,
  options_json TEXT NOT NULL,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  hours INTEGER NOT NULL DEFAULT 0,
  next_run TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued',
  detail TEXT NOT NULL DEFAULT '',
  token TEXT NOT NULL DEFAULT '',
  seen_json TEXT NOT NULL DEFAULT '[]',
  added INTEGER NOT NULL DEFAULT 0,
  report_id INTEGER REFERENCES articles(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS habits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  emoji TEXT NOT NULL DEFAULT '✅',
  weekly_target INTEGER NOT NULL DEFAULT 7,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS habit_checks (
  habit_id INTEGER NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  PRIMARY KEY (habit_id, day)
);
CREATE TABLE IF NOT EXISTS week_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  week_key TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'todo',
  progress INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  date TEXT NOT NULL,
  start_time TEXT NOT NULL DEFAULT '',
  end_time TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'work',
  location TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  external_uid TEXT NOT NULL DEFAULT '',
  external_calendar TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS goals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '成长',
  target_date TEXT NOT NULL DEFAULT '',
  progress INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS focus_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_key TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  minutes INTEGER NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  task_id INTEGER REFERENCES todos(id) ON DELETE SET NULL,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS week_reviews (
  week_key TEXT PRIMARY KEY,
  wins TEXT NOT NULL DEFAULT '',
  improvements TEXT NOT NULL DEFAULT '',
  next_focus TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS claw_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL DEFAULT '新对话',
  kind TEXT NOT NULL DEFAULT 'chat',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS claw_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES claw_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  steps_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS claw_approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES claw_sessions(id) ON DELETE CASCADE,
  tool_name TEXT NOT NULL,
  tool_label TEXT NOT NULL DEFAULT '',
  args_json TEXT NOT NULL DEFAULT '{}',
  risk_note TEXT NOT NULL DEFAULT '',
  state_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  resolved_at TEXT NOT NULL DEFAULT ''
);
"""

SEED_LINKS = [
    ("腾讯文档", "https://docs.qq.com", "在线协作文档", "常用网站"),
    ("GitHub", "https://github.com", "代码托管与开源项目", "常用网站"),
    ("WorkBuddy 文档", "https://www.workbuddy.cn/docs/workbuddy/Overview", "使用手册与帮助", "常用网站"),
    ("东方财富行情", "https://quote.eastmoney.com", "A 股行情与板块数据", "常用网站"),
]


def now_iso() -> str:
    return datetime.now().isoformat(timespec="seconds")


def get_db() -> sqlite3.Connection:
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def get_setting(conn: sqlite3.Connection, key: str, default: str = "") -> str:
    row = conn.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
    return row["value"] if row else default


def set_setting(conn: sqlite3.Connection, key: str, value: str) -> None:
    conn.execute(
        "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (key, value),
    )


def _columns(conn: sqlite3.Connection, table: str) -> set[str]:
    return {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}


def _add_columns(conn: sqlite3.Connection, table: str, definitions: dict[str, str]) -> None:
    existing = _columns(conn, table)
    for name, definition in definitions.items():
        if name not in existing:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {definition}")


def snapshot_database(label: str) -> str:
    """Copy the last committed state, even while another connection holds a write reservation."""
    backup_dir = os.path.join(os.path.dirname(DB_PATH), "backups")
    os.makedirs(backup_dir, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    path = os.path.join(backup_dir, f"workbench-pre-{label}-{stamp}.db")
    source = sqlite3.connect(DB_PATH)
    try:
        target = sqlite3.connect(path)
        try:
            source.backup(target)
        finally:
            target.close()
    finally:
        source.close()
    return path


def _backup_if_needed() -> None:
    if not os.path.exists(DB_PATH) or os.path.getsize(DB_PATH) == 0:
        return
    source = sqlite3.connect(DB_PATH)
    try:
        version = source.execute("PRAGMA user_version").fetchone()[0]
    finally:
        source.close()
    if version > SCHEMA_VERSION:
        raise RuntimeError("数据库由更高版本的知行台创建，请先升级应用")
    if version < SCHEMA_VERSION:
        snapshot_database(f"v{SCHEMA_VERSION}")


def _execute_schema(conn, script):
    # executescript() would commit the pending migration before running DDL.
    statement = ""
    for line in script.splitlines(keepends=True):
        statement += line
        if sqlite3.complete_statement(statement):
            conn.execute(statement)
            statement = ""
    if statement.strip():
        raise ValueError("不完整的迁移语句")


def init_db() -> None:
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    _backup_if_needed()
    conn = get_db()
    try:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("BEGIN IMMEDIATE")
        _execute_schema(conn, SCHEMA)
        _add_columns(conn, "todos", {
            "project_id": "INTEGER REFERENCES projects(id) ON DELETE SET NULL",
            "status": "TEXT NOT NULL DEFAULT 'todo'",
            "note": "TEXT NOT NULL DEFAULT ''",
            "estimate_minutes": "INTEGER NOT NULL DEFAULT 0",
            "focus_date": "TEXT NOT NULL DEFAULT ''",
            "sort_order": "INTEGER NOT NULL DEFAULT 0",
            "updated_at": "TEXT NOT NULL DEFAULT ''",
        })
        _add_columns(conn, "quick_notes", {
            "processed_at": "TEXT",
            "converted_type": "TEXT NOT NULL DEFAULT ''",
            "converted_id": "INTEGER",
        })
        for table in ("articles", "links", "events"):
            _add_columns(conn, table, {
                "project_id": "INTEGER REFERENCES projects(id) ON DELETE SET NULL",
            })
        _add_columns(conn, "articles", {
            "folder_id": "INTEGER REFERENCES kb_folders(id) ON DELETE SET NULL",
        })
        _add_columns(conn, "events", {
            "external_uid": "TEXT NOT NULL DEFAULT ''",
            "external_calendar": "TEXT NOT NULL DEFAULT ''",
        })
        _add_columns(conn, "projects", {
            "local_path": "TEXT NOT NULL DEFAULT ''",
            "preferred_app": "TEXT NOT NULL DEFAULT 'finder'",
        })
        _add_columns(conn, "focus_sessions", {
            "session_key": "TEXT",
            "task_id": "INTEGER REFERENCES todos(id) ON DELETE SET NULL",
            "project_id": "INTEGER REFERENCES projects(id) ON DELETE SET NULL",
        })
        conn.execute("UPDATE todos SET status='done' WHERE done=1 AND status='todo'")
        conn.execute("UPDATE todos SET updated_at=created_at WHERE updated_at=''")
        _execute_schema(conn, """
        CREATE INDEX IF NOT EXISTS idx_week_items_week ON week_items(week_key);
        CREATE INDEX IF NOT EXISTS idx_todos_due ON todos(due_date);
        CREATE INDEX IF NOT EXISTS idx_todos_project ON todos(project_id);
        CREATE INDEX IF NOT EXISTS idx_todos_focus ON todos(focus_date);
        CREATE INDEX IF NOT EXISTS idx_todos_status ON todos(status);
        CREATE INDEX IF NOT EXISTS idx_events_date ON events(date);
        CREATE INDEX IF NOT EXISTS idx_events_ext_uid ON events(external_uid);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_focus_session_key ON focus_sessions(session_key);
        CREATE INDEX IF NOT EXISTS idx_focus_started ON focus_sessions(started_at);
        CREATE INDEX IF NOT EXISTS idx_milestones_project ON milestones(project_id);
        CREATE INDEX IF NOT EXISTS idx_articles_project ON articles(project_id);
        CREATE INDEX IF NOT EXISTS idx_articles_folder ON articles(folder_id);
        CREATE INDEX IF NOT EXISTS idx_kb_folders_parent ON kb_folders(parent_id);
        CREATE INDEX IF NOT EXISTS idx_links_project ON links(project_id);
        CREATE INDEX IF NOT EXISTS idx_events_project ON events(project_id);
        CREATE INDEX IF NOT EXISTS idx_focus_project ON focus_sessions(project_id);
        CREATE INDEX IF NOT EXISTS idx_project_files_project ON project_files(project_id);
        CREATE INDEX IF NOT EXISTS idx_file_versions_project ON file_versions(project_id, rel_path);
        CREATE INDEX IF NOT EXISTS idx_claw_messages_session ON claw_messages(session_id, id);
        CREATE INDEX IF NOT EXISTS idx_claw_approvals_session ON claw_approvals(session_id, status);
        """)
        seeded = conn.execute("SELECT value FROM meta WHERE key='links_seeded'").fetchone()
        if seeded is None:
            for index, (name, url, description, group) in enumerate(SEED_LINKS):
                conn.execute(
                    "INSERT INTO links (name,url,description,group_name,sort_order,created_at) VALUES (?,?,?,?,?,?)",
                    (name, url, description, group, index, now_iso()),
                )
            conn.execute("INSERT INTO meta (key,value) VALUES ('links_seeded','1')")
        conn.execute("INSERT OR IGNORE INTO meta (key,value) VALUES ('user_name','Dreamsong')")
        conn.execute("INSERT OR IGNORE INTO meta (key,value) VALUES ('theme','light')")
        conn.execute(f"PRAGMA user_version={SCHEMA_VERSION}")
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def week_key_for(day: date) -> str:
    year, week, _ = day.isocalendar()
    return f"{year}-W{week:02d}"
