from dataclasses import replace

import pytest

from protocols.distance import GROUP, parse_response, response
from protocols.ip import Packet
from protocols.wire import FrameError, udp


def test_response():
    rows = [dict(prefix="192.168.20.0/24", metric=3)]
    packet = response("10.0.12.2", rows)
    assert packet.data[8:].hex() == "0202000000020000c0a81400ffffff000000000000000003"
    assert parse_response(packet) == rows
    with pytest.raises(FrameError, match="rip_udp"):
        parse_response(replace(packet, data=packet.data[:-1] + bytes([4])))


@pytest.mark.parametrize("address,mask,reason", [
    ("c0a81400", "ff00ff00", "rip_prefix"),  # non-contiguous mask
    ("c0a81401", "ffffff00", "rip_prefix"),  # host bits set
    ("c0a81400", "000000ff", "rip_entry"),   # wildcard accepted by IPv4Network, not RIP
])
def test_invalid_prefix_with_valid_udp_checksum(address, mask, reason):
    src = "10.0.12.2"
    body = bytes.fromhex(f"02020000 00020000 {address} {mask} 00000000 00000003")
    packet = Packet(src, GROUP, 0, 1, 17, udp(src, GROUP, 520, 520, body))
    with pytest.raises(FrameError, match=f"^{reason}$"):
        parse_response(packet)


def test_prefix_identity_includes_mask_but_not_metric_and_is_local_to_one_response():
    src = "10.0.12.2"
    rows = [dict(prefix="0.0.0.0/0", metric=1), dict(prefix="0.0.0.0/32", metric=16)]
    packet = response(src, rows)
    decoded = parse_response(packet)
    assert decoded == rows
    decoded[0]["metric"] = 10
    assert parse_response(packet) == rows
    changed = dict(rows[0], metric=3)
    with pytest.raises(FrameError, match="^rip_entry$"):
        parse_response(response(src, [*rows, changed]))
    assert parse_response(response(src, [changed])) == [changed]
