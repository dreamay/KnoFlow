import http.client
import json
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import server
from workbench import db, project_workspace
from workbench.api import ApiError, dispatch_api


class TemporaryWorkbench(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        for module, key, path in [
            (db, 'DB_PATH', self.root / 'workbench.db'),
            (db, 'DATA_DIR', self.root),
            (project_workspace, 'VERSIONS_ROOT', self.root / 'file_versions'),
        ]:
            guard = patch.object(module, key, str(path))
            guard.start()
            self.addCleanup(guard.stop)
        db.init_db()

    def start(self):
        # Simulate a LAN peer at the server boundary, still bind exclusively to loopback.
        class Handler(server.Handler):
            remote = False

            def handle(self):
                if self.remote:
                    self.client_address = ('192.0.2.1', 12345)
                super().handle()

            def log_message(self, *args):
                pass

        self.handler = Handler
        self.httpd = server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=self.httpd.serve_forever, args=(0.02,), daemon=True)
        thread.start()
        self.addCleanup(self.httpd.server_close)
        self.addCleanup(self.httpd.shutdown)

    def call(self, method, path, body=None, **headers):
        c = http.client.HTTPConnection(*self.httpd.server_address, timeout=5)
        try:
            if body is not None:
                headers['Content-Type'] = 'application/json'
            c.request(method, '/api/' + path, json.dumps(body) if body is not None else None, headers)
            response = c.getresponse()
            return response.status, json.loads(response.read())
        finally:
            c.close()


