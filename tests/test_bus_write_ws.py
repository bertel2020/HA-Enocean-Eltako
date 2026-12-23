"""The websocket command that writes senders into actuators over the bus, its guards and what
the panel gets to offer it."""

import asyncio
import copy
from types import SimpleNamespace

import pytest
from homeassistant.core import HomeAssistant

from custom_components.enocean_eltako import _async_unlock_bus
from custom_components.enocean_eltako import installation as installation_module
from custom_components.enocean_eltako.catalog import CATALOG, OPT_ROCKER_OFF, OPT_ROCKER_ON
from custom_components.enocean_eltako.hub import async_get_hub
from custom_components.enocean_eltako.installation import async_get_installation, ha_bus_entry
from custom_components.enocean_eltako.installation_data import blank_module
from custom_components.enocean_eltako.protocol import esp2
from custom_components.enocean_eltako.protocol.bus import fam
from custom_components.enocean_eltako.protocol.bus.fam import Discovery, Inventory
from custom_components.enocean_eltako.protocol.bus.write import layout_for

from .fake_bus import BASE_ID, FakeBus
from .test_bus_senders import _short_bus_confirmation, bus  # noqa: F401
from .test_devices import _subentry

pytestmark = pytest.mark.usefixtures("socket_enabled")

WRITE = "enocean_eltako/installation/write_senders"
STOP = "enocean_eltako/installation/stop_write"
SWITCH = "FE-DC-BA-98"  # a wall switch: no sender of Home Assistant
FSR = bytes((4, 0x01, 0x11, 0))
FSB = bytes((4, 0x06, 0x21, 0))
FUD = bytes((4, 0x04, 0x11, 0))
UNKNOWN = bytes((4, 0x06, 0x12, 0))  # an FSB14 version nobody has compared


def _device(model: str, address: int, title: str, profile: str, sender: str, **extra):
    senders = [{"profile": profile, "sender_id": sender}]
    device_id = f"FF-9A-1C-{0x80 + address:02X}"
    return _subentry(model, device_id, title, senders=senders, **extra)


DEVICES = (
    (),
    (
        _device(
            "switch",
            2,
            "Licht",
            "rocker",
            "00-00-B0-05",
            platform="light",
            rocker_on_button="a0",
            rocker_off_button="a1",
        ),
        _device("cover", 7, "Rollo", "controller", "00-00-B0-07"),
        _device("dimmer", 9, "Dimmer", "central", "00-00-B0-09"),
        _device(
            "switch",
            3,
            "Eigene Tasten",
            "rocker",
            "00-00-B0-08",
            platform="light",
            rocker_on_button="a0",
            rocker_off_button="b1",
        ),
    ),
)
with_devices = pytest.mark.parametrize("bus", [DEVICES], indirect=True)


def _target(address: int = 7, channels: int = 1, function: str = "rocker", key: int = 5):
    return {"address": address, "channels": channels, "function": function, "key": key}


@pytest.fixture
async def setup(hass: HomeAssistant, bus, monkeypatch, hass_ws_client):  # noqa: F811
    """A documented bus whose FAM14 was read, the FAM14 simulated, an admin's websocket."""
    e_fgw, e_fam = bus
    simulated = FakeBus()
    devices = {1: (4, FSR), 7: (2, FSB), 9: (1, FUD), 12: (2, UNKNOWN)}
    simulated.devices = {a: (n, 127, 8, model) for a, (n, model) in devices.items()}

    async def bus_request(raw, match, timeout):
        return await simulated.request(raw, match, timeout)

    monkeypatch.setattr(e_fam.runtime_data.gateway, "bus_request", bus_request)
    installation = await async_get_installation(hass)
    documented, reason = installation.set_bus(
        {"name": "Bus", "access": [{"entry_id": e_fam.entry_id, "via": "wired"}]}
    )
    assert documented is not None, reason
    found = tuple(Discovery(a, n, 127, False, model) for a, (n, model) in devices.items())
    installation.record_fam14(documented["id"], Inventory(BASE_ID, None, found, 0))
    client = await hass_ws_client(hass)
    ids = iter(range(1, 100))

    async def send(type_: str = WRITE, **fields) -> int:
        number = next(ids)
        msg = {"id": number, "type": type_, "bus_id": documented["id"]}
        if type_ == WRITE:
            msg |= {"sender": SWITCH, "targets": [_target()], "confirmed": True}
        await client.send_json({**msg, **fields})
        return number

    async def events() -> list[dict]:
        seen = []
        while not seen or seen[-1]["type"] not in ("done", "failed"):
            answer = await client.receive_json()
            if answer["type"] == "event":
                seen.append(answer["event"])
        return seen

    return SimpleNamespace(
        fgw=e_fgw,
        fam=e_fam,
        simulated=simulated,
        installation=installation,
        bus_id=documented["id"],
        client=client,
        send=send,
        events=events,
    )


