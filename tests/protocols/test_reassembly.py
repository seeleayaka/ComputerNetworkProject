from dataclasses import replace
from itertools import permutations

import pytest

from protocols.ip import Packet
from protocols.reassembly import Assembly
from protocols.wire import FrameError


def test_out_of_order_and_duplicate():
    original = Packet("192.168.1.1", "192.168.2.2", 1, 63, 17, bytes(range(250)) * 5)
    for first, second, last in permutations(original.fragments(620)):
        group = Assembly()
        assert group.add(first) is None
        assert group.add(first) is None
        assert group.add(second) is None
        assert group.add(last) == original


def test_overlap_and_refragment():
    original = Packet("192.168.1.1", "192.168.2.2", 1, 63, 17, bytes(1480))
    first, middle, last = original.fragments(620)
    group = Assembly()
    group.add(first)
    with pytest.raises(FrameError, match="overlap"):
        group.add(replace(middle, offset=74))
    pieces = middle.fragments(300)
    assert [p.offset for p in pieces] == [75, 110, 145]
    assert all(p.mf for p in pieces)
    assert group.add(last) is None
    assert group.add(pieces[2]) is None
    assert group.add(pieces[0]) is None
    assert group.add(pieces[1]) == original
