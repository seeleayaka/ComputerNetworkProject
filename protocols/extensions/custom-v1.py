INTERFACE = {
  "fields": [
    {"key": "value", "name": "读数", "type": "u16", "initial": 100}
  ],
  "signals": [],
  "ports": [
    {"port": 9000, "name": "自定义业务"}
  ]
}

class Program:
    def on_send(self, fields, payload, meta):
        # 按上方字段顺序编码，正文放在末尾。也可以自己拼接 bytes。
        raw = pack_fields(fields, payload)
        return dict(action="down", raw=raw, fields=fields, note="编码")

    def on_receive(self, raw, meta):
        try:
            fields, payload = unpack_fields(raw)
        except ValueError:
            return dict(action="drop", note="报文格式有误")
        return dict(action="up", fields=fields, payload=payload, note="解码")