async def _accepted(setup) -> None:
    answer = await setup.client.receive_json()
    assert answer["success"], answer


async def test_a_sender_is_written_and_logged(hass: HomeAssistant, setup, monkeypatch) -> None:
    simulated = setup.simulated
    group = setup.fam.runtime_data.bus.group
    held: list[bool] = []
    logged: list[list[str]] = []
    plain = simulated.request

    async def watched(raw, match, timeout):
        held.extend(not m.queue._running.is_set() for m in group.members)
        (frame,) = esp2.Esp2Decoder().feed(raw)
        if frame.org == esp2.BUS_WRITE:
            entries = setup.installation.bus_writes.entries(setup.bus_id)
            logged.append([e["status"] for e in entries])
        return await plain(raw, match, timeout)

    monkeypatch.setattr(simulated, "request", watched)
    await setup.send()
    await _accepted(setup)
    progress, done = await setup.events()

    assert progress == {"type": "progress", "index": 1, "total": 1, "address": 7}
    row = bytes.fromhex("FEDCBA9805020100")
    assert simulated.writes == [(7, 9, row)]
    assert logged == [["unconfirmed"]]  # announced before it was sent
    assert done["type"] == "done"
    assert done["results"] == [
        {
            "address": 7,
            "status": "done",
            "channels": {"1": "written"},
            "written": [{"row": 9, "bytes": row.hex().upper()}],
        }
    ]
    [entry] = setup.installation.bus_writes.entries(setup.bus_id)
    assert (entry["sender"], entry["address"], entry["row"], entry["status"]) == (
        SWITCH,
        7,
        9,
        "done",
    )
    fsb = next(d for d in done["fam14"][setup.bus_id]["devices"] if d["address"] == 7)
    assert [s["id"] for s in fsb["senders"]] == [SWITCH]  # the reading is up to date
    assert held and all(held)
    assert all(m.queue._running.is_set() for m in group.members)
    assert not simulated.locked
    await hass.async_block_till_done()
    assert not async_get_hub(hass).bus_read_lock.locked()


async def test_an_all_channels_function_has_one_result_for_all(setup) -> None:
    await setup.send(targets=[_target(channels=3, function="central")])
    await _accepted(setup)
    done = (await setup.events())[-1]
    assert done["results"][0]["channels"] == {"3": "written"}


@pytest.mark.parametrize(
    "target",
    [
        _target(address=8),  # inside the FSB14, not its address
        _target(address=40),  # nothing there
        _target(address=255),  # the FAM14
        _target(address=12),  # a version that cannot be written
        _target(function="nope"),
        _target(function="dim", key=0),  # not an FSB14 function
        _target(key=0),
        _target(channels=0),
        _target(channels=4),
        _target(channels=-1),
        _target(channels=1, function="central"),  # would act on both channels
    ],
)
async def test_an_invalid_target_is_refused_before_the_bus(setup, target) -> None:
    await setup.send(targets=[_target(), target])
    answer = await setup.client.receive_json()
    assert answer["error"]["code"] == "invalid_target"
    assert setup.simulated.requests == []


@pytest.mark.parametrize("sender", ["00-00-00-00", "FF-FF-FF-FF"])
async def test_no_sender_is_refused(setup, sender) -> None:
    await setup.send(sender=sender)
    assert (await setup.client.receive_json())["error"]["code"] == "invalid_target"
    assert setup.simulated.requests == []


