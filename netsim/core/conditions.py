"""Incremental one-shot matching shared by execution and replay verification."""
from collections import defaultdict
from dataclasses import dataclass, field

from netsim.wire.lab import matches


@dataclass(slots=True)
class _Counter:
    selector: dict
    hits: int = 0
    pending: dict = field(default_factory=dict)


class Conditions:
    """Count matching events once per selector, independently of the chosen nth."""

    def __init__(self, groups):
        self._index = defaultdict(dict)
        self._sent = {}
        order = 0
        for group, items in groups.items():
            for index, item in enumerate(items):
                when = item.get("when")
                if not when:
                    continue
                key = tuple(sorted((k, v) for k, v in when.items() if k not in ("event", "nth")))
                bucket = self._index[when["event"]]
                if key not in bucket:
                    bucket[key] = _Counter(when)
                bucket[key].pending.setdefault(when["nth"], []).append((order, group, index))
                order += 1

    def __bool__(self):
        return bool(self._index)

    def advance(self, event):
        kind = event["kind"]
        if kind == "SEND" and "reply" in self._index:
            self._sent[event["traceId"]] = event
        if kind in ("EXTENSION", "DNS", "ECHO"):
            kind = "reply"
        elif kind == "SWITCH":
            kind = "learn"
        bucket = self._index.get(kind)
        if not bucket:
            return ()
        due, finished = [], []
        sent = self._sent.get(event["traceId"])
        for key, counter in bucket.items():
            if matches(counter.selector, event, sent):
                counter.hits += 1
                due.extend(counter.pending.pop(counter.hits, ()))
                if not counter.pending:
                    finished.append(key)
        for key in finished:
            del bucket[key]
        if not bucket:
            del self._index[kind]
        # Overlapping wildcard and device-specific selectors fire in plan order.
        return [(group, index) for _, group, index in sorted(due)]
