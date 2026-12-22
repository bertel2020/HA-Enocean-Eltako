"""Sender IDs of a bus group (00-00-B0-xx): suggested, assigned, rolled back and released like
the radio ones, and shared by every gateway of the group."""

import asyncio
import time
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.enocean_eltako.const import DOMAIN
from custom_components.enocean_eltako.diagnostics import async_get_config_entry_diagnostics
from custom_components.enocean_eltako.installation import async_get_installation
from custom_components.enocean_eltako.installation_data import normalize
from custom_components.enocean_eltako.protocol import esp2
from custom_components.enocean_eltako.protocol.bus.fam import read_bus
from custom_components.enocean_eltako.protocol.ids import format_id
from custom_components.enocean_eltako.protocol.models import Protocol
from custom_components.enocean_eltako.protocol.send_queue import SendResult
from custom_components.enocean_eltako.protocol.telegram import RadioTelegram, Rorg

from .fake_bus import FakeBus
from .fake_gateway import FakeGateway
from .test_devices import _choose_model, _entity, _settle, _subentry

pytestmark = pytest.mark.usefixtures("socket_enabled")


@pytest.fixture(autouse=True)
def _short_bus_confirmation(monkeypatch) -> None:
    """The fake gateway never confirms: do not wait the 12 s of a real FAM14 per attempt."""
    from custom_components.enocean_eltako import device

    monkeypatch.setattr(device, "BUS_CONFIRM_TIMEOUT", 0.05)


B0 = 0x0000B000


def _entry(title: str, model: str, base: str, port: int, mode: str, subentries=()):
    return MockConfigEntry(
        domain=DOMAIN,
        title=title,
        unique_id=base,
        data={
            "model": model,
            "device": {"type": "tcp", "host": "127.0.0.1", "port": port},
            "base_id": base,
            "bus_group": "b1",
        },
        options={"message_delay": 0, "mode": mode},
        subentries_data=list(subentries),
    )


@pytest.fixture
async def bus(hass: HomeAssistant, request):
    """An FGW14-USB (always on) and a FAM14 (on demand) in one bus group."""
    fgw = await FakeGateway(Protocol.ESP2).start()
    fam = await FakeGateway(Protocol.ESP2).start()
    request.node.fgw_server = fgw
    own, other = getattr(request, "param", ((), ()))
    e_fgw = _entry("FGW14-USB", "fgw14_usb", "FF-AA-80-00", fgw.port, "always", own)
    e_fam = _entry("FAM14", "fam14", "FF-80-80-00", fam.port, "on_demand", other)
    e_fgw.add_to_hass(hass)
    e_fam.add_to_hass(hass)
    assert await hass.config_entries.async_setup(e_fgw.entry_id)
    await hass.async_block_till_done()
    yield e_fgw, e_fam
    for entry in (e_fam, e_fgw):
        if hass.config_entries.async_get_entry(entry.entry_id):  # a test may remove one
            await hass.config_entries.async_unload(entry.entry_id)
    await fgw.stop()
    await fam.stop()


async def _add_switch(hass: HomeAssistant, entry, device_id: str, **fields):
    configure = hass.config_entries.subentries.async_configure
    result = await hass.config_entries.subentries.async_init(
        (entry.entry_id, "device"), context={"source": "user"}
    )
    result = await _choose_model(hass, result["flow_id"], "switch")
    result = await configure(result["flow_id"], {"next_step_id": "device"})
    return result, await configure(
        result["flow_id"],
        {"name": "Licht", "device_id": device_id, "platform": "switch", **fields},
    )


async def test_new_device_is_suggested_a_bus_id(hass: HomeAssistant, bus) -> None:
    e_fgw, _ = bus
    result = await hass.config_entries.subentries.async_init(
        (e_fgw.entry_id, "device"), context={"source": "user"}
    )
    result = await _choose_model(hass, result["flow_id"], "switch")
    result = await hass.config_entries.subentries.async_configure(
        result["flow_id"], {"next_step_id": "device"}
    )
    schema = result["data_schema"].schema
    first = next(k for k in schema if str(k).startswith("sender_"))  # the rocker gets it
    assert first.description["suggested_value"] == "00-00-B0-00"


async def test_device_assigns_and_removal_blocks_a_bus_id(hass: HomeAssistant, bus) -> None:
    e_fgw, _ = bus
    pool = e_fgw.runtime_data.bus.senders.pool
    _, result = await _add_switch(hass, e_fgw, "05-10-A2-B3", sender_central="00-00-B0-05")
    assert result["type"] == "create_entry"
    await hass.async_block_till_done()
    assert pool.get(B0 + 5).owner == "device:05-10-A2-B3:central"
    assert e_fgw.runtime_data.senders.pool.get(B0 + 5) is None  # not the radio pool

    assert hass.config_entries.async_remove_subentry(e_fgw, next(iter(e_fgw.subentries)))
    await hass.async_block_till_done()
    assert pool.get(B0 + 5).state == "blocked"
    assert pool.next_free() == B0


