class Program:
    def on_frame(self, ingress, frame, ports, fdb, now_ms):
        return {"learn": False, "outputs": [p for p in ports if p != ingress],
                "reason": "对照实验，禁学习并泛洪"}
