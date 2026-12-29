"""仅替换应答角色，保留发起方和原有拓扑。"""


class Program:
    def on_request(self, local_ip, sender_ip, sender_mac, now_ms):
        return {"action": "ignore", "reason": "对照实验，收到请求但不应答"}
