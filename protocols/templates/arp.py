"""One ARP program, selectable independently on both sides of an exchange."""


class Program:
    def on_resolve(self, local_ip, target_ip, now_ms):
        if local_ip == target_ip:
            return dict(action="skip", reason="不查询本机地址")
        return dict(action="request", reason="查询同一链路上的下一跳")

    def on_request(self, local_ip, sender_ip, sender_mac, now_ms):
        return dict(action="reply", reason="为本地地址应答")

    def on_reply(self, local_ip, sender_ip, sender_mac, now_ms):
        return dict(action="accept", reason="使用应答中的地址映射")
