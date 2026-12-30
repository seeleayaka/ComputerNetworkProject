"""Send eligible LAN prefixes and advertise a poisoned reverse on the learned port."""


class Program:
    def on_advertise(self, egress, neighbor_ip, routes, now_ms):
        entries = []
        for route in routes:
            metric = 16 if route["port"] == egress else route["metric"]
            entries.append(dict(prefix=route["prefix"], metric=metric))
        if not entries:
            return dict(action="skip", entries=[], reason="没有可以通告的网段")
        return dict(action="advertise", entries=entries, reason="按出口执行毒性逆转")
