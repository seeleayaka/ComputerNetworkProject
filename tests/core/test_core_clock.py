import pytest

from netsim.core import Clock
from netsim.wire import WireError


def test_clock_orders_same_time_tasks_by_priority_then_enqueue_order():
    clock = Clock(start_ms=-5200)
    seen = []
    for t, priority, label in [
        (0, 3, "flow"), (0, 1, "rx"), (0, 2, "timer"), (0, 0, "down"),
        (0, 1, "dequeue"), (0, 0, "up"), (-2700, 0, "warmup"), (1, 0, "later"),
    ]:
        clock.at(t, priority, lambda label=label: seen.append((clock.now_ms, label)))
    assert (clock.now_ms, clock.next_ms, clock.steps) == (-5200, -2700, 0)
    clock.run(-1)
    assert seen == [(-2700, "warmup")]
    assert (clock.now_ms, clock.next_ms, clock.steps) == (-1, 0, 1)
    clock.run(0)
    assert seen[1:] == [(0, s) for s in ("down", "up", "rx", "dequeue", "timer", "flow")]
    assert (clock.now_ms, clock.next_ms, clock.steps) == (0, 1, 7)
    clock.run(100)
    assert seen[-1] == (1, "later")
    assert (clock.now_ms, clock.next_ms, clock.steps) == (100, None, 8)


def test_clock_new_work_is_deferred_but_runs_in_the_same_window():
    clock = Clock()
    seen = []

    def send():
        seen.append("begin")
        clock.at(clock.now_ms, 1, lambda: seen.append("departure"))
        with pytest.raises(RuntimeError):
            clock.run(clock.now_ms)
        seen.append("end")

    clock.at(2, 3, send)
    clock.at(2, 3, lambda: seen.append("next"))
    clock.run(2)
    assert seen == ["begin", "end", "departure", "next"]


def test_clock_limits_both_pending_and_cumulative_work():
    clock = Clock(max_tasks=2)
    clock.at(1, 0, lambda: None)
    clock.at(2, 0, lambda: None)
    for t in (0, 1, 2):
        clock.run(t)
        with pytest.raises(WireError) as exc:
            clock.at(3, 0, lambda: None)
        assert exc.value.code == "LIMIT"
        assert clock.steps == t
    assert clock.next_ms is None


def test_clock_same_time_loop_stops_at_exact_limit():
    clock = Clock(max_tasks=10)

    def loop():
        clock.at(clock.now_ms, 1, loop)

    clock.at(5, 1, loop)
    with pytest.raises(WireError) as exc:
        clock.run(10)
    assert exc.value.code == "LIMIT"
    assert (clock.now_ms, clock.next_ms, clock.steps) == (5, None, 10)


def test_clock_invalid_input_and_zero_delay_timer_do_not_enter_queue():
    for params in ({"start_ms": 0.0}, {"max_tasks": False}, {"max_tasks": 0}):
        with pytest.raises(ValueError):
            Clock(**params)
    clock = Clock()
    for bad_time in (-1, 1.0, True):
        with pytest.raises(ValueError):
            clock.at(bad_time, 1, lambda: None)
        with pytest.raises(ValueError):
            clock.run(bad_time)
    for priority in (-1, 4, 1.5, False):
        with pytest.raises(ValueError):
            clock.at(1, priority, lambda: None)

    async def invalid():
        pass

    for callback in (None, invalid):
        with pytest.raises(TypeError):
            clock.at(5, 0, callback)
    assert clock.next_ms is None
    clock.at(5, 2, lambda: clock.at(5, 2, lambda: None))
    with pytest.raises(ValueError, match="正延时"):
        clock.run(10)
    assert (clock.now_ms, clock.next_ms, clock.steps) == (5, None, 1)


def test_clock_future_aging_timer_can_outlive_run_but_time_is_bounded():
    clock = Clock()
    clock.at(300_000, 2, lambda: pytest.fail("unexpected aging"))
    clock.run(120_000)
    with pytest.raises(WireError) as exc:
        clock.run(120_001)
    assert exc.value.code == "LIMIT"
    assert (clock.now_ms, clock.next_ms, clock.steps) == (120_000, 300_000, 0)
