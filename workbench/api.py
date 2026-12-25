from __future__ import annotations

import re

ROUTES = []


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


class Request:
    def __init__(self, params: dict, query: dict, body: dict):
        self.params = params
        self.query = query
        self.body = body if isinstance(body, dict) else {}

    def p(self, name: str) -> str:
        return self.params[name]

    def q(self, name: str, default: str = "") -> str:
        value = self.query.get(name, default)
        return value if value is not None else default


def api(method: str, pattern: str):
    regex = re.compile("^" + re.sub(r"<int:(\w+)>", r"(?P<\1>\\d+)", pattern) + "$")

    def decorate(function):
        ROUTES.append((method, regex, function))
        return function

    return decorate


def dispatch_api(method: str, path: str, query: dict, body):
    for route_method, regex, function in ROUTES:
        if route_method != method:
            continue
        match = regex.match(path)
        if match:
            return function(Request(match.groupdict(), query, body if body is not None else {}))
    raise ApiError(404, "接口不存在")