async def test_failed_save_restores_the_bus_pool(hass: HomeAssistant, bus) -> None:
    e_fgw, _ = bus
    pool = e_fgw.runtime_data.bus.senders.pool
    pool.assign(B0 + 1, "device:05-10-A2-B6:central")  # another device
    _, result = await _add_switch(
        hass, e_fgw, "05-10-A2-B3", sender_central="00-00-B0-02", sender_rocker="00-00-B0-01"
    )
    assert result["type"] == "form" and result["errors"]
    assert pool.get(B0 + 2) is None  # the first ID of the failed attempt was rolled back
    assert pool.get(B0 + 1).owner == "device:05-10-A2-B6:central"


@pytest.mark.parametrize(
    "bus",
    [
        (
            (),
            (
                _subentry(
                    "switch",
                    "05-10-A2-B5",
                    "Licht Büro",
                    senders=[{"profile": "central", "sender_id": "00-00-B0-03"}],
                    platform="switch",
                ),
            ),
        )
    ],
    indirect=True,
)
async def test_reload_keeps_ids_of_devices_on_other_group_members(hass: HomeAssistant, bus) -> None:
    """The device sits on the FAM14, the pool is shared: the FGW14-USB reloading must not
    block the ID of a device it does not own."""
    e_fgw, e_fam = bus
    pool = e_fgw.runtime_data.bus.senders.pool
    pool.assign(B0 + 3, "device:05-10-A2-B5:central")
    pool.assign(B0 + 4, "device:05-10-A2-B9:central")  # a device nobody has any more
    assert await hass.config_entries.async_reload(e_fgw.entry_id)
    await hass.async_block_till_done()
    pool = e_fgw.runtime_data.bus.senders.pool
    assert pool.get(B0 + 3).state == "assigned"
    assert pool.get(B0 + 4).state == "blocked"


@pytest.mark.parametrize(
    "bus",
    [
        (
            (
                _subentry(
                    "switch",
                    "05-10-A2-B5",
                    "Bus light",
                    senders=[
                        {"profile": "central", "sender_id": "00-00-B0-03"},
                        {"profile": "rocker", "sender_id": "FF-AA-80-0F"},
                    ],
                    platform="light",
                ),
            ),
            (),
        )
    ],
    indirect=True,
)
async def test_command_from_a_bus_id_goes_over_the_bus_group(
    hass: HomeAssistant, bus, request
) -> None:
    """A device sends from its bus ID through the group's gateway, with the bus ID as sender."""
    e_fgw, _ = bus
    server = request.node.fgw_server
    await server.connected.wait()
    device = next(iter(e_fgw.runtime_data.devices.values()))
    assert device.senders["central"] in e_fgw.runtime_data.bus.senders.pool
    light = _entity(hass, "light", f"{e_fgw.unique_id}_05-10-A2-B5_1_light")
    await hass.services.async_call("light", "turn_on", {"entity_id": light})
    await _settle(hass)
    sent = esp2.encode_radio(RadioTelegram(Rorg.BS4, bytes.fromhex("01000009"), 0x0000B003, 0))
    assert sent in bytes(server.received)


@pytest.mark.parametrize(
    "bus",
    [
        (
            (
                _subentry(
                    "switch",
                    "05-10-A2-B5",
                    "Bus light",
                    senders=[{"profile": "central", "sender_id": "00-00-B0-03"}],
                    platform="light",
                ),
                _subentry(
                    "cover",
                    "05-10-A2-B6",
                    "Bus cover",
                    senders=[{"profile": "controller", "sender_id": "00-00-B0-04"}],
                ),
            ),
            (),
        )
    ],
    indirect=True,
)
async def test_bus_commands_wait_for_the_slow_fam14_confirmation(
    hass: HomeAssistant, bus, request
) -> None:
    """The FAM14 polls the actuators: up to 10 s, so a bus command waits longer and a run
    command of a cover is never repeated."""
    from custom_components.enocean_eltako.device import BUS_CONFIRM_TIMEOUT
    from custom_components.enocean_eltako.protocol.send_queue import MAX_RETRIES

    e_fgw, _ = bus
    await request.node.fgw_server.connected.wait()
    group = e_fgw.runtime_data.bus.group
    calls = []

    async def submit(telegram, priority, **kwargs):
        calls.append(kwargs)
        return SendResult.SENT

    group.submit = submit
    devices = {d.model.kind: d for d in e_fgw.runtime_data.devices.values()}
    devices["switch"].send(b"\x01\x00\x00\x09", profile="central")
    devices["cover"].send(b"\x00\x0a\x01\x09", profile="controller")
    await _settle(hass)
    assert [(c["timeout"], c["retries"]) for c in calls] == [
        (BUS_CONFIRM_TIMEOUT, MAX_RETRIES),
        (BUS_CONFIRM_TIMEOUT, 0),
    ]


