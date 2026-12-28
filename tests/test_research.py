from datetime import date
from unittest.mock import patch

from test_platform import TemporaryWorkbench

from workbench import db
from workbench.api import ApiError, dispatch_api

SITE = 'https://example.org/'
HOME = """<nav>menu</nav><a href="a?utm_medium=x#top">A</a><a href="/a">A</a>
<a href="https://outside.example.org/">other</a><a href="/deny">deny</a>
<a href="b">copy</a><a href="old">old</a><a href="news">new</a>"""


def sample(url, **kwargs):
    if url.endswith('/robots.txt'):
        return url, b'User-agent: *\nDisallow: /deny\n', 'text/plain', 'utf-8'
    kwargs['before_request'](url)
    day = '2001-01-01' if url.endswith('old') else date.today().isoformat()
    text = 'news content' if url.endswith('news') else 'shared text'
    html = (
        HOME
        if url == SITE
        else f'<title>Story</title><meta property="article:published_time" content="{day}T12:00:00Z"><article>{text}</article>'
    )
    return url, html.encode(), 'text/html', 'utf-8'


class ResearchTests(TemporaryWorkbench):
    def test_migration_preserves_v9_notes(self):
        dispatch_api('POST', '/api/articles', {}, dict(title='kept'))
        with db.get_db() as conn:
            conn.execute('DROP TABLE research_jobs')
            conn.execute('PRAGMA user_version=9')
        conn.close()
        db.init_db()
        self.assertTrue(list((self.root / 'backups').glob('workbench-pre-v10-*.db')))
        self.assertEqual(len(dispatch_api('GET', '/api/articles', {}, {})['items']), 1)

    def test_http_scope_dedup_and_incremental(self):
        from workbench.research import run_next

        self.start()
        self.assertEqual(self.call('POST', 'research', dict(url=SITE, limit=99))[0], 400)
        self.assertEqual(self.call('POST', 'research', dict(url='http://localhost/'))[0], 400)
        result = self.call(
            'POST', 'research', dict(url=SITE, limit=8, days=7, hours=24, depth=1, archive=True)
        )[1]
        job = result['item']['id']
        with (
            patch('workbench.site_crawl.fetch_page', side_effect=sample) as fetch,
            patch('workbench.site_crawl.time.sleep'),
        ):
            self.assertTrue(run_next())
            urls = [c.args[0] for c in fetch.call_args_list]
            self.assertEqual(
                urls, [SITE + 'robots.txt', SITE, SITE + 'a', SITE + 'b', SITE + 'old', SITE + 'news']
            )
            record = self.call('GET', 'research')[1]['items'][0]
            self.assertEqual(record['status'], 'done')
            self.assertEqual(record['added'], 2)
            self.assertTrue(record['next_run'])
            notes = self.call('GET', 'articles')[1]['items']
            self.assertEqual(len(notes), 3)
            self.assertIn(SITE + 'news', next(x['content'] for x in notes if x['id'] == record['report_id']))
            self.assertEqual(self.call('POST', f'research/{job}/run', {})[0], 200)
            self.assertTrue(run_next())
            self.assertEqual(len(self.call('GET', 'articles')[1]['items']), 3)
            self.assertEqual(self.call('GET', 'research')[1]['items'][0]['added'], 0)
        self.handler.remote = True
        self.assertEqual(self.call('GET', 'research')[0], 403)

    def test_cancel_does_not_publish_or_reschedule(self):
        from workbench.research import run_next

        self.start()
        job = self.call('POST', 'research', dict(url=SITE, hours=6))[1]['item']['id']

        def cancel(url, **kwargs):
            self.call('POST', f'research/{job}/stop', {})
            return sample(url, **kwargs)

        with patch('workbench.site_crawl.fetch_page', side_effect=cancel):
            run_next()
        self.assertEqual(self.call('GET', 'articles')[1]['items'], [])
        result = self.call('GET', 'research')[1]['items'][0]
        self.assertEqual(result['status'], 'paused')
        self.assertFalse(result['next_run'])

    def test_robots_and_redirect_boundary(self):
        from workbench.site_crawl import Rules

        rules = Rules('User-agent: *\nDisallow: /private*\nAllow: /private/info$\nCrawl-delay: 4')
        self.assertFalse(rules.allows(SITE + 'private/doc'))
        self.assertTrue(rules.allows(SITE + 'private/info'))
        self.assertEqual(rules.delay, 4)
        from workbench.web_reader import fetch_page

        with (
            patch('workbench.web_reader._resolve', return_value=['93.184.216.34']),
            patch(
                'workbench.web_reader._request', return_value=(302, {'Location': 'https://outside.org/'}, b'')
            ) as request,
        ):
            with self.assertRaises(ApiError):
                fetch_page(SITE, origin='https://example.org')
            self.assertEqual(request.call_count, 1)

    def test_claw_job_requires_approval(self):
        from workbench.claw_tools import TOOL_META, execute_tool

        self.assertEqual(TOOL_META['research_site']['level'], 'L2')
        item = execute_tool('research_site', dict(url=SITE, hours=24))
        self.assertTrue(item['job_id'])
        job = dispatch_api('GET', '/api/research', {}, {})['items'][0]
        self.assertEqual(job['hours'], 0)

    def test_timed_retry_ai_and_project_link(self):
        from workbench.research import create_job, jobs, run_next

        project = dispatch_api('POST', '/api/projects', {}, {'name': 'demo'})['item']
        create_job(
            dict(
                url=SITE,
                keyword='news content',
                project_id=project['id'],
                hours=6,
                ai=True,
                archive=False,
                topic='what changed?',
            )
        )
        with patch('workbench.site_crawl.fetch_page', side_effect=ApiError(502, 'unavailable')):
            self.assertTrue(run_next())
            self.assertFalse(run_next())
        record = jobs(None)['items'][0]
        self.assertEqual(record['status'], 'failed')
        self.assertTrue(record['next_run'])
        with db.get_db() as conn:
            conn.execute("UPDATE research_jobs SET next_run='2000-01-01'")
        conn.close()
        with (
            patch('workbench.site_crawl.fetch_page', side_effect=sample),
            patch('workbench.site_crawl.time.sleep'),
            patch('workbench.research._load_config', return_value={'configured': True}),
            patch('workbench.research._chat_completion', return_value='分析 [1]') as chat,
        ):
            self.assertTrue(run_next())
            self.assertFalse(run_next())
        messages = chat.call_args.args[1]
        self.assertEqual(len(messages), 2)
        self.assertIn('news content', messages[1]['content'])
        self.assertNotIn('shared text', messages[1]['content'])
        self.assertNotIn('demo', messages[1]['content'])
        notes = dispatch_api('GET', '/api/articles', {}, {})['items']
        self.assertEqual(len(notes), 1)
        self.assertEqual(notes[0]['project_id'], project['id'])
        self.assertIn('分析 [1]', notes[0]['content'])
        self.assertNotIn('seen_json', jobs(None)['items'][0])
        self.assertNotIn('token', jobs(None)['items'][0])

    def test_provider_errors_fall_back_and_cancel_during_analysis(self):
        from workbench.research import create_job, jobs, run_next

        with (
            patch('workbench.site_crawl.fetch_page', side_effect=sample),
            patch('workbench.site_crawl.time.sleep'),
        ):
            create_job(dict(url=SITE, limit=1, ai=True, archive=False))
            with patch('workbench.research._analysis', side_effect=RuntimeError('private-error')):
                run_next()
            self.assertNotIn('private-error', str(jobs(None)))
            notes = dispatch_api('GET', '/api/articles', {}, {})['items']
            self.assertEqual(len(notes), 1)
            self.assertIn('本地摘要', notes[0]['content'])
            job = create_job(dict(url=SITE, limit=1, ai=True))

            def interrupt(*args):
                dispatch_api('DELETE', f'/api/research/{job["id"]}', {}, {})
                return 'cancelled'

            with patch('workbench.research._analysis', side_effect=interrupt):
                run_next()
            self.assertEqual(dispatch_api('GET', '/api/articles', {}, {})['items'], notes)

    def test_bundle_pauses_research_json_keeps_only_notes(self):
        import sqlite3

        from workbench.bundle import create_bundle, restore_bundle
        from workbench.research import create_job, jobs, run_next

        create_job(dict(url=SITE, hours=24, limit=1))
        with (
            patch('workbench.site_crawl.fetch_page', side_effect=sample),
            patch('workbench.site_crawl.time.sleep'),
        ):
            run_next()
        dest = self.root / 'restored'
        restore_bundle(create_bundle(), dest)
        conn = sqlite3.connect(dest / 'workbench.db')
        try:
            row = conn.execute('SELECT status,token,next_run,hours FROM research_jobs').fetchone()
            self.assertEqual(row, ('paused', '', '', 24))
        finally:
            conn.close()
        exported = dispatch_api('GET', '/api/export', {}, {})
        self.assertNotIn('research_jobs', exported['data'])
        dispatch_api('POST', '/api/import', {}, exported)
        self.assertEqual(jobs(None)['items'], [])
        self.assertEqual(len(dispatch_api('GET', '/api/articles', {}, {})['items']), 2)

    def test_public_dns_only_by_opt_in_rejects_private_results(self):
        from workbench.web_reader import public_dns_ips

        with patch('workbench.web_reader.http.client.HTTPSConnection') as cls:
            response = cls.return_value.getresponse.return_value
            response.status = 200
            response.read.return_value = b'{"Answer":[{"type":1,"data":"127.0.0.1"}]}'
            with self.assertRaises(ApiError):
                public_dns_ips('example.org')
            response.read.return_value = b'{"Answer":[{"type":1,"data":"93.184.216.34"}]}'
            self.assertEqual(public_dns_ips('example.org'), ['93.184.216.34'])
        with patch(
            'workbench.web_reader.fetch_page', return_value=(SITE, b'text', 'text/plain', 'utf-8')
        ) as fetch:
            dispatch_api('POST', '/api/web/read', {}, dict(url=SITE))
            self.assertIsNone(fetch.call_args.kwargs['resolver'])
            dispatch_api('POST', '/api/web/read', {}, dict(url=SITE, public_dns=True))
            self.assertIs(fetch.call_args.kwargs['resolver'], public_dns_ips)

    def test_hidden_ads_and_robots_meta(self):
        from workbench.site_crawl import SiteParser

        parser = SiteParser()
        parser.feed(
            '<meta name="robots" content="nofollow"><article>abc<div class="ad-banner"><div>junk</div></div>xyz</article><a href="/other">Other</a>'
        )
        self.assertEqual(parser.links, [])
        self.assertNotIn('junk', ''.join(parser.article))
        self.assertIn('xyz', ''.join(parser.article))

    def test_claw_waits_for_explicit_approval(self):
        from workbench import claw_agent
        from workbench.research import jobs

        call = {
            'id': 'job-1',
            'type': 'function',
            'function': {'name': 'research_site', 'arguments': {'url': SITE}},
        }
        with (
            patch.object(claw_agent, '_load_config', return_value={'configured': True}),
            patch.object(claw_agent, '_build_system_prompt', return_value='test'),
            patch.object(
                claw_agent,
                '_chat_completion_with_tools',
                side_effect=[
                    {'tool_calls': [call]},
                    {'content': 'rejected'},
                    {'tool_calls': [call]},
                    {'content': 'queued'},
                ],
            ),
        ):
            for approved in (False, True):
                events = list(claw_agent.stream_claw_turn({'prompt': 'research ' + SITE}))
                gate = events[-1]
                self.assertEqual(gate['type'], 'approval_required')
                self.assertIn(SITE, gate['risk_note'])
                self.assertEqual(jobs(None)['items'], [])
                decision = {'approved': approved, 'approval_id': gate['approval_id']}
                list(claw_agent.stream_claw_approval(decision))
                self.assertEqual(len(jobs(None)['items']), int(approved))

    def test_robots_denial_cancels_before_page_request(self):
        from workbench.research import create_job, jobs, run_next

        create_job({'url': SITE})
        rules = b'User-agent: *\nAllow: /\nUser-agent: KnoFlow\nDisallow: /'
        with patch(
            'workbench.site_crawl.fetch_page', return_value=(SITE, rules, 'text/plain', 'utf-8')
        ) as fetch:
            run_next()
        self.assertEqual(fetch.call_count, 1)
        self.assertEqual(jobs(None)['items'][0]['status'], 'failed')

    def test_legacy_bundle_migrates_on_first_launch(self):
        import sqlite3

        from workbench.bundle import create_bundle, restore_bundle

        with db.get_db() as conn:
            conn.execute('DROP TABLE research_jobs')
            conn.execute('PRAGMA user_version=9')
        conn.close()
        dest = self.root / 'legacy'
        with patch.object(db, 'SCHEMA_VERSION', 9):
            archive = create_bundle()
        restore_bundle(archive, dest)
        with patch.object(db, 'DB_PATH', str(dest / 'workbench.db')), patch.object(db, 'DATA_DIR', str(dest)):
            db.init_db()
        conn = sqlite3.connect(dest / 'workbench.db')
        try:
            self.assertEqual(conn.execute('SELECT COUNT(*) FROM research_jobs').fetchone()[0], 0)
        finally:
            conn.close()

    def test_local_summary_prioritizes_matching_sentences(self):
        from workbench.research import _excerpt

        summary = _excerpt(
            'An introduction to the article. More general background. The cost is falling quickly.', 'cost'
        )
        self.assertIn('The cost is falling quickly.', summary)
        self.assertLessEqual(len(_excerpt('文' * 60000, '')), 261)
