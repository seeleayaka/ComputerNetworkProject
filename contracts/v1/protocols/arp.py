"""一份源码，两种角色。输入来自当前 ARP 交互，与设备编号、接线和画布无关。"""


class Program:
    def on_resolve(self, local_ip, target_ip, now_ms):
        if target_ip == local_ip:
            return {"action": "skip", "reason": "跳过自身地址"}
        return {"action": "request", "reason": "查询同一链路上的下一跳"}

    def on_reply(self, local_ip, sender_ip, sender_mac, now_ms):
        return {"action": "accept", "reason": "使用应答中的地址映射"}

    def on_request(self, local_ip, sender_ip, sender_mac, now_ms):
        return {"action": "reply", "reason": "为本地地址应答"}
