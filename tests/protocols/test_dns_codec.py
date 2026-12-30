"""Known IN A wire examples and mismatches independent of the runner."""
import pytest

from protocols.dns import Question
from protocols.wire import FrameError


def test_dns_in_a_and_nxdomain_preserve_the_exact_question():
    question = Question("lab.test", 0x1234)
    body = "036c6162 0474657374 00 0001 0001"
    query = bytes.fromhex("1234 0100 0001 0000 0000 0000 " + body)
    positive = bytes.fromhex("1234 8180 0001 0001 0000 0000 " + body +
                             " c00c 0001 0001 0000003c 0004 c0000207")
    negative = bytes.fromhex("1234 8183 0001 0000 0000 0000 " + body)
    assert question.query() == query
    assert question.answer("192.0.2.7") == positive
    assert question.read_answer(positive) == "192.0.2.7"
    assert question.answer(None) == negative
    assert question.read_answer(negative) is None
    for invalid in (query, positive[:-1], positive + b"x", negative + b"x",
                    Question("lab.test", 8).answer(None), Question("bad.test", 0x1234).answer("192.0.2.7"),
                    positive.replace(b"\xc0\x0c", b"\xc0\x0d"), positive.replace(b"\x3c", b"\x3d")):
        with pytest.raises(FrameError, match="dns_response"):
            question.read_answer(invalid)


@pytest.mark.parametrize("name", ["a", "1.a-b.example", "z" * 63])
def test_dns_sizes(name):
    for txid in (0, 65535):
        q = Question(name, txid)
        assert len(q.query()) + 28 == len(q.answer(None)) + 28 == 46 + len(name)
        assert len(q.answer("0.0.0.0")) == len(q.query()) + 16


@pytest.mark.parametrize("bad", ["", "a..b", "-a", "x-", "a.", "t_1", "Lab", "测试", "a" * 64])
def test_invalid_dns_name(bad):
    with pytest.raises(FrameError, match="dns_name"):
        Question(bad, 1)
