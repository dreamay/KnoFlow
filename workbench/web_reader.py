"""Read a bounded, public HTTP document as plain text. No cookies, scripts or subresources."""
from __future__ import annotations

import http.client
import json
from html.parser import HTMLParser
from ipaddress import ip_address, ip_network
import re
import socket
import time
from urllib.parse import quote, urljoin, urlsplit, urlunsplit

from .api import ApiError, api

MAX_BYTES = 2 * 1024 * 1024
MAX_CHARS = 60000
_BLOCKED_V6 = tuple(map(ip_network, ('64:ff9b::/96', '64:ff9b:1::/48', '2002::/16', '2001::/32')))


def _public_ip(value):
    ip = ip_address(value)
    return (ip.is_global and not ip.is_multicast and not ip.is_reserved
            and not getattr(ip, 'ipv4_mapped', None) and not any(ip in net for net in _BLOCKED_V6))


def public_url(raw):
    if not isinstance(raw, str) or len(raw) > 4096 or re.search(r'[\x00-\x20\x7f\\]', raw):
        raise ApiError(400, '请输入有效的网页地址')
    try:
        parts = urlsplit(raw)
        host = (parts.hostname or '').encode('idna').decode('ascii').lower().rstrip('.')
        port = {'https': 443, 'http': 80}.get(parts.scheme)
        if not host or not port or parts.username is not None or parts.port not in (None, port):
            raise ValueError
        if not re.fullmatch(r'[a-z0-9.:-]+', host) or host.endswith(('.local', '.localhost', '.internal')):
            raise ValueError
        try:
            literal = ip_address(host)
        except ValueError:
            if '.' not in host or ':' in host or host.rsplit('.', 1)[-1].isdigit():
                raise ValueError
        else:
            if not _public_ip(literal):
                raise ValueError
            if literal.version == 6:
                host = f'[{host}]'
        path = quote(parts.path or '/', safe="/%:@!$&'*+,;=-._~")
        query = quote(parts.query, safe="/?%:@!$&'*+,;=-._~")
        return urlunsplit((parts.scheme, host, path, query, ''))
    except (ValueError, UnicodeError) as exc:
        raise ApiError(400, '仅支持公开的 HTTP 或 HTTPS 网页和默认端口') from exc


def _resolve(host, port):
    records = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    ips = list(dict.fromkeys(row[4][0] for row in records))
    if not ips or any(not _public_ip(ip) for ip in ips):
        raise ApiError(400, '该域名未解析到可访问的公网地址，可改用粘贴正文')
    return ips


def public_dns_ips(host):
    """Opt-in public IPv4 resolution for networks with synthetic DNS responses."""
    try:
        literal = ip_address(host)
    except ValueError:
        pass
    else:
        if not _public_ip(literal):
            raise ApiError(400, '仅允许公网地址')
        return [str(literal)]
    conn = http.client.HTTPSConnection('dns.google', timeout=6)
    try:
        conn.request('GET', '/resolve?name=' + quote(host, safe='') + '&type=A')
        response = conn.getresponse()
        if response.status != 200:
            raise ApiError(502, '公共 DNS 暂时不可用')
        records = json.loads(response.read(65536))
        ips = [str(ip_address(item['data'])) for item in records.get('Answer', []) if item.get('type') == 1]
        if not ips or any(not _public_ip(ip) for ip in ips):
            raise ApiError(400, '未获得有效的公网 IPv4 地址')
        return ips
    except (KeyError, TypeError, ValueError, AttributeError, OSError, http.client.HTTPException) as exc:
        raise ApiError(502, '公共 DNS 查询失败') from exc
    finally:
        conn.close()


class PageStatus(ApiError):
    def __init__(self, code):
        super().__init__(502, f'原网站返回 {code}，请打开原文或粘贴正文')
        self.code = code


def _request(parts, ips, deadline):
    # Keep the original TLS hostname and Host header, but connect only to validated IPs.
    cls = http.client.HTTPSConnection if parts.scheme == 'https' else http.client.HTTPConnection
    conn = cls(parts.hostname, timeout=7)

    def connect(address, timeout, source_address):
        for ip in ips[:3]:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            try:
                return socket.create_connection((ip, address[1]), min(timeout, remaining), source_address)
            except OSError:
                continue
        raise OSError('connect failed')

    conn._create_connection = connect
    path = parts.path + ('?' + parts.query if parts.query else '')
    try:
        conn.request('GET', path, headers={'User-Agent':'KnoFlow/3.3 (personal web reader)',
                                         'Accept':'text/html,application/xhtml+xml,text/plain'})
        response = conn.getresponse()
        if response.status != 200:
            return response.status, response.headers, b''
        if response.headers.get_content_type() not in ('text/html','application/xhtml+xml','text/plain'):
            raise ApiError(415, '仅支持 HTML 网页或纯文本')
        if response.getheader('Content-Encoding', 'identity').lower() != 'identity':
            raise ApiError(415, '此站点只返回压缩内容，请粘贴正文')
        data = bytearray()
        while len(data) <= MAX_BYTES:
            if time.monotonic() > deadline:
                raise TimeoutError
            block = response.read1(65536)
            if not block:
                return response.status, response.headers, bytes(data)
            data.extend(block)
        raise ApiError(413, '网页超过 2 MiB，请粘贴需要的正文')
    finally:
        conn.close()


