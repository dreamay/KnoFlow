"""Explicit public searches. Never attach the user's local records or model credentials."""
from html import unescape
import http.client
import re
from urllib.parse import urlencode
from xml.etree import ElementTree

from .api import ApiError, api
from .web_reader import public_url

MAX_QUERY = 300


def _bing_feed(query):
    # A fixed HTTPS endpoint, with no forwarding of redirects or browser cookies.
    conn = http.client.HTTPSConnection('www.bing.com', timeout=10)
    try:
        path = '/search?' + urlencode({'format': 'rss', 'q': query})
        conn.request('GET', path, headers={'User-Agent': 'KnoFlow/3.3 (personal web reader)'})
        response = conn.getresponse()
        if response.status != 200:
            raise ApiError(502, f'必应暂时不可用（{response.status}），请尝试外部搜索')
        return response.read(512 * 1024)
    except (OSError, http.client.HTTPException) as exc:
        raise ApiError(502, '无法连接必应，请检查网络或使用外部搜索') from exc
    finally:
        conn.close()


def _plain(text, size):
    return ' '.join(unescape(re.sub('<[^>]+>', '', text or '')).split())[:size]


def search_web(query):
    if not isinstance(query, str) or not 1 <= len(query.strip()) <= MAX_QUERY:
        raise ApiError(400, f'请输入 1–{MAX_QUERY} 字的公开搜索词')
    feed = _bing_feed(query.strip())
    try:
        if b'<!DOCTYPE' in feed.upper() or b'\x00' in feed:
            raise ValueError
        channel = ElementTree.fromstring(feed).find('channel')
        if channel is None:
            raise ValueError
    except (ElementTree.ParseError, ValueError, LookupError) as exc:
        raise ApiError(502, '无法解析必应搜索结果，请使用外部搜索') from exc
    results, seen = [], set()
    for item in channel.findall('item'):
        try:
            url = public_url((item.findtext('link') or '').strip())
        except ApiError:
            continue
        title = _plain(item.findtext('title'), 180)
        if not title or url in seen:
            continue
        results.append({'url':url, 'title':title, 'snippet':_plain(item.findtext('description'), 500)})
        seen.add(url)
        if len(results) == 8:
            break
    return results


@api('POST', '/api/web/search')
def web_search(req):
    return {'items': search_web(req.body.get('query'))}