async def test_a_bus_without_gateway_or_reading_is_refused(hass: HomeAssistant, setup) -> None:
    await setup.send(bus_id="nope")
    assert (await setup.client.receive_json())["error"]["code"] == "no_gateway"
    setup.installation.fam14_read.clear()
    await setup.send()
    assert (await setup.client.receive_json())["error"]["code"] == "no_reading"
    assert setup.simulated.requests == []


@pytest.mark.parametrize(
    "fields",
    [
        {"confirmed": False},
        {"targets": []},
        {"targets": [_target()] * 65},
        {"sender": "fedcba98"},
        {"confirmed": 1},  # only the boolean
        {"confirmed": "true"},
        {"targets": [_target(address=True)]},
        {"targets": [_target(channels=True)]},
        {"targets": [_target(key=True)]},
    ],
)
async def test_the_message_is_checked(setup, fields) -> None:
    await setup.send(**fields)
    assert (await setup.client.receive_json())["error"]["code"] == "invalid_format"
    assert setup.simulated.requests == []


async def test_the_confirmation_is_required(setup) -> None:
    await setup.client.send_json(
        {"id": 1, "type": WRITE, "bus_id": setup.bus_id, "sender": SWITCH, "targets": [_target()]}
    )
    assert (await setup.client.receive_json())["error"]["code"] == "invalid_format"
    assert setup.simulated.requests == []


async def test_only_an_administrator_may_write_or_stop(
    hass: HomeAssistant, setup, hass_ws_client, hass_read_only_access_token
) -> None:
    client = await hass_ws_client(hass, hass_read_only_access_token)
    msg = {"bus_id": setup.bus_id}
    write = {"sender": SWITCH, "targets": [_target()], "confirmed": True}
    await client.send_json({"id": 1, "type": WRITE, **msg, **write})
    assert (await client.receive_json())["error"]["code"] == "unauthorized"
    await client.send_json({"id": 2, "type": STOP, **msg})
    assert (await client.receive_json())["error"]["code"] == "unauthorized"
    assert setup.simulated.requests == []


async def test_nothing_is_written_while_the_bus_is_read(setup, monkeypatch) -> None:
    reading, go_on = asyncio.Event(), asyncio.Event()
    plain = setup.simulated.request

    async def slow(raw, match, timeout):
        reading.set()
        await go_on.wait()
        return await plain(raw, match, timeout)

    monkeypatch.setattr(setup.simulated, "request", slow)
    await setup.send("enocean_eltako/installation/read_fam14", opt_in=True)
    await _accepted(setup)
    await reading.wait()
    await setup.send()
    while (answer := await setup.client.receive_json())["type"] == "event":
        pass
    assert answer["error"]["code"] == "busy"
    go_on.set()
    assert (await setup.events())[-1]["type"] == "done"
    assert setup.simulated.writes == []


async def test_another_bus_behind_the_fam14_fails(setup) -> None:
    setup.installation.fam14_read[setup.bus_id]["base_id"] = "FF-80-00-00"
    await setup.send()
    await _accepted(setup)
    assert await setup.events() == [{"type": "failed", "code": "other_bus"}]
    assert setup.simulated.writes == []
    assert not setup.simulated.locked


def _stop_at_the_first_actuator(setup, monkeypatch) -> tuple[asyncio.Event, asyncio.Event]:
    """Hold the discovery of address 7 until told to go on."""
    reached, go_on = asyncio.Event(), asyncio.Event()
    plain = setup.simulated.request

    async def held(raw, match, timeout):
        if raw == fam.discovery_request(7):
            reached.set()
            await go_on.wait()
        return await plain(raw, match, timeout)

    monkeypatch.setattr(setup.simulated, "request", held)
    return reached, go_on


TWO = [_target(), _target(address=1, key=6)]


