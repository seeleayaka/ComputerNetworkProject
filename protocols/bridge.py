class Program:
    def on_frame(self, ingress, frame, ports, fdb, now_ms):
        port = fdb.get(frame["dst"])
        if port not in ports:
            outputs = [p for p in ports if p != ingress]
            reason = "广播或未知目的，泛洪"
        elif port == ingress:
            outputs = []
            reason = "同端口过滤"
        else:
            outputs = [port]
            reason = "已知目的，单播"
        return {"learn": True, "outputs": outputs, "reason": reason}