def fetch_page(url, *, origin=None, before_request=None, resolver=None):
    try:
        for _ in range(5):
            url = public_url(url)
            parts = urlsplit(url)
            if origin and f'{parts.scheme}://{parts.netloc}' != origin:
                raise ApiError(400, '已跳过跨站跳转，请使用最终网址创建任务')
            if before_request:
                before_request(url)
            deadline = time.monotonic() + 15
            ips = resolver(parts.hostname) if resolver else _resolve(parts.hostname, 443 if parts.scheme == 'https' else 80)
            status, headers, data = _request(parts, ips, deadline)
            if status in (301, 302, 303, 307, 308) and headers.get('Location'):
                url = urljoin(url, headers['Location'])
                if parts.scheme == 'https' and urlsplit(url).scheme != 'https':
                    raise ApiError(400, '已阻止转向未加密的网页')
                continue
            if status != 200:
                raise PageStatus(status)
            return url, data, headers.get_content_type(), headers.get_content_charset()
    except (OSError, http.client.HTTPException, ValueError) as exc:
        raise ApiError(502, '读取网页失败，请检查地址、网络或粘贴正文') from exc
    raise ApiError(502, '网页跳转次数过多')


class ArticleParser(HTMLParser):
    skip = {'script','style','noscript','svg','nav','aside','footer','form','template','iframe','canvas'}
    breaks = {'p','h1','h2','h3','h4','h5','h6','li','blockquote','div','br','section','tr','pre','hr'}

    def __init__(self):
        super().__init__()
        self.title, self.body, self.article, self.main = [], [], [], []
        self.hidden = []
        self.depth = dict.fromkeys(['title','article','main','head'], 0)

    def handle_starttag(self, tag, attrs):
        if tag in self.skip or (self.hidden and tag == self.hidden[-1]):
            self.hidden.append(tag)
        elif not self.hidden and tag in ('div', 'section', 'span', 'ins', 'ul', 'article'):
            props = dict(attrs)
            labels = f"{props.get('class', '')} {props.get('id', '')}".lower().split()
            if ('hidden' in props or props.get('aria-hidden') == 'true' or
                    any(label in {'ad', 'ads', 'advertisement', 'adsbygoogle', 'sponsored', 'ad-banner',
                                  'ad-container', 'advert', 'cookie-banner'} for label in labels)):
                self.hidden.append(tag)
        if self.hidden:
            return
        if tag in self.depth:
            self.depth[tag] += 1
        if tag in self.breaks:
            self.handle_data('\n')

    def handle_endtag(self, tag):
        if self.hidden:
            if tag == self.hidden[-1]:
                self.hidden.pop()
            return
        if tag in self.depth:
            self.depth[tag] = max(0, self.depth[tag] - 1)
        if tag in self.breaks:
            self.handle_data('\n')

    def handle_data(self, data):
        if self.hidden:
            return
        if self.depth['title']:
            self.title.append(data)
        elif not self.depth['head']:
            self.body.append(data)
            if self.depth['main']:
                self.main.append(data)
            if self.depth['article']:
                self.article.append(data)


def _decode(data, encoding):
    if not encoding:
        match = re.search(rb'charset\s*=\s*["\x27]?([\w-]+)', data[:4096], re.I)
        encoding = match[1].decode('ascii') if match else 'utf-8-sig'
    encoding = encoding.strip().lower()
    if encoding in ('gb2312', 'gbk'):
        encoding = 'gb18030'
    if encoding not in {'utf-8', 'utf8', 'utf-8-sig', 'gb18030', 'big5', 'iso-8859-1',
                        'windows-1252', 'shift_jis', 'euc-jp', 'euc-kr', 'utf-16'}:
        encoding = 'utf-8-sig'
    try:
        return data.decode(encoding, 'replace')
    except (LookupError, UnicodeError):
        return data.decode('utf-8', 'replace')


@api('POST', '/api/web/read')
def read_page(req):
    resolver = public_dns_ips if req.body.get('public_dns') is True else None
    return extract_page(*fetch_page(req.body.get('url'), resolver=resolver))


def extract_page(url, data, mime, charset, parser_factory=ArticleParser):
    text = _decode(data, charset)
    title = ''
    parser = None
    if mime != 'text/plain':
        parser = parser_factory()
        parser.feed(text)
        parser.close()
        title = ' '.join(''.join(parser.title).split())
        candidates = (''.join(group).strip() for group in (parser.article, parser.main, parser.body))
        text = next((value for value in candidates if value), '')
        text = '\n\n'.join(' '.join(s.split()) for s in text.splitlines() if s.strip())
    text = text.strip()
    if not text and not getattr(parser, 'links', None):
        raise ApiError(422, '未提取到正文，动态网页可打开原文后粘贴')
    return {'url':url, 'title':(title or urlsplit(url).hostname)[:120], 'text':text[:MAX_CHARS],
            'truncated':len(text) > MAX_CHARS}
