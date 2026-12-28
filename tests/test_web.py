from unittest.mock import patch

from test_platform import TemporaryWorkbench
from workbench import claw_agent
from workbench.api import ApiError, dispatch_api


class WebTests(TemporaryWorkbench):
    def test_read_clean_text_and_title(self):
        self.start()
        html = b"""<head><title>A &amp; B</title></head><body><nav>menu</nav>
        <main><article><h1>News</h1><p>First <b>paragraph</b>.</p>
        <script>bad()</script><p>Two</p></article></main><footer>footer</footer>"""
        with patch('workbench.web_reader.fetch_page', return_value=('https://example.org/news',html,'text/html','utf-8')):
            status, result = self.call('POST','web/read',dict(url='https://example.org/news'))
        self.assertEqual(status,200)
        self.assertEqual(result['title'],'A & B')
        self.assertIn('First paragraph.',result['text'])
        self.assertNotIn('bad',result['text'])
        self.assertNotIn('footer',result['text'])

    def test_reader_rejects_nonpublic_destinations_and_redirects(self):
        from workbench.web_reader import fetch_page
        for url in ['file:///tmp/example','http://user@127.0.0.1','https://[::1]/','http://127.1',
                    'http://169.254.169.254','https://example.org:9000','https://[::ffff:127.0.0.1]']:
            with self.assertRaises(ApiError):
                fetch_page(url)
        with patch('workbench.web_reader.socket.getaddrinfo',return_value=[
            (2,1,6,'',('93.184.216.34',443)),(2,1,6,'',('10.0.0.1',443))]):
            with self.assertRaises(ApiError):
                fetch_page('https://example.org')
        with patch('workbench.web_reader.socket.getaddrinfo',return_value=[(2,1,6,'',('93.184.216.34',443))]), \
             patch('workbench.web_reader._request',return_value=(302,{'Location':'https://127.0.0.1/'},b'')) as request:
            with self.assertRaises(ApiError):
                fetch_page('https://example.org')
            self.assertEqual(request.call_count,1)

    def test_search_results_and_remote_boundary(self):
        self.start()
        feed = b"""<rss><channel><item><title>Example</title><link>https://example.org</link>
          <description>First &amp; second</description></item>
          <item><title>Dup</title><link>https://example.org</link></item>
          <item><title>Invalid</title><link>javascript:alert(1)</link></item></channel></rss>"""
        with patch('workbench.web_search._bing_feed',return_value=feed) as fetch:
            status, result = self.call('POST','web/search',{'query':'books'})
            self.assertEqual(status,200)
            self.assertEqual(len(result['items']),1)
            self.assertEqual(result['items'][0]['snippet'],'First & second')
            self.handler.remote = True
            for endpoint in ['web/search','web/read']:
                self.assertEqual(self.call('POST',endpoint,{'query':'books'})[0],403)
            fetch.assert_called_once_with('books')

    def test_claw_web_is_isolated_and_persists_sources(self):
        sources = [{'title':'Source','url':'https://example.org/','snippet':'Evidence'}]
        with patch('workbench.claw_agent._load_config',return_value={'configured':True}), \
             patch('workbench.claw_agent.search_web',return_value=sources) as search, \
             patch('workbench.claw_agent._chat_completion',return_value='Answer [1]') as answer, \
             patch('workbench.claw_agent._build_system_prompt',side_effect=AssertionError('local context')), \
             patch('workbench.claw_agent._run_agent_loop',side_effect=AssertionError('local tools')):
            events = list(claw_agent.stream_claw_turn({'prompt':'books','web':True}))
        search.assert_called_once_with('books')
        self.assertIn('Evidence',str(answer.call_args))
        self.assertEqual(events[-1]['type'],'done')
        sid = events[-1]['session_id']
        saved = dispatch_api('GET',f'/api/claw/sessions/{sid}/messages',{}, {})['items']
        self.assertEqual(saved[-1]['steps'][0]['sources'][0]['url'],sources[0]['url'])
        with patch('workbench.claw_agent._build_system_prompt',return_value='system'), \
             patch('workbench.claw_agent._run_agent_loop',return_value=iter([])) as loop:
            list(claw_agent.stream_claw_turn({'session_id':sid,'prompt':'local'}))
        self.assertNotIn('Answer',str(loop.call_args))
        self.assertNotIn('books',str(loop.call_args))

    def test_connection_uses_checked_ip_and_original_host(self):
        from io import BytesIO
        from unittest.mock import MagicMock
        from workbench.web_reader import fetch_page
        sock = MagicMock()
        sock.makefile.return_value = BytesIO(
            b'HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: 5\r\n\r\nhello'
        )
        with patch('workbench.web_reader.socket.getaddrinfo', return_value=[
                (2, 1, 6, '', ('93.184.216.34', 80))]) as resolve, \
             patch('workbench.web_reader.socket.create_connection', return_value=sock) as dial:
            _, data, mime, charset = fetch_page('http://example.org/test?q=one#part')
        resolve.assert_called_once()
        self.assertEqual(dial.call_args.args[0], ('93.184.216.34', 80))
        request = sock.sendall.call_args.args[0]
        self.assertIn(b'Host: example.org', request)
        self.assertNotIn(b'#part', request)
        self.assertEqual((data, mime, charset), (b'hello', 'text/plain', 'utf-8'))

    def test_no_answer_without_search_evidence(self):
        with patch('workbench.claw_agent._load_config', return_value={'configured': True}), \
             patch('workbench.claw_agent.search_web', return_value=[]), \
             patch('workbench.claw_agent._chat_completion') as answer:
            events = list(claw_agent.stream_claw_turn({'prompt': 'nothing', 'web': True}))
        answer.assert_not_called()
        self.assertIn('未找到', events[-2]['content'])

    def test_web_summary_only_uses_selected_content(self):
        from workbench.ai import _prepare_assist
        _, messages, *_ = _prepare_assist({'scene': 'web_summary', 'context': 'x'*16000 + 'omitted'})
        self.assertNotIn('omitted', str(messages))
        self.assertIn('x'*16000, messages[-1]['content'])

    def test_bad_search_response_and_long_input(self):
        from workbench.web_search import search_web
        with patch('workbench.web_search._bing_feed',return_value=b'<html>captcha</html>') as fetch:
            with self.assertRaises(ApiError):
                search_web('x'*301)
            fetch.assert_not_called()
            with self.assertRaises(ApiError):
                search_web('search')

    def test_reader_handles_chinese_and_limits_length(self):
        html = ('<meta charset="gbk"><article>' + '文'*60001 + '</article>').encode('gbk')
        with patch('workbench.web_reader.fetch_page', return_value=('https://example.org/',html,'text/html',None)):
            item = dispatch_api('POST','/api/web/read',{},dict(url='https://example.org/'))
        self.assertTrue(item['truncated'])
        self.assertEqual(item['text'], '文'*60000)
