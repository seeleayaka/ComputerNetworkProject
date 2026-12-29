import pytest
from protocols import wire


@pytest.mark.parametrize("size", [32, 33, 128, 1500])
def test_lan_bytes(size):
    packet = wire.datagram("192.168.1.10", "192.168.1.20", 7, size, 64, False)
    raw = wire.ethernet("02:00:00:00:00:14", "02:00:00:00:00:0a", wire.IPV4, packet)
    assert len(raw) == max(64, size + 18)
    assert wire.read_datagram(wire.read_ethernet(raw).payload, "192.168.1.20") == (
        "192.168.1.10", 7, size)
    with pytest.raises(wire.FrameError, match="ethernet_fcs"):
        wire.read_ethernet(raw[:-1] + bytes([raw[-1] ^ 1]))
    with pytest.raises(wire.FrameError, match="udp_checksum"):
        wire.read_datagram(packet[:-1] + bytes([packet[-1] ^ 1]), "192.168.1.20")
