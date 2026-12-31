"""Vertical journeys shared with the opt-in packaged server check."""
import asyncio
import json

import pytest

from netsim.runner.provider import local_provider
from netsim.service import app, files
from tests.core import backend_examples, recheck_backend
from tests.core.test_service import loopback


@pytest.mark.parametrize("journey", [recheck_backend.first_frame, recheck_backend.routing, recheck_backend.batch,
                                    recheck_backend.capacity])
def test_real_backend_rounds(journey):
    with loopback(True, local_provider()):
        assert journey()


def test_reader_examples_are_data_only_by_default(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "run_project", lambda *a, **kw: pytest.fail("unexpected execution"))
    out = tmp_path / "previews"
    asyncio.run(backend_examples.export(out))
    requests = dict(backend_examples.requests())
    assert len(requests) == len(list(out.iterdir())) == 9
    for name, body in requests.items():
        assert json.loads((out / f"{name}.prepare.json").read_bytes()) == body
    with pytest.raises(FileExistsError):
        asyncio.run(backend_examples.export(out))


def test_reader_example_round_trips_actual_trigger_and_control(tmp_path, monkeypatch):
    source = dict(backend_examples.requests())["timed"]
    monkeypatch.setattr(backend_examples, "requests", lambda: [("timed", source)])
    asyncio.run(backend_examples.export(tmp_path / "examples", trusted=True))
    record = json.loads((tmp_path / "examples/timed.record.json").read_bytes())
    opened = files.open_file(dict(file=record))
    assert opened["readOnly"] and opened["request"] == source
    events = opened["message"]["payload"]["events"]
    trigger, = (e for e in events if e["kind"] == "TRIGGER")
    control, = (e for e in events if e["kind"] == "CONTROL")
    assert control["parentSeq"] == trigger["seq"] and control["tMs"] == trigger["tMs"] + 10
    assert any(e["kind"] == "PROTOCOL_OFF" and e["data"]["controlSeq"] == control["seq"] for e in events)
