"""The log of what was written into actuator memory, and the stored reading after a write."""

from datetime import timedelta

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import async_fire_time_changed

from custom_components.enocean_eltako.bus_writes import BusWrites
from custom_components.enocean_eltako.diagnostics import async_get_config_entry_diagnostics
from custom_components.enocean_eltako.installation import async_get_installation
from custom_components.enocean_eltako.installation_data import normalize
from custom_components.enocean_eltako.protocol.bus.fam import Discovery, Inventory, Sender
from custom_components.enocean_eltako.protocol.bus.write import JobResult

from .test_devices import gateway  # noqa: F401

SENDER = 0xFEDCBA98
OTHER = bytes.fromhex("0101010105020100")
FIRST = bytes.fromhex("FEDCBA9806020100")
SECOND = bytes.fromhex("FEDCBA9806020200")
BEFORE = bytes.fromhex("0000990105030100")  # before the first sender row of an FSB14


def _inventory(*, with_senders: bool = True) -> Inventory:
    device = Discovery(7, 2, 127, False, bytes.fromhex("04062100"))
    found = Inventory(0xFF9A1C80, None, (device,), 0)
    if not with_senders:
        return found
    return Inventory(
        found.base_id,
        None,
        found.devices,
        0,
        senders={7: (Sender(8, 0x01010101, 5, 2, 1),)},
        incomplete=frozenset({7}),
        memory={7: {7: BEFORE, 8: OTHER}},
    )


def _result(
    status: str = "done",
    written: tuple[tuple[int, bytes], ...] = ((9, FIRST),),
    rows: dict[int, bytes] | None = None,
    address: int = 7,
) -> JobResult:
    return JobResult(address, status, {}, written, rows)


def _short(entries: list[dict]) -> list[tuple[int, str, str]]:
    return [(e["row"], e["bytes"], e["status"]) for e in entries]


async def test_a_write_updates_the_reading(hass: HomeAssistant) -> None:
    installation = await async_get_installation(hass)
    installation.record_fam14("bus1", _inventory())
    installation.record_bus_write("bus1", SENDER, [_result(rows={8: OTHER, 9: FIRST})])

    [device] = installation.fam14()["bus1"]["devices"]
    assert [s["id"] for s in device["senders"]] == ["01-01-01-01", "FE-DC-BA-98"]
    assert device["senders"][1] == {"id": "FE-DC-BA-98", "key": 6, "function": 2, "channels": 1}
    assert device["senders_complete"] is True
    memory = installation.fam14_memory["bus1"]["7"]
    assert memory["rows"] == {
        "7": BEFORE.hex().upper(),
        "8": OTHER.hex().upper(),
        "9": FIRST.hex().upper(),
    }
    assert memory["complete"] is True


async def test_a_reading_without_senders_gets_them(hass: HomeAssistant) -> None:
    installation = await async_get_installation(hass)
    installation.record_fam14("bus1", _inventory(with_senders=False))
    installation.record_bus_write("bus1", SENDER, [_result(rows={9: FIRST})])
    [device] = installation.fam14()["bus1"]["devices"]
    assert [s["id"] for s in device["senders"]] == ["FE-DC-BA-98"]
    assert installation.fam14_memory == {}


async def test_unknown_rows_leave_the_reading(hass: HomeAssistant) -> None:
    installation = await async_get_installation(hass)
    installation.record_fam14("bus1", _inventory())
    before = installation.fam14()["bus1"]["devices"], installation.fam14_memory["bus1"]["7"]
    installation.record_bus_write("bus1", SENDER, [_result("write_failed", ())])
    after = installation.fam14()["bus1"]["devices"], installation.fam14_memory["bus1"]["7"]
    assert after == before


async def test_a_write_without_a_reading_is_logged(hass: HomeAssistant) -> None:
    installation = await async_get_installation(hass)
    installation.record_bus_write("bus1", SENDER, [_result(rows={9: FIRST})])
    [entry] = installation.bus_writes.entries("bus1")
    assert entry.pop("time") > 0
    assert entry == {
        "address": 7,
        "sender": "FE-DC-BA-98",
        "row": 9,
        "bytes": "FEDCBA9806020100",
        "status": "done",
    }
    assert installation.fam14() == {}