async def test_stopping_takes_effect_between_actuators(setup, monkeypatch) -> None:
    reached, go_on = _stop_at_the_first_actuator(setup, monkeypatch)
    writing = await setup.send(targets=TWO)
    await _accepted(setup)
    await reached.wait()
    await setup.send(STOP)
    while (answer := await setup.client.receive_json())["id"] == writing:
        pass
    assert answer["result"] == {"stopping": True}
    go_on.set()
    done = (await setup.events())[-1]
    assert [r["status"] for r in done["results"]] == ["done", "not_run"]
    assert done["results"][1]["channels"] == {"1": "not_run"}
    assert [w[0] for w in setup.simulated.writes] == [7]
    assert not setup.simulated.locked


async def test_stopping_without_a_write_says_so(setup) -> None:
    await setup.send(STOP)
    assert (await setup.client.receive_json())["result"] == {"stopping": False}


async def test_unsubscribing_stops_but_does_not_cancel(
    hass: HomeAssistant, setup, monkeypatch
) -> None:
    reached, go_on = _stop_at_the_first_actuator(setup, monkeypatch)
    writing = await setup.send(targets=TWO)
    await _accepted(setup)
    await reached.wait()
    task = setup.fam.runtime_data.bus_read
    await setup.client.send_json({"id": 90, "type": "unsubscribe_events", "subscription": writing})
    while (answer := await setup.client.receive_json())["id"] != 90:
        pass
    assert answer["success"]
    assert not task.done()
    go_on.set()
    await task
    assert [w[0] for w in setup.simulated.writes] == [7]
    assert [e["status"] for e in setup.installation.bus_writes.entries(setup.bus_id)] == ["done"]
    assert not setup.simulated.locked


async def test_an_unload_cancels_the_write_and_unlocks(
    hass: HomeAssistant, setup, monkeypatch
) -> None:
    sending = asyncio.Event()
    plain = setup.simulated.request

    async def lost(raw, match, timeout):
        answer = await plain(raw, match, timeout)
        (frame,) = esp2.Esp2Decoder().feed(raw)
        if frame.org == esp2.BUS_WRITE:
            sending.set()
            await asyncio.sleep(60)
        return answer

    monkeypatch.setattr(setup.simulated, "request", lost)
    await setup.send()
    await _accepted(setup)
    await sending.wait()
    assert await hass.config_entries.async_unload(setup.fam.entry_id)
    # the panel must not wait for ever: it is told that the result is unknown
    assert (await setup.events())[-1] == {"type": "failed", "code": "cancelled"}
    assert not setup.simulated.locked
    assert not async_get_hub(hass).bus_read_lock.locked()
    [entry] = setup.installation.bus_writes.entries(setup.bus_id)
    assert entry["status"] == "unconfirmed"


async def test_progress_that_fails_does_not_end_the_write(setup, monkeypatch) -> None:
    from homeassistant.components import websocket_api

    plain = websocket_api.event_message

    def broken(number, event):
        if event["type"] == "progress":
            raise RuntimeError("no panel")
        return plain(number, event)

    monkeypatch.setattr(websocket_api, "event_message", broken)
    await setup.send()
    await _accepted(setup)
    assert [e["type"] for e in await setup.events()] == ["done"]
    assert len(setup.simulated.writes) == 1


async def test_a_result_that_cannot_be_sent_fails(setup, monkeypatch) -> None:
    def broken() -> dict:
        raise RuntimeError("no payload")

    monkeypatch.setattr(setup.installation, "payload", broken)
    await setup.send()
    await _accepted(setup)
    assert (await setup.events())[-1] == {"type": "failed", "code": "other"}
    assert len(setup.simulated.writes) == 1


async def test_no_background_unlock_while_the_bus_is_in_use(
    hass: HomeAssistant, setup, monkeypatch
) -> None:
    import custom_components.enocean_eltako as integration

    monkeypatch.setattr(integration, "UNLOCK_WAIT", 0.01)
    hub = async_get_hub(hass)
    async with hub.bus_read_lock:
        hub.locked_buses.add(setup.fam.entry_id)
        _async_unlock_bus(hass, setup.fam)
        await asyncio.sleep(0.05)
        assert setup.simulated.requests == []
    for _ in range(100):
        if not hub.locked_buses:
            break
        await asyncio.sleep(0.01)
    assert not hub.locked_buses
    assert [r.org for r in setup.simulated.requests] == [esp2.BUS_LOCK]