@pytest.mark.parametrize(
    "bus",
    [
        (
            (
                _subentry(
                    "switch",
                    "05-10-A2-B5",
                    "Bus light",
                    senders=[{"profile": "central", "sender_id": "00-00-B0-03"}],
                    platform="light",
                ),
            ),
            (),
        )
    ],
    indirect=True,
)
async def test_swapping_the_only_bus_gateway_keeps_the_bus_ids(
    hass: HomeAssistant, bus, request
) -> None:
    """The group's pool is dropped with its last member and read again from the store when the
    reconfigured gateway joins: the devices keep their IDs, which stay assigned."""
    e_fgw, e_fam = bus
    await hass.config_entries.async_unload(e_fam.entry_id)  # the FGW14-USB is the only member
    store = e_fgw.runtime_data.bus.senders
    store.pool.assign(B0 + 3, "device:05-10-A2-B5:central")
    await store.async_save()

    server = request.node.fgw_server
    result = await e_fgw.start_reconfigure_flow(hass)
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {"next_step_id": "reconfigure_direct"}
    )
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {"model": "fgw14_usb"}
    )
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {"next_step_id": "tcp"}
    )
    with patch(
        "custom_components.enocean_eltako.config_flow.probe_gateway",
        AsyncMock(return_value=0xFFAA8000),
    ):
        result = await hass.config_entries.flow.async_configure(
            result["flow_id"], {"host": "127.0.0.1", "port": server.port}
        )
    assert result["reason"] == "reconfigure_successful"
    await hass.async_block_till_done()

    pool = e_fgw.runtime_data.bus.senders.pool
    allocation = pool.get(B0 + 3)
    assert (allocation.owner, allocation.state) == ("device:05-10-A2-B5:central", "assigned")


async def test_takeover_assigns_bus_sender_ids_from_the_bus_pool(hass: HomeAssistant, bus) -> None:
    from custom_components.enocean_eltako.takeover import TakeoverDevice, async_take_over

    e_fgw, _ = bus
    device = TakeoverDevice(
        device_id=0x0510A2B3,
        name="Licht",
        old="light EEP",
        model="switch",
        data={"platform": "switch"},
        senders={"central": B0 + 7},
    )
    result = await async_take_over(hass, e_fgw, [device], carry=set())
    assert result.count == 1
    assert result.skipped == []  # not "out_of_range": the ID is in the bus range
    pool = e_fgw.runtime_data.bus.senders.pool
    assert pool.get(B0 + 7).owner == "device:05-10-A2-B3:central"
    assert e_fgw.runtime_data.senders.pool.get(B0 + 7) is None  # not the radio pool


async def test_the_fam14_is_read_while_the_bus_group_holds_its_sends(
    hass: HomeAssistant, bus, request, hass_ws_client, monkeypatch
) -> None:
    from custom_components.enocean_eltako.protocol.bus import fam

    e_fgw, e_fam = bus
    simulated = FakeBus()
    group = e_fam.runtime_data.bus.group
    held: list[bool] = []

    async def bus_request(raw, match, timeout):
        held.extend(not m.queue._running.is_set() for m in group.members)
        return await simulated.request(raw, match, timeout)

    monkeypatch.setattr(e_fam.runtime_data.gateway, "bus_request", bus_request)
    installation = await async_get_installation(hass)
    assert installation.fam14_gateways() == {}
    documented, reason = installation.set_bus(
        {"name": "Bus", "access": [{"entry_id": e_fam.entry_id, "via": "wired"}]}
    )
    assert documented is not None, reason
    bus_id = documented["id"]
    assert installation.fam14_gateways() == {bus_id: e_fam.entry_id}
    client = await hass_ws_client(hass)
    msg = {"type": "enocean_eltako/installation/read_fam14", "bus_id": bus_id}
    await client.send_json({"id": 1, **msg})
    assert (await client.receive_json())["success"] is False  # no opt-in: refused
    await client.send_json({"id": 2, **msg, "opt_in": True})
    assert (await client.receive_json())["success"]
    while (event := (await client.receive_json())["event"])["type"] == "progress":
        pass
    assert event["type"] == "done"
    seen = event["fam14"][bus_id]
    assert seen["base_id"] == "FF-9A-1C-80"
    assert [d["model"] for d in seen["devices"]] == ["FSR14-4x", "FSB14"]
    assert held and all(held)
    assert all(m.queue._running.is_set() for m in group.members)
    assert not simulated.locked

    simulated.fam = False
    monkeypatch.setattr(fam, "LOCK_PAUSE", 0)
    await client.send_json({"id": 3, **msg, "opt_in": True})
    assert (await client.receive_json())["success"]
    assert (await client.receive_json())["event"] == {"type": "failed", "code": "no_fam"}

    await client.send_json({"id": 4, **msg, "bus_id": "nope", "opt_in": True})
    assert (await client.receive_json())["error"]["code"] == "no_gateway"


