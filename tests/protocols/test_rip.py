from dataclasses import replace

import pytest

from protocols.distance import parse_response, response
from protocols.wire import FrameError


def test_response():
    rows = [dict(prefix="192.168.20.0/24", metric=3)]
    packet = response("10.0.12.2", rows)
    assert packet.data[8:].hex() == "0202000000020000c0a81400ffffff000000000000000003"
    assert parse_response(packet) == rows
    with pytest.raises(FrameError, match="rip_udp"):
        parse_response(replace(packet, data=packet.data[:-1] + bytes([4])))
