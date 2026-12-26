"""Regression tests with temporary storage and no external services."""
import http.client
import json
import sqlite3
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import server
from workbench import ai, backup, claw_tools, db, project_workspace
from workbench.api import ApiError, dispatch_api


def request(method, path, **body):
    return dispatch_api(method, '/api/' + path, {}, body)


def items(path, **params):
    return dispatch_api('GET', '/api/' + path, params, {})['items']


class WorkbenchTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.backups = self.root / 'backups'
        for module, key, value in [
            (db, 'DB_PATH', str(self.root / 'workbench.db')),
            (backup, 'DEFAULT_BACKUP_DIR', str(self.backups)),
            (project_workspace, 'VERSIONS_ROOT', str(self.root / 'versions')),
        ]:
            guard = patch.object(module, key, value)
            guard.start()
            self.addCleanup(guard.stop)
        db.init_db()
        self.today = date.today().isoformat()
        self.tomorrow = (date.today() + timedelta(days=1)).isoformat()

    def test_no_personal_paths_in_seed(self):
        self.assertFalse(any(Path(x['url']).is_absolute() for x in items('links')))

    def test_reject_incomplete_restore(self):
        request('POST', 'projects', name='Keep')
        original = request('GET', 'export')
        for payload in [
            {'data': {'todos': []}},
            dict(original, version=999),
            dict(original, data={**original['data'], 'projects': [{}]}),
            dict(original, data={k: v for k, v in original['data'].items() if k != 'articles'}),
        ]:
            with self.assertRaises(ApiError):
                request('POST', 'import', **payload)
            self.assertEqual(items('projects')[0]['name'], 'Keep')

    def test_import_rollback_and_snapshot(self):
        request('POST', 'todos', content='before')
        payload = request('GET', 'export')
        row = payload['data']['todos'][0]
        row['project_id'] = 123
        with self.assertRaises(ApiError):
            request('POST', 'import', **payload)
        self.assertIsNone(items('todos')[0]['project_id'])
        row.update(project_id=None, content='after')
        request('POST', 'import', **payload)
        self.assertEqual(items('todos')[0]['content'], 'after')
        snap = list(self.backups.glob('workbench-pre-import-*.db'))
        self.assertTrue(snap)
        conn = sqlite3.connect(snap[-1])
        try:
            self.assertEqual(conn.execute('SELECT content FROM todos').fetchone()[0], 'before')
        finally:
            conn.close()

    def test_legacy_restore_invalidates_approvals(self):
        payload = request('GET', 'export')
        payload['version'] = 6
        payload['data'].pop('claw_sessions')
        payload['data'].pop('claw_messages')
        with db.get_db() as conn:
            conn.execute("INSERT INTO claw_sessions (created_at,updated_at) VALUES ('a','a')")
            conn.execute("INSERT INTO claw_approvals (session_id,tool_name,created_at) VALUES (1,'test','a')")
        conn.close()
        request('POST', 'import', **payload)
        conn = db.get_db()
        try:
            self.assertEqual(conn.execute('SELECT COUNT(*) FROM claw_approvals').fetchone()[0], 0)
        finally:
            conn.close()

    def test_large_export_over_http(self):
        for _ in range(4):
            request('POST', 'articles', title='demo', content='文' * 180000)
        class QuietHandler(server.Handler):
            def log_message(self, *args):
                pass
        with server.ThreadingHTTPServer(('127.0.0.1', 0), QuietHandler) as httpd:
            thread = threading.Thread(target=httpd.serve_forever, daemon=True)
            thread.start()
            try:
                client = http.client.HTTPConnection(*httpd.server_address, timeout=10)
                client.request('GET', '/api/export')
                raw = client.getresponse().read()
                self.assertGreater(len(raw), 2_000_000)
                try:
                    client.request('POST', '/api/import', raw, {'Content-Type': 'application/json'})
                except BrokenPipeError:
                    pass
                response = client.getresponse()
                result = json.loads(response.read())
                self.assertEqual(response.status, 200)
                self.assertEqual(result['imported']['articles'], 4)
            finally:
                client.close()
                httpd.shutdown()
                thread.join()

    def test_migration_backups_do_not_evict_daily_backup(self):
        request('PUT', 'backup/auto', keep_days=3)
        self.backups.mkdir(exist_ok=True)
        for n in range(4):
            (self.backups / f'workbench-pre-v8-{n}.db').touch()
            (self.backups / f'workbench-2020-01-0{n+1}.db').touch()
        result = backup.perform_sqlite_backup(force=True)
        self.assertTrue(Path(result['file']).is_file())
        self.assertEqual(len(list(self.backups.glob('*pre*'))), 4)
        self.assertEqual(len(request('GET', 'backup/auto')['files']), 3)

    def test_migration_is_atomic(self):
        with db.get_db() as conn:
            conn.execute('DROP TABLE claw_approvals')
            conn.execute('PRAGMA user_version=7')
        conn.close()
        with patch.object(db, '_add_columns', side_effect=RuntimeError('interrupt')):
            with self.assertRaises(RuntimeError):
                db.init_db()
        conn = db.get_db()
        try:
            self.assertEqual(conn.execute('PRAGMA user_version').fetchone()[0], 7)
            self.assertFalse(db._columns(conn, 'claw_approvals'))
        finally:
            conn.close()
        db.init_db()
        self.assertTrue(list(self.backups.glob('workbench-pre-v*.db')))

    def test_future_database_rejected(self):
        with db.get_db() as conn:
            conn.execute('PRAGMA user_version=999')
        conn.close()
        with self.assertRaises(RuntimeError):
            db.init_db()

    def test_same_named_snapshots_and_corruption(self):
        pid = request('POST', 'projects', name='test', local_path=str(self.root))['item']['id']
        url = f'projects/{pid}/versions'
        with patch.object(project_workspace, 'datetime', wraps=datetime) as clock:
            clock.now.return_value = datetime(2026, 1, 1)
            snaps = []
            for name in ('a', 'b'):
                folder = self.root / name
                folder.mkdir()
                (folder / 'same.txt').write_text(name)
                snaps.append(request('POST', url, rel=name + '/same.txt')['item'])
        first, second = snaps
        self.assertNotEqual(first['stored_path'], second['stored_path'])
        target = self.root / 'a' / 'same.txt'
        target.write_text('draft')
        endpoint = f"{url}/{first['id']}/restore"
        request('POST', endpoint)
        self.assertEqual(target.read_text(), 'a')
        Path(first['stored_path']).write_text('damaged')
        with self.assertRaises(ApiError):
            request('POST', endpoint)
        self.assertEqual(target.read_text(), 'a')

    def test_today_and_upcoming(self):
        request('POST', 'todos', content='unscheduled', due_date='')
        request('POST', 'todos', content='focus', due_date=self.tomorrow, focus_date=self.today)
        request('POST', 'todos', content='today', due_date=self.today)
        overview = request('GET', 'overview')
        self.assertEqual(overview['todos'], items('todos', scope='today'))
        self.assertEqual([x['content'] for x in items('todos', scope='upcoming')], ['focus'])
        self.assertEqual(len(items('todos', scope='all', **{'from': self.today, 'to': self.today})), 1)

    def test_long_capture(self):
        text = '文' * 2000
        nid = request('POST', 'quick-notes', content=text)['item']['id']
        url = f'quick-notes/{nid}/convert'
        task = request('POST', url, to='todo')['item']
        self.assertLessEqual(len(task['content']), 500)
        self.assertEqual(task['note'], text)
        self.assertEqual(items('quick-notes', view='processed')[0]['content'], text)
        self.assertTrue(request('PUT', f"todos/{task['id']}", done=True)['item']['done'])
        with self.assertRaises(ApiError):
            request('POST', url, to='todo')

    def test_legacy_long_task_can_be_completed(self):
        tid = request('POST', 'todos', content='short')['item']['id']
        with db.get_db() as conn:
            conn.execute('UPDATE todos SET content=?', ('a' * 501,))
        conn.close()
        self.assertTrue(request('PUT', f'todos/{tid}', done=True)['item']['done'])

    def test_focus_limit_across_entrypoints(self):
        for n in range(3):
            request('POST', 'todos', content=str(n), focus_date=self.today)
        with self.assertRaises(ApiError):
            claw_tools.execute_tool('create_task', dict(content='four', focus_today=True))

    def test_simultaneous_focus_updates(self):
        def create(n):
            try:
                request('POST', 'todos', content=str(n), focus_date=self.today)
                return True
            except ApiError:
                return False
        with ThreadPoolExecutor(max_workers=8) as pool:
            self.assertEqual(sum(pool.map(create, range(12))), 3)

    def test_ai_and_claw_task_writes(self):
        with patch.object(ai, '_chat_completion', return_value='{"target":"todo","title":"test"}'):
            item = request('POST', 'ai/quick-capture', content='test')
        claw_tools.execute_tool('update_task', dict(task_id=item['id'], status='done'))
        self.assertTrue(items('todos', scope='done')[0]['completed_at'])
        with self.assertRaises(ApiError):
            claw_tools.execute_tool('create_task', dict(content='invalid', project_id=123456))

    def test_focus_retry_and_local_date(self):
        start = datetime.combine(date.today(), datetime.min.time()).astimezone()
        # Represent the same instant with a different calendar day.
        offset = -12 if start.utcoffset() >= timedelta() else 14
        moment = start.astimezone(timezone(timedelta(hours=offset)))
        if moment.date() == date.today():
            moment = (start + timedelta(hours=22)).astimezone(timezone(timedelta(hours=14)))
        data = dict(started_at=moment.isoformat(), ended_at=(moment+timedelta(minutes=25)).isoformat(),
                    minutes=25, session_key='once')
        for _ in range(2):
            request('POST', 'focus', **data)
        stats = request('GET', 'overview')['stats']
        self.assertEqual(stats['focus_today_minutes'], 25)
        self.assertEqual(request('GET', 'stats')['totals']['focus_minutes'], 25)
        self.assertEqual(len(request('GET', 'export')['data']['focus_sessions']), 1)

    def test_file_edit_conflict(self):
        target = self.root / 'test.md'
        target.write_text('old')
        mid = request('POST', 'kb/mounts', root_path=str(self.root))['item']['id']
        args = dict(mount_id=mid, rel=target.name)
        file = dispatch_api('GET', '/api/kb/fs/read', args, {})
        target.write_text('outside')
        with self.assertRaises(ApiError) as failure:
            request('PUT', 'kb/fs/write', **args, revision=file.get('revision'), content='mine')
        self.assertEqual(failure.exception.status, 409)
        self.assertEqual(target.read_text(), 'outside')
        latest = dispatch_api('GET', '/api/kb/fs/read', args, {})
        request('PUT', 'kb/fs/write', **args, revision=latest['revision'], content='new')
        self.assertEqual(target.read_text(), 'new')

    def test_project_list_query_count(self):
        for i in range(5):
            pid = request('POST', 'projects', name=str(i))['item']['id']
            request('POST', 'todos', content='item', project_id=pid)
        queries = []
        conn = db.get_db()
        conn.set_trace_callback(queries.append)
        with patch('workbench.projects.get_db', return_value=conn):
            rows = items('projects')
        self.assertEqual([r['task_open'] for r in rows], [1]*5)
        self.assertLessEqual(len(queries), 6)

    def test_old_focus_session_local_day(self):
        early = datetime.combine(date.today(), datetime.min.time()).astimezone()
        hour = 0 if early.utcoffset() >= timedelta() else 22
        offset = -12 if hour == 0 else 14
        stamp = (early+timedelta(hours=hour)).astimezone(timezone(timedelta(hours=offset))).isoformat()
        with db.get_db() as conn:
            conn.execute("INSERT INTO focus_sessions (started_at,ended_at,minutes,created_at) VALUES (?, ?, 15, ?)",
                         (stamp, stamp, stamp))
        conn.close()
        self.assertEqual(request('GET','overview')['stats']['focus_today_minutes'], 15)

    def test_settings_invalid_theme_is_validation_error(self):
        with self.assertRaises(ApiError) as failure:
            request('PUT', 'settings', theme='invalid')
        self.assertEqual(failure.exception.status, 400)

    def test_approval_requires_boolean_and_is_consumed_once(self):
        from workbench.claw_agent import stream_claw_approval
        with db.get_db() as conn:
            conn.execute("INSERT INTO claw_sessions (created_at,updated_at) VALUES ('a','a')")
            conn.execute("INSERT INTO claw_approvals (session_id,tool_name,created_at) VALUES (1,'test','a')")
        conn.close()
        with self.assertRaises(ApiError):
            next(stream_claw_approval({'approval_id':1, 'approved':'false'}))
        def approve(_):
            try:
                # Stop at the first event, before invoking any tool or model.
                return next(stream_claw_approval({'approval_id':1, 'approved':True}))['type']
            except ApiError:
                return 'already processed'
        with ThreadPoolExecutor(max_workers=6) as pool:
            self.assertEqual(list(pool.map(approve, range(6))).count('tool_start'), 1)

    def test_archive_unique(self):
        folder = self.root / 'demo'
        folder.mkdir()
        (folder / 'readme.txt').write_text('v1')
        pid = request('POST', 'projects', name='test', local_path=str(folder))['item']['id']
        with patch.object(project_workspace, 'datetime', wraps=datetime) as clock:
            clock.now.return_value = datetime(2026,1,1)
            files = [request('POST', f'projects/{pid}/archive')['item']['stored_path'] for _ in range(2)]
        self.assertNotEqual(*files)