class PlatformTests(TemporaryWorkbench):
    def test_local_request_boundary(self):
        self.start()
        self.assertEqual(self.call('GET','overview')[0], 200)
        self.assertEqual(self.call('POST','todos',{'content':'sample'},Origin='https://example.org')[0],403)
        self.assertEqual(self.call('GET','overview',Host='example.org')[0],403)
        self.assertEqual(self.call('POST','todos',[])[0],400)
        self.assertEqual(self.call('GET','overview')[1]['todos'], [])

    def test_pairing_revocation_and_scope(self):
        self.start()
        self.call('POST','todos',{'content':'today', 'note':'not shared'})
        status, ticket = self.call('POST','access/code',{})
        self.assertEqual(status,200)
        self.handler.remote = True
        self.assertEqual(self.call('GET','companion')[0],401)
        status, auth = self.call('POST','access/pair',dict(code=ticket['code'],name='phone'))
        self.assertEqual(status,200)
        self.assertEqual(self.call('POST','access/pair',dict(code=ticket['code']))[0],403)
        headers = dict(Authorization='Bearer ' + auth['token'])
        for method, path in [('GET','export'), ('GET','projects'), ('POST','claw/stream'),
                             ('POST','access/code'), ('GET','access/log'), ('POST','backup/bundle')]:
            self.assertEqual(self.call(method,path,{},**headers)[0],403)
        today = self.call('GET','companion',**headers)[1]
        self.assertNotIn('not shared',json.dumps(today))
        tid = today['tasks'][0]['id']
        self.assertEqual(self.call('PUT',f'companion/tasks/{tid}',{'done':True},**headers)[0],200)
        self.assertEqual(self.call('POST','companion/capture',{'content':'idea'},**headers)[0],200)
        self.handler.remote = False
        devices = self.call('GET','access/devices')[1]['items']
        self.assertEqual(devices[0]['name'],'phone')
        self.assertNotIn(auth['token'],json.dumps(devices))
        self.assertEqual(self.call('DELETE','access/devices/'+str(devices[0]['id']))[0],200)
        self.handler.remote = True
        self.assertEqual(self.call('GET','companion',**headers)[0],401)

    def test_metadata_only_log(self):
        self.start()
        self.call('POST','quick-notes',dict(content='private_text'))
        self.call('GET','todos?q=private_query')
        status, log = self.call('GET','access/log')
        self.assertEqual(status,200)
        self.assertIn('quick-notes',json.dumps(log))
        self.assertNotIn('private_',json.dumps(log))

    def test_portable_bundle(self):
        from workbench.bundle import create_bundle, restore_bundle
        claw = self.root / 'claw'
        (claw / 'skills').mkdir(parents=True)
        (claw / 'skills' / 'plan.md').write_text('example')
        (claw / 'MEMORY.md').write_text('remember')
        (self.root / 'draft.txt').write_text('v1')
        project = dispatch_api('POST','/api/projects',{},dict(name='demo',local_path=str(self.root)))['item']
        dispatch_api('POST',f"/api/projects/{project['id']}/versions",{},dict(rel='draft.txt'))
        dest = self.root / 'restored'
        archive = create_bundle()
        (claw / 'MEMORY.md').write_text('later')
        restore_bundle(archive,dest)
        self.assertEqual((dest/'claw/MEMORY.md').read_text(),'remember')
        self.assertEqual((dest/'claw/skills/plan.md').read_text(),'example')
        self.assertFalse((dest/'draft.txt').exists())
        conn = sqlite3.connect(dest/'workbench.db')
        try:
            saved = Path(conn.execute('SELECT stored_path FROM file_versions').fetchone()[0])
            self.assertIn(dest, saved.parents)
            self.assertEqual(saved.read_text(),'v1')
            self.assertFalse(conn.execute('PRAGMA foreign_key_check').fetchall())
        finally:
            conn.close()
        with self.assertRaises(ApiError):
            restore_bundle(archive,dest)

    def test_invalid_archive_never_published(self):
        from workbench.bundle import create_bundle, restore_bundle
        archive = create_bundle()
        dest = self.root/'new'
        damaged = self.root/'bad.zip'
        with ZipFile(archive) as src, ZipFile(damaged,'w') as out:
            for name in src.namelist():
                out.writestr(name,b'bad' if name=='workbench.db' else src.read(name))
        with self.assertRaises(ApiError):
            restore_bundle(damaged,dest)
        self.assertFalse(dest.exists())

    def test_note_summary_and_detail(self):
        article = dispatch_api('POST','/api/articles',{},dict(title='demo',content='large body'))['item']
        listing = dispatch_api('GET','/api/articles',dict(summary='1'),{})['items']
        self.assertNotIn('content',listing[0])
        self.assertEqual(dispatch_api('GET',f"/api/articles/{article['id']}",{}, {})['item'],article)
        result = dispatch_api('GET','/api/search',dict(q='large',local='0'),{})
        self.assertNotIn('content',result['articles'][0])

    def test_local_search_reuses_only_unchanged_files(self):
        folder = self.root/'mount'
        folder.mkdir()
        doc = folder/'memo.md'
        doc.write_text('alpha bravo')
        dispatch_api('POST','/api/kb/mounts',{},dict(path=str(folder)))
        def search(query):
            return dispatch_api('GET','/api/kb/fs/search',dict(q=query),{})['items']
        self.assertEqual(len(search('alpha')),1)
        with patch('builtins.open', side_effect=AssertionError('re-read unchanged file')):
            self.assertEqual(len(search('bravo')),1)
        doc.write_text('charlie')
        self.assertFalse(search('alpha'))
        self.assertEqual(len(search('charlie')),1)
        doc.unlink()
        self.assertFalse(search('charlie'))

    def test_pairing_lifetime_and_attempt_limit(self):
        from workbench.access import Access, CODE_SECONDS, SESSION_SECONDS
        access = Access()
        with patch('workbench.access.monotonic', return_value=0):
            code = access.issue()
            for _ in range(5):
                with self.assertRaises(ApiError):
                    access.pair({'code': 'invalid'})
            with self.assertRaises(ApiError):
                access.pair(code)
            old = access.issue()
        with patch('workbench.access.monotonic', return_value=CODE_SECONDS):
            with self.assertRaises(ApiError):
                access.pair(old)
            auth = access.pair(access.issue())
            headers = {'Authorization': 'Bearer ' + auth['token']}
            access.authorize('GET', '/api/companion', headers, True)
        with patch('workbench.access.monotonic', return_value=CODE_SECONDS + SESSION_SECONDS):
            with self.assertRaises(ApiError):
                access.authorize('GET', '/api/companion', headers, True)

    def test_browser_logout_and_future_task_scope(self):
        self.start()
        self.assertEqual(self.call('GET', 'companion')[0], 401)
        task = self.call('POST', 'todos', {'content': 'later', 'due_date': '2099-12-31'})[1]['item']
        ticket = self.call('POST', 'access/code', {})[1]
        self.handler.remote = True
        auth = self.call('POST', 'access/pair', ticket)[1]
        headers = {'Authorization': 'Bearer ' + auth['token']}
        path = f"companion/tasks/{task['id']}"
        self.assertEqual(self.call('PUT', path, {'done': True}, **headers)[0], 404)
        self.assertEqual(self.call('POST', 'companion/logout', {}, **headers)[0], 200)
        self.assertEqual(self.call('GET', 'companion', **headers)[0], 401)
        self.handler.remote = False
        self.assertFalse(self.call('GET', 'access/devices')[1]['items'])

    def test_backup_does_not_publish_a_corrupt_version(self):
        from workbench.bundle import create_bundle
        (self.root / 'draft.md').write_text('original')
        project = dispatch_api('POST', '/api/projects', {}, dict(name='demo', local_path=str(self.root)))['item']
        path = f"/api/projects/{project['id']}/versions"
        version = dispatch_api('POST', path, {}, dict(rel='draft.md'))['item']
        Path(version['stored_path']).write_text('unexpected revision')
        with self.assertRaises(ApiError):
            create_bundle()
        self.assertFalse(list((self.root / 'backups').glob('*.zip')))

    def test_two_tabs_cannot_overwrite_or_delete_a_newer_note(self):
        self.start()
        with patch('workbench.knowledge.now_iso', return_value='2026-05-01T12:00:00'):
            _, created = self.call('POST', 'articles', {'title': 'A', 'content': 'initial'})
            path = f"articles/{created['item']['id']}"
            first = self.call('GET', path)[1]['item']
            second = self.call('GET', path)[1]['item']
            self.assertEqual(first, created['item'])
            status, updated = self.call('PUT', path, {'content': 'edited', 'revision': first['revision']})
            self.assertEqual(status, 200)
            self.assertNotEqual(first['revision'], updated['item']['revision'])
            self.assertEqual(self.call('PUT', path, {'content': 'stale', 'revision': second['revision']})[0], 409)
            self.assertEqual(self.call('DELETE', path + '?revision=' + second['revision'])[0], 409)
            self.assertEqual(self.call('GET', path)[1]['item']['content'], 'edited')
            self.assertEqual(self.call('DELETE', path + '?revision=' + updated['item']['revision'])[0], 200)
            self.assertEqual(self.call('GET', path)[0], 404)

    def test_inbox_pending_count_ignores_filter_and_search(self):
        self.start()
        nid = self.call('POST', 'quick-notes', {'content': 'sample'})[1]['item']['id']
        self.call('POST', 'quick-notes', {'content': 'other'})
        self.call('POST', f'quick-notes/{nid}/convert', {'to': 'article'})
        result = self.call('GET', 'quick-notes?view=processed&q=absent')[1]
        self.assertEqual(result['items'], [])
        self.assertEqual(result['pending_count'], 1)
