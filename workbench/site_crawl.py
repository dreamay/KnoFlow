"""Bounded same-origin article discovery for a user-selected public site."""

import hashlib
import re
import time
from collections import deque
from datetime import date
from functools import lru_cache
from urllib.parse import unquote, urljoin, urlsplit, urlunsplit

from .api import ApiError
from .web_reader import (
    ArticleParser,
    PageStatus,
    extract_page,
    fetch_page,
    public_dns_ips,
    public_url,
)


def _matches(pattern, path):
    # Match wildcard segments in order, without a user-supplied regular expression.
    end = pattern.endswith('$')
    parts = pattern.removesuffix('$').split('*')
    if len(parts) == 1:
        return path == parts[0] if end else path.startswith(parts[0])
    if not path.startswith(parts[0]):
        return False
    pos = len(parts[0])
    for part in parts[1:-1]:
        found = path.find(part, pos)
        if found < 0:
            return False
        pos = found + len(part)
    return path.endswith(parts[-1], pos) if end else path.find(parts[-1], pos) >= 0


class Rules:
    def __init__(self, text):
        groups = []
        agents, entries = [], []
        for line in text.lstrip('\ufeff').splitlines():
            name, _, value = line.partition('#')[0].partition(':')
            name, value = name.strip().lower(), value.strip()
            if name == 'user-agent':
                if entries:
                    groups.append((agents, entries))
                    agents, entries = [], []
                agents.append(value.lower())
            elif agents and name in ('disallow', 'allow', 'crawl-delay', 'request-rate'):
                entries.append((name, value))
        groups.append((agents, entries))
        selected = [e for a, e in groups if 'knoflow' in a] or [e for a, e in groups if '*' in a]
        self.delay, self.paths = 0, []
        for entries in selected:
            for name, value in entries:
                if name == 'crawl-delay' and re.fullmatch(r'\d+(\.\d+)?', value):
                    self.delay = max(self.delay, float(value))
                elif name == 'request-rate' and re.fullmatch(r'\d+/\d+', value):
                    requests, seconds = map(float, value.split('/'))
                    self.delay = max(self.delay, seconds / max(1, requests))
                elif name in ('allow', 'disallow') and value:
                    self.paths.append((unquote(value), name == 'allow'))

    def allows(self, url):
        parts = urlsplit(url)
        path = unquote(parts.path + ('?' + parts.query if parts.query else ''))
        return max(((len(p), allow) for p, allow in self.paths if _matches(p, path)), default=(0, True))[1]


class SiteParser(ArticleParser):
    def __init__(self):
        super().__init__()
        self.links, self.published = [], ''
        self.nofollow = False
        self.noindex = False

    def handle_starttag(self, tag, attrs):
        super().handle_starttag(tag, attrs)
        if self.hidden:
            return
        attr = {k: v or '' for k, v in attrs}
        if tag == 'meta' and attr.get('name', '').lower() in ('robots', 'knoflow'):
            flags = set(re.split(r'[,\s]+', attr.get('content', '').lower()))
            if flags & {'none', 'nofollow'}:
                self.nofollow = True
                self.links.clear()
            if flags & {'none', 'noindex'}:
                self.noindex = True
        if (
            tag == 'a'
            and not self.nofollow
            and len(self.links) < 500
            and 'nofollow' not in attr.get('rel', '').lower().split()
        ):
            self.links.append(attr.get('href', '').strip())
        key = (attr.get('property') or attr.get('name') or attr.get('itemprop') or '').lower()
        if tag == 'meta' and key in ('article:published_time', 'datepublished', 'date', 'pubdate'):
            raw = attr.get('content', '')
        elif tag == 'time' and not self.published:
            raw = attr.get('datetime', '')
        else:
            return
        try:
            self.published = date.fromisoformat(raw[:10]).isoformat()
        except ValueError:
            pass