async def test_a_read_cut_off_by_an_unload_unlocks_the_bus(
    hass: HomeAssistant, bus, request, hass_ws_client, monkeypatch
) -> None:
    from custom_components.enocean_eltako.hub import async_get_hub
    from custom_components.enocean_eltako.protocol.bus import fam

    _, e_fam = bus
    simulated = FakeBus()
    reading = asyncio.Event()

    async def bus_request(raw, match, timeout):
        if raw == fam.discovery_request(20):
            reading.set()
            await asyncio.sleep(60)
        return await simulated.request(raw, match, timeout)

    monkeypatch.setattr(e_fam.runtime_data.gateway, "bus_request", bus_request)
    installation = await async_get_installation(hass)
    documented, reason = installation.set_bus(
        {"name": "Bus", "access": [{"entry_id": e_fam.entry_id, "via": "wired"}]}
    )
    assert documented is not None, reason
    client = await hass_ws_client(hass)
    msg = {"type": "enocean_eltako/installation/read_fam14", "bus_id": documented["id"]}
    await client.send_json({"id": 1, **msg, "opt_in": True})
    assert (await client.receive_json())["success"]
    await reading.wait()
    assert simulated.locked
    assert await hass.config_entries.async_unload(e_fam.entry_id)
    assert not simulated.locked
    assert not async_get_hub(hass).locked_buses
    assert not async_get_hub(hass).bus_read_lock.locked()


async def test_a_bus_left_locked_is_unlocked_and_errors_reach_the_panel(
    hass: HomeAssistant, bus, request, hass_ws_client, monkeypatch
) -> None:
    from custom_components.enocean_eltako import _async_unlock_bus
    from custom_components.enocean_eltako.hub import async_get_hub

    _, e_fam = bus
    simulated = FakeBus()
    simulated.locked = True
    monkeypatch.setattr(e_fam.runtime_data.gateway, "bus_request", simulated.request)
    async_get_hub(hass).locked_buses.add(e_fam.entry_id)
    _async_unlock_bus(hass, e_fam)  # what a new connection does
    await hass.async_block_till_done(wait_background_tasks=False)
    for _ in range(10):
        await asyncio.sleep(0)
    assert not simulated.locked
    assert not async_get_hub(hass).locked_buses

    async def broken(raw, match, timeout):
        raise ValueError("unexpected")

    monkeypatch.setattr(e_fam.runtime_data.gateway, "bus_request", broken)
    installation = await async_get_installation(hass)
    documented, _ = installation.set_bus(
        {"name": "Bus", "access": [{"entry_id": e_fam.entry_id, "via": "wired"}]}
    )
    assert documented is not None
    client = await hass_ws_client(hass)
    msg = {"type": "enocean_eltako/installation/read_fam14", "bus_id": documented["id"]}
    await client.send_json({"id": 1, **msg, "opt_in": True})
    assert (await client.receive_json())["success"]
    assert (await client.receive_json())["event"] == {"type": "failed", "code": "other"}


