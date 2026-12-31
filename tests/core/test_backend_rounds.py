"""Vertical journeys shared with the opt-in packaged server check."""
import pytest

from netsim.runner.provider import local_provider
from tests.core import recheck_backend
from tests.core.test_service import loopback


@pytest.mark.parametrize("journey", [recheck_backend.first_frame, recheck_backend.routing, recheck_backend.batch,
                                    recheck_backend.capacity])
def test_real_backend_rounds(journey):
    with loopback(True, local_provider()):
        assert journey()
