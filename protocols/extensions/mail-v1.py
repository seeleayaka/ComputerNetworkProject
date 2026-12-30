INTERFACE = {
  "fields": [
    {"key": "sender", "name": "发件人", "type": "text", "initial": "lin@lab.example"},
    {"key": "recipient", "name": "收件人", "type": "text", "initial": "chen@lab.example"},
    {"key": "subject", "name": "主题", "type": "text", "initial": "实验记录"},
    {"key": "content", "name": "正文", "type": "text", "initial": "温度上报已收到。"},
    {"key": "stage", "name": "命令或响应", "type": "text", "initial": "", "access": "output"},
    {"key": "count", "name": "邮件数", "type": "u16", "initial": 0, "unit": "封", "access": "output"}
  ],
  "signals": [
    {"key": "stored", "name": "邮箱中的邮件数", "unit": "封"}
  ],
  "ports": [
    {"port": 25, "name": "投递 · SMTP", "nextPort": 110},
    {"port": 110, "name": "取信 · POP3"}
  ]
}

"""单机内存邮箱。先用 25 端口投递，再向同一设备的 110 端口取信。"""


def send(line, note, close=False, **fields):
    fields["stage"] = line.split("\r\n")[0][:72]
    return dict(action="down", fields=fields, raw=(line + "\r\n").encode(), note=note, close=close)


def reject(note):
    return dict(action="drop", note=note)


def escape(body):
    return "\r\n".join(("." if line.startswith(".") else "") + line
                       for line in body.replace("\r\n", "\n").split("\n"))


def message(values):
    return (f'From: {values["sender"]}\r\nTo: {values["recipient"]}\r\n'
            f'Subject: {values["subject"]}\r\n\r\n' + escape(values["content"]) + "\r\n.")


def read_message(text):
    head, body = text.split("\r\n\r\n", 1)
    if not body.endswith("\r\n."):
        raise ValueError
    headers = dict(line.split(": ", 1) for line in head.split("\r\n"))
    content = "\n".join(line.removeprefix(".") for line in body[:-3].split("\r\n"))
    return dict(sender=headers["From"], recipient=headers["To"], subject=headers["Subject"], content=content)


class Program:
    def __init__(self):
        self.sessions = {}
        self.inbox = {}

    def on_send(self, fields, payload, meta):
        if meta["peer_port"] not in (25, 110):
            return reject("投递选 25 端口，取信选 110 端口")
        if payload:
            try:
                fields["content"] = payload.decode()
            except UnicodeError:
                return reject("正文需要 UTF-8 文本")
        for key in ("sender", "recipient", "subject"):
            if not fields[key] or "\r" in fields[key] or "\n" in fields[key] or len(fields[key].encode()) > 100:
                return reject("请检查发件人、收件人和主题")
        if len(message(fields).encode()) > 1000 or any("@" not in fields[k] for k in ("sender", "recipient")):
            return reject("邮件地址不完整或邮件超过 1000 字节")
        self.sessions[meta["packet_id"]] = dict(step=0, fields=fields)
        return dict(action="down", opened=True, raw=b"", note="连接邮箱并等待问候")

    def on_receive(self, raw, meta):
        number = meta["packet_id"]
        port = meta["peer_port"] if meta["initiator"] else meta["local_port"]
        if meta["opened"]:
            self.sessions[number] = dict(step=0)
            return send("220 lab.example ready" if port == 25 else "+OK lab.example ready", "服务器就绪")
        if not raw.endswith(b"\r\n") or number not in self.sessions:
            return reject("会话不存在或命令缺少行尾")
        s = self.sessions[number]
        i = s["step"]
        s["step"] += 1
        try:
            line = raw[:-2].decode()
            if meta["initiator"]:
                return self.submit(s, i, line) if port == 25 else self.read(s, i, line)
            return self.smtp(s, i, line) if port == 25 else self.pop(s, i, line)
        except (KeyError, ValueError, IndexError):
            return reject("邮件格式或会话顺序错误")

    def submit(self, s, i, line):
        mail = s["fields"]
        if line[:3] != ["220", "250", "250", "250", "354", "250", "221"][i]:
            return reject("SMTP 状态码不符")
        if i == 6:
            return dict(action="up", payload=b"", fields=dict(stage=line), note="投递会话结束")
        commands = ["EHLO pc.lab.example", f'MAIL FROM:<{mail["sender"]}>',
                    f'RCPT TO:<{mail["recipient"]}>', "DATA", message(mail), "QUIT"]
        return send(commands[i], "发送邮件内容" if i == 4 else "发送 SMTP 命令")

    def smtp(self, s, i, line):
        if i == 0 and line.startswith("EHLO "):
            return send("250 lab.example", "确认客户端")
        if i == 1 and line.startswith("MAIL FROM:<") and line.endswith(">"):
            s["sender"] = line[11:-1]
            return send("250 Sender OK", "接受发件人")
        if i == 2 and line.startswith("RCPT TO:<") and line.endswith(">"):
            s["recipient"] = line[9:-1]
            return send("250 Recipient OK", "接受收件人")
        if i == 3 and line == "DATA":
            return send("354 End with dot", "等待邮件正文")
        if i == 4:
            mail = read_message(line)
            if any(mail[k] != s[k] for k in ("sender", "recipient")):
                return reject("信封和邮件地址不一致")
            box = self.inbox.setdefault(mail["recipient"], [])
            box.append(mail)
            observe(stored=len(box))
            return [dict(action="up", note="邮件已入箱", payload=mail["content"].encode(),
                         fields=dict(mail, count=len(box), stage="DATA")),
                    send("250 Stored", "确认入箱", count=len(box))]
        if i == 5 and line == "QUIT":
            return send("221 Bye", "关闭 SMTP", close=True)
        return reject("SMTP 命令次序错误")

    def read(self, s, i, line):
        if not line.startswith("+OK"):
            return reject("邮箱无信件或取信失败")
        if i < 3:
            # 固定教学标记，无真实身份验证。
            cmd = ["USER " + s["fields"]["recipient"], "PASS classroom", "STAT"][i]
            return send(cmd, "发送 POP3 命令")
        if i == 3:
            count = int(line.split()[1])
            s["empty"] = not count
            return send("RETR 1" if count else "QUIT", "请求第一封邮件" if count else "邮箱为空", count=count)
        if i == 4 and not s["empty"]:
            mail = read_message(line.split("\r\n", 1)[1])
            return [dict(action="up", fields=dict(mail, stage="RETR 1"), payload=mail["content"].encode(),
                         note="客户端收到邮件"), send("QUIT", "结束取信")]
        return dict(action="observe", fields=dict(stage=line), note="取信会话结束")

    def pop(self, s, i, line):
        if i == 0 and line.startswith("USER "):
            s["recipient"] = line[5:]
            return send("+OK User", "选择虚拟邮箱")
        if i == 1 and line == "PASS classroom":
            return send("+OK Ready", "进入教学邮箱")
        box = self.inbox.get(s["recipient"], [])
        if i == 2 and line == "STAT":
            total = sum(len(message(m).encode()) - 1 for m in box)
            return send(f"+OK {len(box)} {total}", "邮件数及字节数", count=len(box))
        if i == 3 and line == "RETR 1" and box:
            return [dict(action="up", payload=b"", note="接受取信请求", fields=dict(stage=line, count=len(box))),
                    send("+OK Message\r\n" + message(box[0]), "返回邮件", count=len(box))]
        if line == "QUIT" and i in (3, 4):
            end = send("+OK Bye", "关闭 POP3", close=True)
            return [reject("邮箱为空"), end] if not box else end
        return reject("POP3 命令次序错误")