@pytest.mark.parametrize(
    "bus",
    [
        (
            (
                _subentry(  # read base ID + address 1
                    "switch",
                    "FF-9A-1C-81",
                    "Licht Diele",
                    senders=[{"profile": "rocker", "sender_id": "00-00-B0-05"}],
                ),
                _subentry("switch", "FF-9A-1C-87", "Licht Bad"),  # + 7
            ),
            (),
        )
    ],
    indirect=True,
)
async def test_what_was_read_is_matched_kept_and_documented(
    hass: HomeAssistant, bus, request, hass_ws_client, hass_storage, monkeypatch
) -> None:
    from custom_components.enocean_eltako.installation import (
        FAM14_STORAGE_KEY,
        Installation,
        async_get_installation,
    )

    e_fgw, e_fam = bus
    radio = await FakeGateway(Protocol.ESP2).start()
    other = MockConfigEntry(
        domain=DOMAIN,
        title="Funk",
        unique_id="FF-BB-00-00",
        data={
            "model": "fam_usb",
            "device": {"type": "tcp", "host": "127.0.0.1", "port": radio.port},
            "base_id": "FF-BB-00-00",
        },
    )
    other.add_to_hass(hass)
    assert await hass.config_entries.async_setup(other.entry_id)
    await hass.async_block_till_done()

    key = "FF-9A-1C-81"
    notes = e_fgw.runtime_data.hub.notes.get(e_fgw.entry_id)
    notes.set_fields(key, {"location": "Keller", "feedback_id": "00000001"})
    simulated = FakeBus()
    held: list[bool] = []

    async def bus_request(raw, match, timeout):
        held.append(not other.runtime_data.queue._running.is_set())
        return await simulated.request(raw, match, timeout)

    monkeypatch.setattr(e_fam.runtime_data.gateway, "bus_request", bus_request)
    installation = await async_get_installation(hass)
    documented, _ = installation.set_bus(
        {"name": "Bus", "access": [{"entry_id": e_fam.entry_id, "via": "wired"}]}
    )
    assert documented is not None
    bus_id = documented["id"]
    client = await hass_ws_client(hass)
    command = "enocean_eltako/installation/document_fam14"
    await client.send_json({"id": 1, "type": command, "bus_id": bus_id})
    assert (await client.receive_json())["error"]["code"] == "not_found"  # nothing read yet

    msg = {"type": "enocean_eltako/installation/read_fam14", "bus_id": bus_id, "opt_in": True}
    await client.send_json({"id": 2, **msg})
    assert (await client.receive_json())["success"]
    while (event := (await client.receive_json())["event"])["type"] == "progress":
        pass
    four, two = event["fam14"][bus_id]["devices"]
    assert [(x["n"], x["device_key"]) for x in four["matches"]] == [(1, key)]
    assert [x["device_key"] for x in two["matches"]] == ["FF-9A-1C-87"]
    assert held and all(held)
    assert other.runtime_data.queue._running.is_set()

    await client.send_json({"id": 3, "type": command, "bus_id": bus_id})
    result = (await client.receive_json())["result"]
    assert result["result"]["added"] + result["result"]["completed"] == 2
    modules = {m["first_address"]: m for m in result["installation"]["modules"]}
    assert modules[1]["type"] == "FSR14-4x" and modules[7]["type"] == "FSB14"
    have = notes.device(key)
    assert (have["bus_address"], have["feedback_id"], have["location"]) == (
        "1",
        "00000001",
        "Keller",
    )
    await client.send_json({"id": 4, "type": command, "bus_id": bus_id})
    assert (await client.receive_json())["result"]["result"]["documented"] == 2

    # with the taught-in senders: the rocker ID of "Licht" (address 1) is not among them
    assert "senders" not in installation.fam14()[bus_id]["devices"][0]
    sends = next(
        sender
        for device in e_fgw.runtime_data.devices.values()
        if device.device_id == 0xFF9A1C81
        for sender in device.senders.values()
    )
    simulated.memory[1, 8] = bytes((0, 0, 0x17, 0x3B, 5, 3, 1, 0))
    simulated.fam_rows = 127
    simulated.memory[255, 32] = bytes((2, 7, 0, 0, 0, 0, 0, 0))  # the feedback list: not 1
    # before the FSB14's first sender row: no sender, but kept for the diagnostics
    simulated.memory[7, 7] = bytes((0, 0, 0x99, 0x01, 5, 3, 1, 0))
    await client.send_json({"id": 5, **msg, "senders": True})
    assert (await client.receive_json())["success"]
    while (event := (await client.receive_json())["event"])["type"] != "done":
        pass
    four, _ = event["fam14"][bus_id]["devices"]
    assert four["senders"] == [{"id": "00-00-17-3B", "key": 5, "function": 3, "channels": 1}]
    assert four["senders_readable"] is True
    assert four["matches"][0]["taught"] is False
    # not in the feedback list, but on a bus gateway: nothing is missing
    assert event["fam14"][bus_id]["feedback_list"] == [2, 7]
    assert four["matches"][0]["feedback"] == "wired"
    memory = (await async_get_config_entry_diagnostics(hass, e_fam))["bus_memory"][bus_id]
    assert memory["7"]["rows"] == {"7": "0000990105030100"}
    assert memory["1"]["rows"] == {"8": "0000173B05030100"}
    # the FAM14's own rows, the feedback list among them
    assert (memory["255"]["model"], memory["255"]["complete"]) == ("FAM14", True)
    assert memory["255"]["rows"] == {"1": "FF9A1C8000000000", "32": "0207000000000000"}

    # a gateway commands this bus when a device of it answers with one of the bus's IDs
    assert installation.commands_bus(e_fgw, bus_id, "FF-9A-1C-80")
    assert not installation.commands_bus(other, bus_id, "FF-9A-1C-80")

    # taught in for channel 2 only: channel 1 still misses it; for channel 1: found and named
    for request_id, channels, taught in ((6, 2, False), (7, 1, True)):
        simulated.memory[1, 9] = sends.to_bytes(4, "big") + bytes((0, 51, channels, 0))
        await client.send_json({"id": request_id, **msg, "senders": True})
        assert (await client.receive_json())["success"]
        while (event := (await client.receive_json())["event"])["type"] != "done":
            pass
        four, _ = event["fam14"][bus_id]["devices"]
        assert four["matches"][0]["taught"] is taught
        assert (four["senders"][1]["name"], four["senders"][1]["profile"]) == (
            "Licht Diele",
            "rocker",
        )
    assert [d["module"] for d in installation.fam14()[bus_id]["devices"]] == [
        modules[1]["id"],
        modules[7]["id"],
    ]

    # documenting writes the senders to the modules, once
    assert installation.fam14()[bus_id]["devices"][0]["senders_open"] is True
    await client.send_json({"id": 8, "type": command, "bus_id": bus_id})
    result = (await client.receive_json())["result"]
    assert result["result"]["senders"] == 2  # the FSB14 has none, which is written down too
    written = {m["first_address"]: m for m in result["installation"]["modules"]}
    assert [s["id"] for s in written[1]["taught"]][0] == "00-00-17-3B"
    assert written[1]["taught_complete"] and written[1]["taught_date"]
    assert not result["fam14"][bus_id]["devices"][0]["senders_open"]

    # a name for a sender Home Assistant does not know is an entry by hand, and away again
    name = {
        "type": "enocean_eltako/installation/name_sender",
        "sender_id": "00-00-17-3B",
        "bus_id": bus_id,
    }
    fam_notes = e_fam.runtime_data.hub.notes.get(e_fam.entry_id)
    await client.send_json({"id": 9, **name, "name": " Taster Flur "})
    named = (await client.receive_json())["result"]
    assert named["sender_names"]["00-00-17-3B"] == {"name": "Taster Flur", "own": True}
    assert named["fam14"][bus_id]["devices"][0]["senders"][0]["name"] == "Taster Flur"
    assert [(e["name"], e["address"]) for e in fam_notes.manual] == [("Taster Flur", "00-00-17-3B")]
    await client.send_json({"id": 10, **name, "name": ""})
    assert (await client.receive_json())["result"]["sender_names"].get("00-00-17-3B") is None
    assert fam_notes.manual == []

    # one written down already, on another gateway, is the one renamed; it keeps what else it says
    notes.set_manual([{"id": "x", "name": "Alt", "address": "0000173b", "location": "Flur"}])
    assert installation.fam14()[bus_id]["devices"][0]["senders"][0]["name"] == "Alt"
    await client.send_json({"id": 11, **name, "name": "Neu"})
    assert (await client.receive_json())["success"]
    assert [(e["name"], e["location"]) for e in notes.manual] == [("Neu", "Flur")]
    assert fam_notes.manual == []
    await client.send_json({"id": 12, **name, "name": ""})
    assert (await client.receive_json())["success"]
    assert [(e["name"], e["location"]) for e in notes.manual] == [("", "Flur")]
    notes.set_manual([])

    # the links say what the actuator really knows
    from custom_components.enocean_eltako.documentation import collect

    links = next(g for g in collect(hass)["gateways"] if g["entry_id"] == e_fgw.entry_id)["links"]
    mine = [link for link in links if link["to_key"] == key]
    assert [(x["from_id"], x["functions"]) for x in mine if x["source"] == "read"] == [
        ("00-00-17-3B", [3])
    ]
    assert [x["in_actuator"] for x in mine if x["source"] == "assigned"] == [True]

    # a sender of a channel without a Home Assistant device is listed on its own
    read = installation.fam14_read[bus_id]["devices"][0]["senders"]
    read.append({"id": "00-00-AA-BB", "key": 1, "function": 3, "channels": 2})
    rows = collect(hass)["installation_unlinked"]
    assert [(r["address"], [s["id"] for s in r["senders"]]) for r in rows] == [(2, ["00-00-AA-BB"])]
    assert rows[0]["bus_id"] == bus_id and rows[0]["model"] == "FSR14-4x"
    read.pop()
    assert collect(hass)["installation_unlinked"] == []

    # an edit in the panel keeps what was read; another address does not have it
    module = dict(written[1], taught=[], name="Verteiler")
    changed, reason = installation.set_module(module)
    assert changed is not None and len(changed["taught"]) == 2, reason
    changed, reason = installation.set_module(dict(changed, first_address=20))
    assert changed is not None and changed["taught"] == [], reason
    changed, reason = installation.set_module(dict(changed, first_address=1))
    assert changed is not None, reason

    # the reading outlives a restart, and goes with its bus
    await installation._fam14_store.async_save(installation.fam14_read)
    assert bus_id in hass_storage[FAM14_STORAGE_KEY]["data"]
    again = Installation(hass)
    await again.async_load()
    assert again.fam14_read[bus_id]["base_id"] == "FF-9A-1C-80"
    for module in list(installation.data["modules"]):
        installation.remove_module(module["id"])
    assert installation.remove_bus(bus_id) == ""
    assert installation.fam14_read == {}

    await hass.config_entries.async_unload(other.entry_id)
    await radio.stop()


