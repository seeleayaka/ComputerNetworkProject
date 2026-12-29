from dataclasses import replace

import pytest

from protocols import ppp, wire
from protocols.ip import Packet


def test_ppp_escape_and_fcs():
    assert ppp.fcs(b"123456789").hex() == "6e90"
    payload = bytes(range(256))
    raw = ppp.encode(payload)
    assert bytes.fromhex("7d5d7d5e") in raw
    assert ppp.decode(raw) == payload
    with pytest.raises(wire.FrameError, match="ppp_fcs"):
        ppp.decode(raw[:9] + bytes([raw[9] ^ 1]) + raw[10:])


def test_ipv4_reference():
    p = Packet("192.168.10.10", "192.168.20.10", 9, 63, 17, bytes(1480))
    assert p.header().hex() == "450005dc000900003f11d6a3c0a80a0ac0a8140a"
    parts = replace(p, ttl=62).fragments(620)
    assert [x.fields()["checksum"] for x in parts] == [0xbb13, 0xbac8, 0xdbbd]
    for item in parts:
        assert Packet.parse(item.encode()) == item
    with pytest.raises(wire.FrameError, match="df_mtu"):
        replace(p, df=True).fragments(620)