def _link(base, href, origin):
    if not href or href.startswith('#'):
        return None
    try:
        parts = urlsplit(public_url(urljoin(base, href)))
    except (ApiError, ValueError):
        return None
    if f'{parts.scheme}://{parts.netloc}' != origin:
        return None
    if re.search(r'\.(pdf|zip|jpg|jpeg|svg|png|webp|gif|mp[34]|docx?|xlsx?|css|js)$', parts.path, re.I):
        return None
    query = '&'.join(
        p for p in parts.query.split('&') if not p.lower().startswith(('utm_', 'fbclid=', 'gclid='))
    )
    return urlunsplit(parts._replace(query=query))


def crawl(seed, opts, known, progress):
    parts = urlsplit(public_url(seed))
    origin = f'{parts.scheme}://{parts.netloc}'
    resolver = lru_cache(maxsize=1)(public_dns_ips) if opts['public_dns'] else None
    last = None

    def throttle(delay, message):
        nonlocal last
        if last is not None:
            wait = last + delay - time.monotonic()
            while wait > 2:
                time.sleep(2)
                progress(message)
                wait -= 2
            if wait > 0:
                time.sleep(wait)
        progress(message)
        last = time.monotonic()

    try:
        _, raw, _, _ = fetch_page(
            origin + '/robots.txt',
            origin=origin,
            resolver=resolver,
            before_request=lambda _: throttle(opts['delay'], '检查网站访问规则'),
        )
    except PageStatus as exc:
        if exc.code not in (404, 410):
            raise ApiError(502, '无法确认 robots.txt 访问规则，本轮已停止') from exc
        raw = b''
    if raw.lstrip().startswith(b'<') or len(raw) > 512000:
        raise ApiError(502, 'robots.txt 格式异常，本轮已停止')
    rules = Rules(raw.decode('utf-8', 'replace'))
    delay = max(opts['delay'], rules.delay)
    if delay > 60:
        raise ApiError(400, '网站要求的采集间隔超过 60 秒，本轮已停止')

    def check(url):
        if not rules.allows(url):
            raise ApiError(403, '网站规则禁止读取该路径')
        throttle(delay, f'正在读取第 {count} 页，最多 {opts["limit"]} 页')

    today = date.today()
    queue = deque([(seed, 0)])
    queued = {seed}
    prior = {entry[0] for entry in known}
    digests = {entry[1] for entry in known}
    pages = []
    count = failed = excluded = unchanged = 0
    while queue and count < opts['limit']:
        url, depth = queue.popleft()
        if not rules.allows(url):
            if not depth:
                raise ApiError(403, 'robots.txt 禁止读取入口网址')
            excluded += 1
            continue
        if depth and depth == opts['depth'] and url in prior:
            unchanged += 1
            continue
        count += 1
        parser = SiteParser()
        try:
            result = fetch_page(url, origin=origin, before_request=check, resolver=resolver)
            queued.add(result[0])
            page = extract_page(*result, parser_factory=lambda: parser)
        except ApiError as exc:
            if not depth or getattr(exc, 'code', None) in (401, 403, 429, 503):
                raise
            failed += 1
            continue
        if depth < opts['depth']:
            for href in parser.links:
                link = _link(page['url'], href, origin)
                if link and link not in queued and len(queued) < 1000:
                    queued.add(link)
                    queue.append((link, depth + 1))
        if not page['text'] or parser.noindex:
            excluded += 1
            continue
        published = parser.published
        if opts['days'] and (
            not published or not 0 <= (today - date.fromisoformat(published)).days < opts['days']
        ):
            excluded += 1
            continue
        if opts['keyword'].casefold() not in (page['title'] + '\n' + page['text']).casefold():
            excluded += 1
            continue
        digest = hashlib.sha256(' '.join(page['text'].split()).encode()).hexdigest()
        if digest in digests or page['url'] in prior:
            unchanged += 1
            continue
        digests.add(digest)
        pages.append(dict(page, digest=digest, published=published))
    detail = f'访问 {count} 页，新增 {len(pages)} 篇，过滤 {excluded}，重复 {unchanged}，失败 {failed}'
    return pages, detail