def _bus_with(entry_id: str, base_id: str = "") -> dict:
    """An installation with one bus reached by an entry, and a module documented with it."""
    return {
        "buses": [
            {
                "id": "bus1",
                "name": "Haus",
                "base_id": base_id,
                "access": [{"entry_id": entry_id, "via": "wired"}],
                "bus_group": "b1",
            }
        ],
        "modules": [
            {
                "id": "m1",
                "bus": "bus1",
                "type": "FSR14-4x",
                "first_address": 1,
                "channels": [{"n": 1, "entry_id": entry_id, "key": "05-10-A2-B5"}],
            }
        ],
    }


async def test_a_gateway_added_again_gets_its_bus_and_keeps_bus_ids_blocked(
    hass: HomeAssistant, bus
) -> None:
    e_fgw, e_fam = bus  # both loaded: the first setup loads every entry of the integration
    installation = await async_get_installation(hass)
    installation.data = normalize(_bus_with(e_fam.entry_id))
    e_fgw.runtime_data.bus.senders.pool.assign(B0 + 3, "device:05-10-A2-B5:central")

    # one of two members removed and added again: the access and the channel follow
    await hass.config_entries.async_remove(e_fam.entry_id)
    await hass.async_block_till_done()
    assert installation.data["buses"][0]["access"] == []
    again = _entry("FAM14", "fam14", "FF-80-80-00", 1, "on_demand")
    again.add_to_hass(hass)
    assert await hass.config_entries.async_setup(again.entry_id)
    await hass.async_block_till_done()
    assert installation.data["buses"][0]["access"] == [{"entry_id": again.entry_id, "via": "wired"}]
    assert installation.data["modules"][0]["channels"][0]["entry_id"] == again.entry_id
    assert installation.data["retired"] == []

    # the last members removed: the bus IDs are not handed out again
    await hass.config_entries.async_remove(again.entry_id)
    await hass.config_entries.async_remove(e_fgw.entry_id)
    await hass.async_block_till_done()
    last = _entry("FAM14", "fam14", "FF-80-80-00", 1, "on_demand")
    last.add_to_hass(hass)
    assert await hass.config_entries.async_setup(last.entry_id)
    await hass.async_block_till_done()
    allocation = last.runtime_data.bus.senders.pool.get(B0 + 3)
    assert (allocation.owner, allocation.state) == ("device:05-10-A2-B5:central", "blocked")
    assert (await async_get_config_entry_diagnostics(hass, last))["bus_memory"] == {}
    await hass.config_entries.async_unload(last.entry_id)


