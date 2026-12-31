"""Full-duplex point-to-point transport for immutable, already encoded frames."""

from collections.abc import Callable
from typing import Literal

from netsim.api import _fields

from .clock import FRAME, Clock

type Endpoint = tuple[str, str]
type Emit = Callable[[Literal["TX", "RX", "WIRE_DROP"], Endpoint, dict, object], object]
type Deliver = Callable[[Endpoint, bytes, object], None]
type Notify = Callable[[Endpoint, bool], None]


class Link:
    """One shared epoch and propagation delay, one FIFO per transmitter."""

    def __init__(self, clock: Clock, link_id: str, a: Endpoint, b: Endpoint, *,
                 medium: Literal["ethernet", "ppp"], rate_kbps: int, delay_ms: int,
                 up: bool, emit: Emit, deliver: Deliver, notify: Notify):
        _fields.identifier(link_id)
        for end in (a, b):
            if type(end) is not tuple or len(end) != 2:
                raise ValueError("链路端点须为设备和端口 ID 二元组")
            _fields.identifier(end[0])
            _fields.identifier(end[1])
        if a[0] == b[0]:
            raise ValueError("链路必须连接两个不同设备")
        if medium not in ("ethernet", "ppp") or type(up) is not bool:
            raise ValueError("链路介质或通断状态无效")
        self._clock = clock
        self._link_id = link_id
        self._peer = {a: b, b: a}
        self._medium = medium
        self._rate = _fields.integer(rate_kbps, "rateKbps", 1, 100_000)
        self._delay = _fields.integer(delay_ms, "delayMs", 0, 1000)
        self._up = up
        self._emit, self._deliver, self._notify = emit, deliver, notify
        self._epoch = 0
        self._serial = 0
        self._pending = 0
        self._free_at: dict[Endpoint, int] = {}
        self.blocked: set[Endpoint] = set()

    @property
    def epoch(self) -> int:
        return self._epoch

    @property
    def up(self) -> bool:
        return self._up

    @property
    def pending(self) -> int:
        """Queued and in-flight copies awaiting their RX or WIRE_DROP."""
        return self._pending

    def set_up(self, up: bool) -> None:
        if type(up) is not bool:
            raise ValueError("通断状态须为布尔值")
        if up == self.up:
            return
        self._up = up
        self._epoch += 1
        self._free_at.clear()
        for end in sorted(self._peer):
            self._notify(end, up)

    def send(self, endpoint: Endpoint, raw: bytes, trace: object, *,
             drop_reason: str | None = None) -> None:
        """Reserve the output now. A marked frame still consumes wire time."""
        if type(endpoint) is not tuple or endpoint not in self._peer:
            raise ValueError("发送端口不属于本链路")
        if type(raw) is not bytes:
            raise TypeError("线上帧必须是 bytes")
        if not raw:
            raise ValueError("线上帧不能为空")
        if drop_reason is not None and (type(drop_reason) is not str or not drop_reason.strip()):
            raise ValueError("丢弃原因必须为非空文字")
        peer = self._peer[endpoint]
        epoch = self.epoch
        self._serial += 1
        frame_id = f"{self._link_id}:{self._serial}"

        def fields() -> dict:
            return {
                "frameId": frame_id, "linkId": self._link_id, "epoch": epoch,
                "from": {"nodeId": endpoint[0], "portId": endpoint[1]},
                "to": {"nodeId": peer[0], "portId": peer[1]},
                "medium": self._medium, "frameBytes": len(raw),
            }

        if not self.up:
            self._emit("WIRE_DROP", endpoint, dict(fields(), reason="link_down"), trace)
            return
        ready = self._clock.now_ms
        start = max(ready, self._free_at.get(endpoint, ready))
        tx_ms = (len(raw) * 8 + self._rate - 1) // self._rate
        arrival = start + tx_ms + self._delay

        def depart() -> None:
            if epoch != self.epoch:
                self._pending -= 1
                data = dict(fields(), reason="link_changed_in_queue")
                self._emit("WIRE_DROP", endpoint, data, trace)
                return
            data = dict(fields(), queuedMs=start - ready, txMs=tx_ms, delayMs=self._delay,
                        arrivalMs=arrival, frameHex=raw.hex())
            tx_trace = self._emit("TX", endpoint, data, trace)
            # A queued copy sees the fault state at its actual departure.
            reason = drop_reason or ("direction_down" if endpoint in self.blocked else None)
            self._clock.at(arrival, FRAME, lambda: arrive(tx_trace, reason))

        def arrive(tx_trace: object, selected_reason: str | None) -> None:
            self._pending -= 1
            reason = "link_changed_in_flight" if epoch != self.epoch else selected_reason
            if reason is not None:
                self._emit("WIRE_DROP", peer, dict(fields(), reason=reason), tx_trace)
                return
            rx_trace = self._emit("RX", peer, fields(), tx_trace)
            self._deliver(peer, raw, rx_trace)

        # Even an idle transmitter dequeues after all link changes at this time.
        self._clock.at(start, FRAME, depart)
        self._free_at[endpoint] = start + tx_ms
        self._pending += 1
