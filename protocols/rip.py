class Program:
    def on_entry(self, ingress, neighbor_ip, entry, current, now_ms):
        def decision(action, metric, reason):
            return {"action": action, "metric": metric, "reason": reason}

        candidate = min(16, entry["metric"] + 1)
        if current and current["direct"]:
            return decision("ignore", None, "保留直连网段")
        same = current and current["via"] == neighbor_ip and current["port"] == ingress
        if candidate == 16:
            if same and current["metric"] < 16:
                return decision("invalidate", 16, "当前下一跳已撤销该网段")
            return decision("ignore", None, "无可用候选")
        if not current:
            return decision("install", candidate, f"候选度量为 {candidate}，安装首条可达路由")
        old = current["metric"]
        if same:
            if old == candidate:
                return decision("refresh", None, "当前下一跳和度量均未变")
            return decision("install", candidate, "当前下一跳更新度量")
        if candidate < old:
            return decision("install", candidate, "新邻居提供更短路径")
        if candidate == old:
            return decision("ignore", None, "等价时保留原路")
        return decision("ignore", None, f"现有度量 {old} 优于候选度量 {candidate}")
