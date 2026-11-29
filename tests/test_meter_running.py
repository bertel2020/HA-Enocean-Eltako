"""The optional "running" binary sensor of a meter: on while the load draws power."""

from datetime import timedelta

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import async_fire_time_changed

from .test_devices import BASE, _entity, _push, _settle, _subentry, gateway  # noqa: F401

pytestmark = pytest.mark.usefixtures("socket_enabled")

BS4 = 0x07
SENDER = 0x05000012
METERS = [
    [
        _subentry(
            "meter",
            "05-00-00-12",
            "Waschmaschine",
            running=True,
            running_power=10,
            running_power_off=5,
            running_hold=2,
        ),
        _subentry("meter", "05-00-00-13", "Ohne Sensor"),
    ]
]


def _power(watts: int) -> bytes:
    """A5-12-01 power telegram: value in DB3...DB1 (divisor 0), data type current value."""
    return bytes([watts >> 16 & 0xFF, watts >> 8 & 0xFF, watts & 0xFF, 0x0C])


@pytest.mark.parametrize("gateway", METERS, indirect=True)
async def test_running_follows_power_with_hold(hass: HomeAssistant, gateway) -> None:  # noqa: F811
    _entry, server = gateway
    running = _entity(hass, "binary_sensor", f"{BASE}_05-00-00-12_1_running")
    assert running is not None
    assert _entity(hass, "binary_sensor", f"{BASE}_05-00-00-13_1_running") is None
    # a new sensor starts as "not running": an idle meter sends only rarely
    assert hass.states.get(running).state == "off"

    _push(server, BS4, _power(2000), SENDER)
    await _settle(hass)
    assert hass.states.get(running).state == "on"
    # below the threshold: still running during the hold (a pause in the program) ...
    _push(server, BS4, _power(1), SENDER)
    await _settle(hass)
    assert hass.states.get(running).state == "on"
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=60))
    await hass.async_block_till_done()
    assert hass.states.get(running).state == "on"
    # ... power again restarts the hold, so the run goes on
    _push(server, BS4, _power(500), SENDER)
    _push(server, BS4, _power(0), SENDER)
    await _settle(hass)
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=90))
    await hass.async_block_till_done()
    assert hass.states.get(running).state == "on"
    # done once the power stayed low for the whole hold
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=150))
    await hass.async_block_till_done()
    assert hass.states.get(running).state == "off"
    # between the two levels (5...10 W) a run in progress goes on without end
    _push(server, BS4, _power(7), SENDER)
    await _settle(hass)
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=600))
    await hass.async_block_till_done()
    assert hass.states.get(running).state == "off"  # already done above: 7 W does not restart it
    _push(server, BS4, _power(10), SENDER)
    await _settle(hass)
    assert hass.states.get(running).state == "on"
    _push(server, BS4, _power(7), SENDER)
    await _settle(hass)
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=600))
    await hass.async_block_till_done()
    assert hass.states.get(running).state == "on"
