"""Use fixed responses to check the A/C boundary without running project source."""

import unittest
from unittest.mock import Mock

from netsim.api import BadDecision, check_bridge, check_rip


class BridgeTests(unittest.TestCase):
    def setUp(self):
        self.frame = {"src": "02:00:00:00:00:01", "dst": "02:00:00:00:00:02", "ether_type": 2048}
        self.ports = ["p2", "p10", "p1"]
        self.fdb = {self.frame["dst"]: "p2"}
        self.reply = {"learn": True, "outputs": ["p2"], "reason": "单播"}
        self.program = Mock()

    def call(self, value):
        self.program.on_frame.return_value = value
        return check_bridge(self.program, "p1", self.frame, self.ports, self.fdb, 0)

    def test_read_only_inputs_and_detached_output(self):
        result = self.call(self.reply)
        ingress, frame, ports, fdb, now = self.program.on_frame.call_args.args
        self.assertEqual((ingress, ports, now), ("p1", ("p1", "p10", "p2"), 0))
        for view in (frame, fdb):
            with self.assertRaises(TypeError):
                view["other"] = "unexpected"
        self.frame.clear()
        self.fdb.clear()
        self.reply["outputs"].clear()
        self.assertEqual(frame["ether_type"], 2048)
        self.assertEqual(fdb[frame["dst"]], "p2")
        self.assertEqual(result["outputs"], ["p2"])

    def test_allow_filtering_and_preserve_output_order(self):
        for outputs in ([], ["p2", "p10"]):
            reply = dict(self.reply, learn=False, outputs=outputs)
            self.assertEqual(self.call(reply), reply)

    def test_reject_bad_actions(self):
        answers = [
            None, [], {}, dict(self.reply, extra=1), dict(self.reply, learn=1),
            dict(self.reply, reason=" "), dict(self.reply, reason=False),
            *(dict(self.reply, outputs=x) for x in (("p2",), ["p1"], ["x"], ["p2", "p2"], [None])),
        ]
        for answer in answers:
            with self.subTest(answer=answer), self.assertRaises(BadDecision):
                self.call(answer)

    def test_bad_input_does_not_invoke_program(self):
        for ports in (["p1", "p1"], ["p2"], ["p1"], ["p1", "toString"]):
            self.ports = ports
            with self.subTest(ports=ports), self.assertRaises(ValueError):
                self.call(self.reply)
        self.program.on_frame.assert_not_called()

    def test_callback_exception_is_not_replaced(self):
        self.program.on_frame.side_effect = RuntimeError("故意失败")
        with self.assertRaisesRegex(RuntimeError, "故意失败"):
            self.call(self.reply)


class RipTests(unittest.TestCase):
    def setUp(self):
        self.entry = {"prefix": "192.168.20.0/24", "metric": 3}
        self.current = dict(self.entry, metric=4, via="10.0.12.2", port="ppp12", direct=False)
        self.program = Mock()

    def call(self, action, metric, **overrides):
        self.program.on_entry.return_value = dict(action=action, metric=metric, reason="测试")
        inputs = dict(ingress="ppp12", neighbor_ip="10.0.12.2", entry=self.entry,
                      current=self.current, now_ms=-2700)
        return check_rip(self.program, **(inputs | overrides))

    def test_legal_actions_and_snapshots(self):
        self.assertEqual(self.call("install", 4, current=None)["metric"], 4)
        self.assertEqual(self.call("ignore", None)["action"], "ignore")
        self.assertEqual(self.call("invalidate", 16, entry=dict(self.entry, metric=16))["metric"], 16)
        self.assertIsNone(self.call("refresh", None)["metric"])
        _, _, entry, current, _ = self.program.on_entry.call_args.args
        self.entry.clear()
        self.current.clear()
        self.assertEqual((entry["metric"], current["metric"]), (3, 4))
        for view in (entry, current):
            with self.assertRaises(TypeError):
                view["metric"] = 16

    def test_act_only_on_current_neighbor_and_ingress(self):
        for current in (None, dict(self.current, via="10.0.14.2"), dict(self.current, port="ppp14"),
                        dict(self.current, metric=16)):
            for action, metric in (("refresh", None), ("invalidate", 16)):
                with self.subTest(current=current, action=action), self.assertRaises(BadDecision):
                    self.call(action, metric, current=current)
        with self.assertRaises(BadDecision):
            self.call("refresh", None, entry=dict(self.entry, metric=2))

    def test_protect_direct_routes(self):
        direct = dict(self.current, via=None, direct=True, metric=1, port="lan")
        self.assertEqual(self.call("ignore", None, current=direct)["action"], "ignore")
        for action, metric in (("install", 2), ("invalidate", 16), ("refresh", None)):
            with self.subTest(action=action), self.assertRaises(BadDecision):
                self.call(action, metric, current=direct)

    def test_reject_bad_results_and_malformed_input(self):
        for action, metric in (("other", None), ("ignore", 1), ("refresh", 4), ("invalidate", 15),
                               ("invalidate", 16.0), *(("install", m) for m in (True, 0, 16, 4.0, None))):
            with self.subTest(action=action, metric=metric), self.assertRaises(BadDecision):
                self.call(action, metric)
        for change in ({"metric": False}, {"metric": 17}, {"prefix": "192.168.20.1/24"}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.call("ignore", None, entry=self.entry | change)
