INTERFACE = {
  "fields": [
    {"key": "method", "name": "请求方法", "type": "text", "initial": "GET"},
    {"key": "host", "name": "主机名", "type": "text", "initial": "lab.example"},
    {"key": "path", "name": "资源路径", "type": "text", "initial": "/"},
    {"key": "content", "name": "正文", "type": "text", "initial": "Hello NetLab"},
    {"key": "status", "name": "状态码", "type": "u16", "initial": 0, "access": "output"},
    {"key": "length", "name": "正文长度", "type": "u16", "initial": 0, "unit": "B", "access": "output"}
  ],
  "signals": [
    {"key": "status", "name": "响应状态码"}
  ],
  "ports": [
    {"port": 80, "name": "HTTP"}
  ]
}

"""短连接 HTTP/1.1。每个消息占用一个教学 TCP 数据段。"""


def encode(first, headers, body):
    lines = [first, *headers, "Connection: close", "Content-Length: " + str(len(body))]
    return ("\r\n".join(lines) + "\r\n\r\n").encode("ascii") + body


def parse(raw):
    head, split, body = raw.partition(b"\r\n\r\n")
    if not split:
        raise ValueError
    first, *headers = head.decode("ascii").split("\r\n")
    fields = {}
    for header in headers:
        name, value = header.split(":", 1)
        if not name or name.lower() in fields:
            raise ValueError
        fields[name.lower()] = value.strip()
    if int(fields.get("content-length", "0")) != len(body):
        raise ValueError
    return first, fields, body


class Program:
    def on_send(self, fields, payload, meta):
        method, path, host = fields["method"].upper(), fields["path"], fields["host"]
        if (method not in ("GET", "POST") or not path.startswith("/") or not host
                or not all(33 <= ord(c) < 127 for c in path + host)):
            return dict(action="drop", note="请使用 GET 或 POST，主机名和路径不能包含空格")
        body = payload or fields["content"].encode("utf-8") if method == "POST" else b""
        raw = encode(f"{method} {path} HTTP/1.1", ["Host: " + host], body)
        return dict(action="down", note="发出请求", raw=raw,
                    fields=dict(method=method, path=path, host=host, length=len(body)))

    def on_receive(self, raw, meta):
        try:
            first, headers, body = parse(raw)
            text = body.decode("utf-8")
            if meta["initiator"]:
                version, status, reason = first.split(" ", 2)
                if version != "HTTP/1.1" or not 100 <= int(status) <= 599:
                    raise ValueError
                observe(status=int(status))
                fields = dict(status=int(status), content=text, length=len(body))
                return dict(action="up", fields=fields, payload=body, note="收到响应")
            method, path, version = first.split(" ")
            if version != "HTTP/1.1" or not headers.get("host") or method not in ("GET", "POST"):
                raise ValueError
        except (ValueError, UnicodeError):
            return dict(action="drop", note="HTTP 首行、正文长度或文本无效")
        media = "text/plain"
        if method == "GET" and path == "/":
            status, reason, reply = 200, "OK", "欢迎使用 NetLab"
        elif method == "GET" and path == "/index.html":
            status, reason, media = 200, "OK", "text/html"
            reply = '<!doctype html><title>NetLab</title><img src="/topology.svg" alt="host to host">'
        elif method == "GET" and path == "/topology.svg":
            status, reason, media = 200, "OK", "image/svg+xml"
            reply = ('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="32">'
                     '<path d="M16 16H80" stroke="black"/><circle cx="16" cy="16" r="8"/>'
                     '<circle cx="80" cy="16" r="8"/></svg>')
        elif method == "POST" and path == "/echo":
            status, reason, reply = 200, "OK", text
        else:
            status, reason, reply = 404, "Not Found", "没有这个资源"
        content = reply.encode("utf-8")
        response = encode(f"HTTP/1.1 {status} {reason}", [f"Content-Type: {media}; charset=utf-8"], content)
        request = dict(method=method, path=path, host=headers["host"], length=len(body), content=text)
        return [dict(action="up", note="解析请求", fields=request, payload=body),
                dict(action="down", note="返回响应", raw=response, close=True,
                     fields=dict(status=status, content=reply, length=len(content)))]
