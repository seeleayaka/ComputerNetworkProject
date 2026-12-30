INTERFACE = {
  "fields": [
    {"key": "tag", "name": "标识", "type": "u8", "initial": 84},
    {"key": "version", "name": "版本", "type": "u8", "initial": 1, "access": "output"},
    {"key": "seq", "name": "序号", "type": "u8", "initial": 7},
    {"key": "temp", "name": "温度", "type": "i16", "initial": 234, "scale": 0.1, "unit": "°C"}
  ],
  "signals": [
    {"key": "celsius", "name": "接收温度", "unit": "°C"}
  ],
  "ports": [
    {"port": 6200, "name": "温度上报"}
  ]
}

class Program:
    # temp 用十分之一摄氏度表示，负温度仍用两个字节。
    def on_send(self, fields, payload, meta):
        fields["version"] = 2
        fields["seq"] = (fields["seq"] + meta["ordinal"] - 1) % 256
        raw = pack_fields(fields)
        return dict(action="down", raw=raw, fields=fields, note="上报读数")

    def on_receive(self, raw, meta):
        if len(raw) != 5:
            return dict(action="drop", note="报文应为 5 字节")
        fields, payload = unpack_fields(raw)
        if fields["tag"] != 0x54 or fields["version"] not in (1, 2):
            return dict(action="drop", fields=fields, note="标识或版本不兼容")
        observe(celsius=fields["temp"] / 10)
        return dict(action="up", payload=payload, fields=fields, note="接收温度")
