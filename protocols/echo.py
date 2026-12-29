"""ICMPv4 Echo messages. Only the type and checksum change on the way back."""
from dataclasses import dataclass
from struct import Struct

from .wire import FrameError, _checksum, application

_HEADER = Struct("!BBHHH")
REQUEST = 8
REPLY = 0


def is_echo(data):
    # Routers can inspect the type even in the first fragment. Only an endpoint
    # with the reassembled message can check the complete ICMP checksum.
    return bool(data) and data[0] in (REQUEST, REPLY)


@dataclass(frozen=True)
class Echo:
    identifier: int
    sequence: int
    payload: bytes

    @classmethod
    def request(cls, packet_id, ip_bytes):
        return cls(packet_id, packet_id, application(packet_id, ip_bytes - 28))

    def encode(self, kind):
        if kind not in (REQUEST, REPLY):
            raise ValueError("Expected an Echo Request or Reply")
        raw = _HEADER.pack(kind, 0, 0, self.identifier, self.sequence) + self.payload
        return raw[:2] + _checksum(raw).to_bytes(2, "big") + raw[4:]

    @classmethod
    def decode(cls, raw):
        if len(raw) < _HEADER.size or not is_echo(raw) or raw[1] != 0:
            raise FrameError("echo_header")
        if _checksum(raw):
            raise FrameError("echo_checksum")
        kind, _, _, identifier, sequence = _HEADER.unpack_from(raw)
        return kind, cls(identifier, sequence, raw[_HEADER.size:])

    def fields(self, phase):
        return dict(phase=phase, identifier=self.identifier, sequence=self.sequence,
                    payloadBytes=len(self.payload))