@pytest.mark.parametrize(
    ("model", "base", "bus_base", "removed", "restored"),
    [
        ("fam14", "FF-80-80-00", "", 1, True),
        ("fam14", "FF-80-80-00", "FF-80-80-00", 1, True),
        ("fam14", "FF-80-80-00", "FF-9A-1C-80", 1, False),  # a base ID typed wrong
        ("fam14", "FF-11-22-00", "", 1, False),  # other hardware
        ("fgw14_usb", "FF-80-80-00", "", 1, False),  # another type
        ("fam14", "FF-80-80-00", "", 2, False),  # two removed gateways fit
    ],
)
async def test_a_bus_is_only_given_back_when_that_is_certain(
    hass: HomeAssistant, model: str, base: str, bus_base: str, removed: int, restored: bool
) -> None:
    installation = await async_get_installation(hass)
    installation.data = normalize(_bus_with("old0", bus_base))
    for number in range(removed):
        old = _entry("FAM14", "fam14", "FF-80-80-00", 1, "on_demand")
        if number == 0:
            installation.data["buses"][0]["access"][0]["entry_id"] = old.entry_id
        else:
            installation.data["buses"][0]["access"].append(
                {"entry_id": old.entry_id, "via": "wired"}
            )
        installation.remove_entry(old)
    new = _entry("Neu", model, base, 1, "on_demand")
    installation.adopt_entry(new)
    access = installation.data["buses"][0]["access"]
    assert access == ([{"entry_id": new.entry_id, "via": "wired"}] if restored else [])


async def test_a_bus_shared_with_another_gateway_keeps_its_group(hass: HomeAssistant) -> None:
    installation = await async_get_installation(hass)
    installation.data = normalize(_bus_with("fgw"))
    old = _entry("FAM14", "fam14", "FF-80-80-00", 1, "on_demand")
    installation.data["buses"][0]["access"].append({"entry_id": old.entry_id, "via": "wired"})
    installation.remove_entry(old)
    installation.adopt_entry(
        MockConfigEntry(domain=DOMAIN, data={**old.data, "bus_group": "other"})
    )
    assert len(installation.data["buses"][0]["access"]) == 2
    assert installation.data["buses"][0]["bus_group"] == "b1"


