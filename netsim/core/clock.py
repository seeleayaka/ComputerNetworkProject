"""A single deterministic, bounded virtual clock for one simulation run."""

import heapq
import inspect
from collections.abc import Callable

from netsim.api import _fields
from netsim.wire import LIMITS, WireError

LINK_CHANGE, FRAME, TIMER, APPLICATION = range(4)
MAX_TIME_MS = 120_000
type Task = tuple[int, int, int, Callable[[], None]]


class Clock:
    """Order work by time, priority, then insertion order within this run."""

    def __init__(self, start_ms: int = 0, max_tasks: int = LIMITS["maxTasks"]):
        self._now_ms = _fields.integer(start_ms, "start_ms", -10_000, MAX_TIME_MS)
        self._max_tasks = _fields.integer(max_tasks, "max_tasks", 1, LIMITS["maxTasks"])
        self._queue: list[Task] = []
        self._steps = 0
        self._running = False

    @property
    def now_ms(self) -> int:
        return self._now_ms

    @property
    def next_ms(self) -> int | None:
        return self._queue[0][0] if self._queue else None

    @property
    def steps(self) -> int:
        return self._steps

    def at(self, t_ms: int, priority: int, callback: Callable[[], None]) -> None:
        """Enqueue only. Timers such as MAC aging may outlive the run horizon."""
        if type(t_ms) is not int or t_ms < self.now_ms:
            raise ValueError("任务时刻须为整数毫秒，且不可倒退")
        _fields.integer(priority, "priority", LINK_CHANGE, APPLICATION)
        if self._running and priority == TIMER and t_ms == self.now_ms:
            raise ValueError("回调中新建的定时器必须有正延时")
        if (not callable(callback) or inspect.iscoroutinefunction(callback)
                or inspect.isgeneratorfunction(callback) or inspect.isasyncgenfunction(callback)):
            raise TypeError("任务必须是同步回调")
        # A task is counted at submission. Splitting a run into windows cannot
        # reset the budget, and a callback cannot fill memory before yielding.
        order = self._steps + len(self._queue)
        if order >= self._max_tasks:
            raise WireError(None, f"调度任务数超过上限 {self._max_tasks}", "LIMIT")
        heapq.heappush(self._queue, (t_ms, priority, order, callback))

    def run(self, until_ms: int) -> None:
        """Drain through the inclusive boundary, including new same-time work."""
        if self._running:
            raise RuntimeError("时钟回调不能嵌套运行")
        if type(until_ms) is not int or until_ms < self.now_ms:
            raise ValueError("结束时刻须为整数毫秒，且不可倒退")
        if until_ms > MAX_TIME_MS:
            raise WireError(None, f"虚拟时间超过上限 {MAX_TIME_MS} ms", "LIMIT")
        self._running = True
        try:
            while self._queue and self._queue[0][0] <= until_ms:
                self._now_ms, _, _, callback = heapq.heappop(self._queue)
                self._steps += 1
                callback()
            self._now_ms = until_ms
        finally:
            self._running = False
