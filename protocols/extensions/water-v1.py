INTERFACE = {
  "fields": [{"key":"depth","name":"液位","type":"u16","initial":125}],
  "signals": [{"key":"height","name":"实际高度","unit":"cm"}]
}
class Program:
    def on_send(self, fields, payload, meta):
        return dict(action="down", raw=pack_fields(fields), fields=fields)
    def on_receive(self, raw, meta):
        fields, payload = unpack_fields(raw)
        observe(height=fields["depth"] / 10)
        return dict(action="up", payload=payload, fields=fields, note="读取液位")