async def test_a_running_bus_does_not_take_the_ids_of_a_removed_one(
    hass: HomeAssistant, bus, hass_storage
) -> None:
    e_fgw, _ = bus
    key = f"{DOMAIN}.senders.retired_bus"
    allocations = {"00-00-B0-07": {"owner": "device:x:central", "state": "blocked"}}
    hass_storage[key] = {"version": 1, "key": key, "data": {"allocations": allocations}}
    assert await hass.config_entries.async_reload(e_fgw.entry_id)
    await hass.async_block_till_done()
    assert e_fgw.runtime_data.bus.senders.pool.get(B0 + 7) is None
    assert key in hass_storage


def _switches(*numbers: int):
    return tuple(_subentry("switch", f"FF-9A-1C-{0x80 + n:02X}", f"Licht {n}") for n in numbers)


@pytest.mark.parametrize("bus", [(_switches(5, 6), ())], indirect=True)
async def test_only_a_device_that_loses_its_feedback_is_marked_missing(
    hass: HomeAssistant, bus
) -> None:
    """Missing: not in the list, an actuator, only reached by radio and not heard there."""
    radio = await FakeGateway(Protocol.ESP2).start()
    funk = _entry("Funk", "fam_usb", "FF-BB-00-00", radio.port, "always", _switches(2, 3, 4, 5, 9))
    funk.add_to_hass(hass)
    assert await hass.config_entries.async_setup(funk.entry_id)
    await hass.async_block_till_done()
    installation = await async_get_installation(hass)
    heard = {d.device_id & 0xFF: d for d in funk.runtime_data.devices.values()}[0x84]
    heard.stats.last_seen, heard.stats.gateway = time.time() - 3600, funk.entry_id
    wired = {d.device_id & 0xFF: d for d in bus[0].runtime_data.devices.values()}[0x86]
    wired.stats.last_seen, wired.stats.gateway = time.time(), bus[0].entry_id

    def reading(**values):
        devices = [
            {"address": 1, "channels": 8, "model": "FSR14-4x"},
            {"address": 9, "channels": 1, "model": "FGW14-USB"},
        ]
        return {"base_id": "FF-9A-1C-80", "time": 0, "devices": devices, **values}

    def marks() -> dict[int, str | None]:
        return {
            d["address"] + m["n"] - 1: m.get("feedback")
            for d in installation.fam14()["b"]["devices"]
            for m in d["matches"]
        }

    installation.fam14_read["b"] = reading(feedback_list=[1, 3])
    assert marks() == {
        2: "missing",
        3: "listed",
        4: "heard",  # not listed, yet it arrived by radio
        5: "wired",  # also on a bus gateway: that one gets it anyway
        6: "wired",
        9: None,  # a gateway: nothing to confirm
    }
    # long silent: what arrived back then says nothing about the list today
    heard.stats.last_seen = time.time() - 8 * 86400
    heard.stats.heard.clear()
    assert marks()[4] == "missing"
    # no list to go by: an old reading, one that could not be told, an empty list
    for unknown in ({}, {"feedback_list": None}, {"feedback_list": []}):
        installation.fam14_read["b"] = reading(**unknown)
        assert set(marks().values()) == {None}
    assert await hass.config_entries.async_unload(funk.entry_id)
    await radio.stop()


async def test_an_fsb14_v5_keeps_its_id_table_eight_rows_later() -> None:
    """Memory of an FSB14 V5.2 (135 rows), compared with what PCT14 shows as its ID table: the
    rows from 8 on are settings (times like 23:59), the table starts at row 16."""
    simulated = FakeBus()
    simulated.devices = {19: (2, 135, 0x08, bytes((0x04, 0x06, 0x52, 0x00)))}
    rows = {
        8: "0000173B0000173B",
        9: "0000173B00000000",
        11: "0000010000000000",
        12: "0007000000000000",
        17: "FFB744EE06500200",  # PCT14 entry 2
        22: "0181A01706020100",  # entry 7
        29: "FFB744DF001F0200",  # entry 14
    }
    for row, value in rows.items():
        simulated.memory[19, row] = bytes.fromhex(value)
    inventory = await read_bus(simulated.request, with_senders=True)
    assert [format_id(s.id) for s in inventory.senders[19]] == [
        "FF-B7-44-EE",
        "01-81-A0-17",
        "FF-B7-44-DF",
    ]


async def test_an_fms14_has_its_senders_read() -> None:
    simulated = FakeBus()
    simulated.devices = {5: (2, 127, 0x08, bytes((0x04, 0x03, 0x11, 0x00)))}
    simulated.memory[5, 12] = bytes.fromhex("FFB744B005020100")
    inventory = await read_bus(simulated.request, with_senders=True)
    assert [(s.row, format_id(s.id), s.key, s.function) for s in inventory.senders[5]] == [
        (12, "FF-B7-44-B0", 5, 2)
    ]