async def test_an_intent_is_settled_not_repeated(hass: HomeAssistant) -> None:
    installation = await async_get_installation(hass)
    log = installation.bus_writes
    log.begin("bus1")
    log.intend("bus1", SENDER, 7, 9, FIRST)
    assert _short(log.entries("bus1")) == [(9, FIRST.hex().upper(), "unconfirmed")]
    log.intend("bus1", SENDER, 7, 10, SECOND)
    installation.record_bus_write("bus1", SENDER, [_result("write_failed", rows={9: FIRST})])
    assert _short(log.entries("bus1")) == [
        (9, FIRST.hex().upper(), "done"),
        (10, SECOND.hex().upper(), "write_failed"),
    ]


async def test_two_jobs_at_one_address(hass: HomeAssistant) -> None:
    log = (await async_get_installation(hass)).bus_writes
    log.intend("bus1", SENDER, 7, 9, FIRST)
    log.intend("bus1", SENDER, 7, 10, SECOND)
    log.record(
        "bus1",
        SENDER,
        [_result(), _result("write_failed", ()), _result("not_run", ())],
    )
    assert [e["status"] for e in log.entries("bus1")] == ["done", "write_failed"]


async def test_an_intent_of_a_cancelled_action_stays_unconfirmed(hass: HomeAssistant) -> None:
    log = (await async_get_installation(hass)).bus_writes
    log.intend("bus1", SENDER, 7, 9, FIRST)  # cancelled: never recorded
    log.begin("bus1")
    log.record("bus1", SENDER, [_result("write_failed", ())])
    assert [e["status"] for e in log.entries("bus1")] == ["unconfirmed"]


async def test_the_log_keeps_100_entries_per_bus(hass: HomeAssistant) -> None:
    log = (await async_get_installation(hass)).bus_writes
    for n in range(101):
        log.record("bus1", SENDER, [_result(written=((n, FIRST),))])
    log.intend("bus2", SENDER, 7, 9, FIRST)
    assert [e["row"] for e in log.entries("bus1")] == list(range(1, 101))
    assert len(log.entries("bus2")) == 1
    log.entries("bus2")[0]["status"] = "changed"  # a copy
    assert log.entries("bus2")[0]["status"] == "unconfirmed"


async def test_the_log_survives_a_reload(hass: HomeAssistant, hass_storage) -> None:
    log = (await async_get_installation(hass)).bus_writes
    log.intend("bus1", SENDER, 7, 9, FIRST)
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=1))
    await hass.async_block_till_done()
    stored = hass_storage["enocean_eltako.bus_writes"]
    assert stored["version"] == 1

    again = BusWrites(hass)
    await again.async_load()
    assert again.entries("bus1") == log.entries("bus1")


async def test_logging_never_raises(hass: HomeAssistant, hass_storage) -> None:
    hass_storage["enocean_eltako.bus_writes"] = {
        "version": 1,
        "minor_version": 1,
        "key": "enocean_eltako.bus_writes",
        "data": {"bus1": None},
    }
    installation = await async_get_installation(hass)
    installation.bus_writes.intend("bus1", SENDER, 7, 9, FIRST)
    installation.record_bus_write("bus1", SENDER, [_result()])
    installation.bus_writes.intend("bus1", -1, 7, 9, FIRST)  # not an ID
    installation.bus_writes.record("bus1", -1, [_result()])
    installation.fam14_read["bus1"] = {"devices": [{}]}  # not a reading
    installation.record_bus_write("bus1", SENDER, [_result(rows={9: FIRST})])


@pytest.mark.usefixtures("socket_enabled")
async def test_the_diagnostics_show_the_log(hass: HomeAssistant, gateway) -> None:  # noqa: F811
    entry, _server = gateway
    installation = await async_get_installation(hass)
    access = [{"entry_id": entry.entry_id, "via": "wired"}]
    installation.data = normalize(
        {"buses": [{"id": "bus1", "access": access}, {"id": "bus2", "access": []}]}
    )
    installation.record_bus_write("bus1", SENDER, [_result()])
    installation.record_bus_write("bus2", SENDER, [_result()])
    found = (await async_get_config_entry_diagnostics(hass, entry))["bus_writes"]
    assert found == {"bus1": installation.bus_writes.entries("bus1")}