# ---- senders of Home Assistant ----------------------------------------------------------------


@pytest.mark.parametrize(
    ("on", "off", "expected"),
    [
        ("a0", "a1", ("rocker", 5)),
        ("b0", "b1", ("rocker", 6)),
        ("a0", "b1", None),
        ("a0", "a0", None),
        ("a1", "a0", None),
    ],
)
def test_only_a_plain_rocker_can_be_written(on, off, expected) -> None:
    device = SimpleNamespace(
        model=CATALOG["switch"], options={OPT_ROCKER_ON: on, OPT_ROCKER_OFF: off}
    )
    assert ha_bus_entry(device, "rocker", layout_for(FSR, 4)) == expected


@pytest.mark.parametrize(
    ("profile", "model", "channels", "expected"),
    [
        ("central", FUD, 1, ("dim", 0)),
        ("central", FSR, 4, None),
        ("central", FSB, 2, None),
        ("controller", FSB, 2, ("controller", 0)),
        ("controller", FUD, 1, None),
        ("direction_rocker", FSB, 2, None),
        ("rocker", FUD, 1, ("rocker", 5)),
    ],
)
def test_the_entry_of_a_sender_profile(profile, model, channels, expected) -> None:
    device = SimpleNamespace(model=CATALOG["switch"], options={})
    assert installation_module.ha_bus_entry(device, profile, layout_for(model, channels)) == (
        expected
    )


@with_devices
@pytest.mark.parametrize(
    ("sender", "target"),
    [
        ("00-00-B0-05", _target(address=1, channels=2)),  # Licht: address 2
        ("00-00-B0-07", _target(function="controller", key=0)),
        ("00-00-B0-09", _target(address=9, function="dim", key=0)),
    ],
)
async def test_a_sender_of_home_assistant_goes_to_its_device(setup, sender, target) -> None:
    await setup.send(sender=sender, targets=[target])
    await _accepted(setup)
    assert (await setup.events())[-1]["results"][0]["status"] == "done"
    assert len(setup.simulated.writes) == 1


@with_devices
@pytest.mark.parametrize(
    ("sender", "target", "code"),
    [
        ("00-00-B0-05", _target(address=1, channels=1), "ha_sender_foreign"),  # channel
        ("00-00-B0-05", _target(address=1, channels=6), "ha_sender_foreign"),  # two channels
        ("00-00-B0-05", _target(), "ha_sender_foreign"),  # another actuator
        ("00-00-B0-70", _target(), "ha_sender_foreign"),  # in the pool, no device has it
        ("00-00-B0-05", _target(address=1, channels=2, key=6), "invalid_target"),
        ("00-00-B0-08", _target(address=1, channels=4), "invalid_target"),  # own buttons
    ],
)
async def test_a_sender_of_home_assistant_goes_nowhere_else(setup, sender, target, code) -> None:
    await setup.send(sender=sender, targets=[target])
    assert (await setup.client.receive_json())["error"]["code"] == code
    assert setup.simulated.requests == []


@with_devices
async def test_a_sender_of_a_gateway_that_is_not_loaded_is_refused(
    hass: HomeAssistant, setup
) -> None:
    hass.config_entries.async_add_subentry(
        setup.fgw,
        _as_subentry(_device("switch", 30, "Weg", "rocker", "FE-DC-BA-98", platform="light")),
    )
    await hass.async_block_till_done()
    assert await hass.config_entries.async_unload(setup.fgw.entry_id)
    await setup.send()
    assert (await setup.client.receive_json())["error"]["code"] == "ha_sender_foreign"
    assert setup.simulated.requests == []


def _as_subentry(data):
    from types import MappingProxyType

    from homeassistant.config_entries import ConfigSubentry

    return ConfigSubentry(**{**data, "data": MappingProxyType(data["data"])})


# ---- what the panel gets ------------------------------------------------------------------------


