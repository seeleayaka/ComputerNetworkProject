"""D2 control for the editable bridge slot. Paste this class into a local copy."""


class Program:
    def on_frame(self, ingress, frame, ports, fdb, now_ms):
        return {
            "learn": False,
            "outputs": [port for port in ports if port != ingress],
            "reason": "关闭学习，发往入口以外的所有在线端口",
        }
