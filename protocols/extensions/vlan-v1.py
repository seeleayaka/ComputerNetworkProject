INTERFACE = {
  "fields": [
    {"key": "vid", "name": "VLAN ID", "type": "u16", "initial": 10},
    {"key": "type", "name": "内层类型", "type": "u16", "initial": 2048},
    {"key": "tagged", "name": "携带标签", "type": "u8", "initial": 0, "access": "output"}
  ],
  "signals": [
    {"key": "vid", "name": "VLAN ID"}
  ],
  "ports": []
}

"""端口服务传递从以太网类型开始的字节，不含地址和帧校验序列。"""


class Program:
    def on_receive(self, raw, meta):
        if len(raw) < 2:
            return dict(action="drop", note="以太网类型缺失")
        tagged = raw[:2] == b"\x81\x00"
        if meta["mode"] == "access":
            if tagged:
                return dict(action="drop", note="接入口拒绝带标签帧")
            vid = meta["vlans"][0]
        else:
            if not tagged or len(raw) < 6:
                return dict(action="drop", note="中继口要求 802.1Q 标签")
            vid = int.from_bytes(raw[2:4]) & 0xfff
            raw = raw[4:]
        fields = dict(vid=vid, tagged=int(tagged), type=int.from_bytes(raw[:2]))
        if vid not in meta["vlans"] or fields["type"] == 0x8100:
            return dict(action="drop", fields=fields, note="端口未允许此 VLAN 或存在嵌套标签")
        observe(vid=vid)
        return dict(action="up", payload=raw[2:], fields=fields, note="识别广播域")

    def on_send(self, fields, payload, meta):
        if fields["vid"] not in meta["vlans"]:
            return dict(action="drop", note="出口未允许此 VLAN")
        raw = fields["type"].to_bytes(2) + payload
        fields["tagged"] = int(meta["mode"] == "trunk")
        if fields["tagged"]:
            raw = b"\x81\x00" + fields["vid"].to_bytes(2) + raw
        return dict(action="down", raw=raw, fields=fields,
                    note="添加 802.1Q 标签" if fields["tagged"] else "接入口发送无标签帧")