async def test_the_reading_says_what_can_be_written(setup) -> None:
    devices = setup.installation.payload()["fam14"][setup.bus_id]["devices"]
    by_address = {d["address"]: d["write"] for d in devices}
    assert by_address[12] is None
    assert by_address[1] == {
        "channels": 4,
        "functions": [
            {"id": "rocker", "number": 2, "keys": [5, 6], "all_channels": False},
            {"id": "rocker_bottom", "number": 3, "keys": [5, 6], "all_channels": False},
        ],
    }
    assert [f["id"] for f in by_address[7]["functions"]] == [
        "rocker",
        "rocker_bottom",
        "central",
        "window",
        "controller",
    ]


@with_devices
async def test_the_gateway_list_says_where_a_sender_goes(setup) -> None:
    await setup.client.send_json({"id": 50, "type": "enocean_eltako/gateways"})
    gateways = (await setup.client.receive_json())["result"]
    teach = {
        d["device"]: d["teach"][0]["bus"] for g in gateways for d in g.get("radio_devices", [])
    }
    here = {"bus_id": setup.bus_id}
    assert teach == {
        "Licht": {**here, "address": 1, "channels": 2, "function": "rocker", "key": 5},
        "Rollo": {**here, "address": 7, "channels": 1, "function": "controller", "key": 0},
        "Dimmer": {**here, "address": 9, "channels": 1, "function": "dim", "key": 0},
        "Eigene Tasten": None,
    }


async def test_a_reloaded_bus_gateway_is_held_until_the_reading_ends(
    hass: HomeAssistant, setup, monkeypatch
) -> None:
    reading, go_on = asyncio.Event(), asyncio.Event()
    plain = setup.simulated.request

    async def slow(raw, match, timeout):
        reading.set()
        await go_on.wait()
        return await plain(raw, match, timeout)

    monkeypatch.setattr(setup.simulated, "request", slow)
    await setup.send("enocean_eltako/installation/read_fam14", opt_in=True)
    await _accepted(setup)
    await reading.wait()
    await hass.config_entries.async_reload(setup.fgw.entry_id)
    assert not setup.fgw.runtime_data.queue._running.is_set()
    go_on.set()
    assert (await setup.events())[-1]["type"] == "done"
    assert setup.fgw.runtime_data.queue._running.is_set()


async def test_a_device_list_reading_keeps_the_senders_read_before(setup) -> None:
    installation, bus_id = setup.installation, setup.bus_id
    old = installation.fam14_read[bus_id]
    device = next(d for d in old["devices"] if d["address"] == 7)
    device["senders"] = [{"id": SWITCH, "key": 5, "function": 2, "channels": 1}]
    device["senders_complete"] = True
    found = Discovery(7, 2, 127, False, FSB)
    installation.record_fam14(bus_id, Inventory(BASE_ID, None, (found,), 0))
    [again] = installation.fam14_read[bus_id]["devices"]
    assert again["senders"] == device["senders"]
    assert again["senders_time"] == old["time"]
    installation.record_fam14(bus_id, Inventory(BASE_ID + 0x80, None, (found,), 0))
    [other] = installation.fam14_read[bus_id]["devices"]
    assert "senders" not in other  # another bus behind the FAM14


async def test_an_import_drops_the_readings_of_buses_that_are_gone(setup) -> None:
    installation, bus_id = setup.installation, setup.bus_id
    block = copy.deepcopy(installation.data)
    block["buses"][0]["id"] = "other"
    for module in block["modules"]:
        module["bus"] = "other"
    assert installation.import_block(block, {}, overwrite=True)
    assert bus_id not in installation.fam14_read


async def test_the_read_senders_go_when_the_type_of_a_module_changes(setup) -> None:
    installation = setup.installation
    module, reason = installation.set_module(
        blank_module(setup.bus_id, type="FSB14", first_address=7) | {"id": None}
    )
    assert module is not None, reason
    stored = next(m for m in installation.data["modules"] if m["id"] == module["id"])
    stored.update(taught=[{"id": SWITCH, "key": 5, "function": 2, "channels": 1}])
    changed, reason = installation.set_module({**stored, "type": "FSR14-2x"})
    assert changed is not None, reason
    assert changed["taught"] == []
