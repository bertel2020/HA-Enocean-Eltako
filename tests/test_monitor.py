"""Telegram monitor in HA: websocket, capture service, diagnostics."""

import asyncio
import json
import time
from datetime import timedelta
from pathlib import Path

import pytest
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_fire_time_changed,
)

from custom_components.enocean_eltako.const import DOMAIN
from custom_components.enocean_eltako.diagnostics import async_get_config_entry_diagnostics
from custom_components.enocean_eltako.protocol import esp2
from custom_components.enocean_eltako.protocol.ids import parse_id
from custom_components.enocean_eltako.protocol.models import Protocol
from custom_components.enocean_eltako.protocol.sender_pool import SenderState
from custom_components.enocean_eltako.protocol.telegram import RadioTelegram, Rorg

from .fake_gateway import FakeGateway

pytestmark = pytest.mark.usefixtures("socket_enabled")

SWITCH = esp2.Esp2Frame(esp2.HSeq.RRT, 0x05, bytes([0x70, 0, 0, 0]), 0x00216343, 0x30).encode()


@pytest.fixture
async def setup(hass: HomeAssistant):
    server = await FakeGateway(Protocol.ESP2).start()
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="Eltako FAM-USB FF-B7-44-80",
        unique_id="FF-B7-44-80",
        data={
            "model": "fam_usb",
            "device": {"type": "tcp", "host": "127.0.0.1", "port": server.port},
            "base_id": "FF-B7-44-80",
        },
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await server.connected.wait()
    yield entry, server
    await hass.config_entries.async_unload(entry.entry_id)
    await server.stop()


async def _until(predicate) -> None:
    for _ in range(100):
        if predicate():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("condition not met")


async def test_websocket_streams_history_and_live(hass: HomeAssistant, setup, hass_ws_client):
    entry, server = setup
    monitor = entry.runtime_data.hub.monitor
    server.push(SWITCH)
    await _until(lambda: monitor.history(entry.entry_id))

    client = await hass_ws_client(hass)
    await client.send_json(
        {
            "id": 1,
            "type": "enocean_eltako/telegrams/subscribe",
            "entry_id": entry.entry_id,
            "history": 10,
        }
    )
    assert (await client.receive_json())["success"]
    first = await client.receive_json()
    assert first["event"]["sender"] == "00-21-63-43"
    assert first["event"]["dir"] == "rx"
    assert first["event"]["history"] is True

    await entry.runtime_data.queue.submit(RadioTelegram(Rorg.RPS, b"\x30", 0xFFB74481, 0x30))
    live = await client.receive_json()
    assert live["event"]["dir"] == "tx"
    assert live["event"]["sender"] == "FF-B7-44-81"
    assert "history" not in live["event"]


async def test_capture_writes_jsonl(hass: HomeAssistant, setup, tmp_path: Path):
    entry, server = setup
    hass.config.config_dir = str(tmp_path)
    response = await hass.services.async_call(
        DOMAIN, "capture", {"duration": 5}, blocking=True, return_response=True
    )
    server.push(SWITCH)
    await _until(lambda: entry.runtime_data.hub.monitor.history(entry.entry_id))
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=6))
    await hass.async_block_till_done()
    lines = Path(response["path"]).read_text().splitlines()
    assert Path(response["path"]).parent == tmp_path / DOMAIN
    assert json.loads(lines[0])["data"] == "70"


async def test_capture_rejects_an_unknown_gateway_and_never_reuses_a_file(
    hass: HomeAssistant, setup, tmp_path: Path
):
    from homeassistant.exceptions import ServiceValidationError

    entry, _server = setup
    hass.config.config_dir = str(tmp_path)
    with pytest.raises(ServiceValidationError):  # a typo would record nothing, silently
        await hass.services.async_call(
            DOMAIN,
            "capture",
            {"duration": 5, "config_entry_id": "nope"},
            blocking=True,
            return_response=True,
        )
    paths = set()
    for _ in range(3):  # three captures started at once get three files
        response = await hass.services.async_call(
            DOMAIN,
            "capture",
            {"duration": 5, "config_entry_id": entry.entry_id},
            blocking=True,
            return_response=True,
        )
        paths.add(response["path"])
    assert len(paths) == 3
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=6))
    await hass.async_block_till_done()
    assert all(Path(p).exists() for p in paths)


async def test_diagnostics(hass: HomeAssistant, setup):
    entry, server = setup
    server.push(SWITCH)
    await _until(lambda: entry.runtime_data.gateway.telegrams_received)
    diag = await async_get_config_entry_diagnostics(hass, entry)
    assert diag["gateway"]["connected"] is True
    assert diag["gateway"]["telegrams_received"] == 1
    assert diag["dispatcher"]["received"] >= 1
    assert diag["send_queue"]["length"] == 0
    assert diag["sender_pool"]["start"] == "FF-B7-44-81"
    assert diag["telegrams"][-1]["sender"] == "00-21-63-43"
    assert diag["entry"]["data"]["device"]["host"] == "**REDACTED**"
    assert diag["gateway"]["connection"].startswith("**REDACTED**:")


async def test_websocket_describes_devices_and_teach_ins(hass: HomeAssistant, hass_ws_client):
    from homeassistant.config_entries import ConfigSubentryData

    from custom_components.enocean_eltako.protocol.eep.teach_in import encode_teach_in_4bs

    server = await FakeGateway(Protocol.ESP2).start()
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="FAM-USB Keller",
        unique_id="FF-B7-44-80",
        data={
            "model": "fam_usb",
            "device": {"type": "tcp", "host": "127.0.0.1", "port": server.port},
            "base_id": "FF-B7-44-80",
        },
        options={"message_delay": 0},
        subentries_data=[
            ConfigSubentryData(
                data={
                    "schema": 2,
                    "model": "switch",
                    "device_id": "05-10-A2-B3",
                    "senders": [{"profile": "central", "sender_id": "FF-B7-44-81"}],
                },
                subentry_type="device",
                title="Licht Diele",
                unique_id="05-10-A2-B3",
            ),
            ConfigSubentryData(
                data={"schema": 2, "model": "temp_humidity", "device_id": "01-82-0A-11"},
                subentry_type="device",
                title="Bad",
                unique_id="01-82-0A-11",
            ),
        ],
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await server.connected.wait()
    client = await hass_ws_client(hass)
    await client.send_json({"id": 1, "type": "enocean_eltako/telegrams/subscribe"})
    assert (await client.receive_json())["success"]

    server.push(
        esp2.Esp2Frame(esp2.HSeq.RRT, 0x05, bytes([0x70, 0, 0, 0]), 0x0510A2B3, 0x30).encode()
    )
    event = (await client.receive_json())["event"]
    assert event["gateway_name"] == "FAM-USB Keller"
    assert event["device"] == "Licht Diele"
    light = next(s for s in entry.subentries.values() if s.title == "Licht Diele")
    assert event["device_key"] == light.subentry_id
    from homeassistant.helpers import device_registry as dr

    page = dr.async_get(hass).async_get_device_by_identifier(
        (DOMAIN, "FF-B7-44-80_05-10-A2-B3"), entry.entry_id
    )
    assert page is not None and event["ha_device"] == page.id
    assert event["values"] == {"on": True, "channel": 1}
    assert "model" not in event  # the radio does not tell which of the FSRs it is
    assert event["models"] == ["FSR61", "FSR14", "FL62", "FSR71"]
    assert event["fields"] == [  # no sensors: the raw values
        {"label": "on", "value": True, "unit": None},
        {"label": "channel", "value": 1, "unit": None},
    ]

    climate = esp2.Esp2Frame(esp2.HSeq.RRT, 0x07, bytes.fromhex("007D7D08"), 0x01820A11)
    server.push(climate.encode())
    event = (await client.receive_json())["event"]
    assert event["fields"] == [
        {"label": "Temperature", "value": 20.0, "unit": "°C"},
        {"label": "Humidity", "value": 50.0, "unit": "%"},
    ]

    server.push(
        esp2.Esp2Frame(esp2.HSeq.RRT, 0x07, encode_teach_in_4bs("A5-02-05"), 0x01A0B0C0).encode()
    )
    event = (await client.receive_json())["event"]
    assert "device" not in event
    assert event["teach_in"] == "A5-02-05"

    # a known device whose model cannot read a telegram is told which models can
    server.push(esp2.Esp2Frame(esp2.HSeq.RRT, 0xD2, bytes.fromhex("0460E400"), 0x0510A2B3).encode())
    event = (await client.receive_json())["event"]
    assert event["device"] == "Licht Diele" and "values" not in event
    assert "Permundo PSC132, PSC234" in event["fits"]
    assert not any("FSR61" in model for model in event["fits"])  # its own model is no hint

    # an unknown 1BS contact fits one profile; a 4BS data telegram fits too many to say
    server.push(
        esp2.Esp2Frame(esp2.HSeq.RRT, 0x06, bytes([0x09, 0, 0, 0]), 0x01A0B0C1, 0x00).encode()
    )
    event = (await client.receive_json())["event"]
    assert "device" not in event
    assert event["candidates"] == ["D5-00-01:std"]
    server.push(esp2.Esp2Frame(esp2.HSeq.RRT, 0x07, bytes.fromhex("00000009"), 0x01A0B0C2).encode())
    event = (await client.receive_json())["event"]
    assert "candidates" not in event and "teach_in" not in event

    # a press telegram of an unknown rocker names the rocker profile first
    server.push(
        esp2.Esp2Frame(esp2.HSeq.RRT, 0x05, bytes([0x10, 0, 0, 0]), 0x0029CE04, 0x30).encode()
    )
    event = (await client.receive_json())["event"]
    assert "device" not in event
    assert event["candidates"][0] == "F6-02-01:std"

    await entry.runtime_data.queue.submit(RadioTelegram(Rorg.BS4, bytes(4), 0xFFB74481))
    event = (await client.receive_json())["event"]
    assert (event["dir"], event["device"], event["profile"]) == ("tx", "Licht Diele", "central")
    assert event["device_key"] == light.subentry_id  # the answer pairs with this command
    assert "fields" not in event  # four zero bytes are no command of the central sender

    # a command we sent is read like the telegram it was built as
    await entry.runtime_data.queue.submit(
        RadioTelegram(Rorg.BS4, bytes.fromhex("02320009"), 0xFFB74481)
    )
    event = (await client.receive_json())["event"]
    assert event["eep"] == "A5-38-08:eltako"
    assert event["fields"] == [
        {"label": "on", "value": True, "unit": None},
        {"label": "dim", "value": 50, "unit": "%"},
    ]

    await client.send_json({"id": 2, "type": "enocean_eltako/gateways"})
    (status,) = (await client.receive_json())["result"]
    assert status["entry_id"] == entry.entry_id
    assert (status["title"], status["model"], status["base_id"]) == (
        "FAM-USB Keller",
        "Eltako FAM-USB",
        "FF-B7-44-80",
    )
    assert status["loaded"] and status["connected"]
    assert (status["telegrams"], status["devices"], status["queue"]) == (7, 2, 0)
    assert status["per_minute"] == 7
    await hass.config_entries.async_unload(entry.entry_id)
    await server.stop()


async def test_websocket_sends_only_from_a_device_sender(hass: HomeAssistant, hass_ws_client):
    from homeassistant.config_entries import ConfigSubentryData

    server = await FakeGateway(Protocol.ESP2).start()
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="FAM-USB",
        unique_id="FF-B7-44-80",
        data={
            "model": "fam_usb",
            "device": {"type": "tcp", "host": "127.0.0.1", "port": server.port},
            "base_id": "FF-B7-44-80",
        },
        options={"message_delay": 0},
        subentries_data=[
            ConfigSubentryData(
                data={
                    "schema": 2,
                    "model": "switch",
                    "device_id": "05-10-A2-B3",
                    "senders": [{"profile": "central", "sender_id": "FF-B7-44-81"}],
                },
                subentry_type="device",
                title="Licht Diele",
                unique_id="05-10-A2-B3",
            ),
        ],
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await server.connected.wait()
    client = await hass_ws_client(hass)

    await client.send_json({"id": 1, "type": "enocean_eltako/gateways"})
    (status,) = (await client.receive_json())["result"]
    assert status["senders"] == [
        {"id": "FF-B7-44-81", "device": "Licht Diele", "profile": "central"}
    ]
    # the device page lists the type and the EEP it speaks
    from homeassistant.helpers import device_registry as dr

    registered = dr.async_get(hass).async_get_device_by_identifier(
        (DOMAIN, "FF-B7-44-80_05-10-A2-B3"), entry.entry_id
    )
    assert (
        registered is not None and registered.model == "M5-38-08"
    )  # several FSRs: the EEP is all we know, and it is not repeated as the model ID
    assert registered.model_id is None
    from homeassistant.helpers import entity_registry as er

    registered_entities = er.async_entries_for_device(er.async_get(hass), registered.id)
    # configured devices for the panel's "not heard" list: nothing heard yet
    assert status["radio_devices"] == [
        {
            "id": "05-10-A2-B3",
            "device": "Licht Diele",
            "last_seen": None,
            "silent": False,
            "eep": "M5-38-08:eltako",
            "model": "",
            "models": ["FSR61", "FSR14", "FL62", "FSR71"],
            "category": "lighting",
            "area": None,
            "entities": 2,  # without the disabled lock switch and teach-in button
            "entity_ids": [e.entity_id for e in registered_entities if e.entity_category is None],
            "ha_device": registered.id,
            "labels": [],
            "disabled": False,
            "key": next(iter(entry.subentries)),
            "note_key": "05-10-A2-B3",
            "kind": "switch",
            "on_bus": False,
            "teach": [{"profile": "central", "id": "FF-B7-44-81", "ute": False, "bus": None}],
        }
    ]
    # senders hidden from discovery: the panel does not offer them as new devices
    assert status["hidden"] == []
    assert abs(status["server_time"] - time.time()) < 5

    async def send(msg_id: int, **fields):
        base = {"type": "enocean_eltako/send", "entry_id": entry.entry_id, "rorg": "F6"}
        await client.send_json({"id": msg_id, **base, **fields})
        return await client.receive_json()

    ok = await send(2, sender="FF-B7-44-81", data="70", status="30")
    assert ok["success"] and ok["result"]["result"] == "sent"
    history = entry.runtime_data.hub.monitor.history(entry.entry_id)
    assert [(e.direction, e.telegram.sender, e.telegram.data) for e in history] == [
        ("tx", 0xFFB74481, b"\x70")
    ]

    # a free pool ID, a foreign ID, a wrong length and bad hex are refused
    for msg_id, fields, code in (
        (3, {"sender": "FF-B7-44-90", "data": "70"}, "invalid_sender"),
        (4, {"sender": "01-02-03-04", "data": "70"}, "invalid_sender"),
        (5, {"sender": "FF-B7-44-81", "data": "7000"}, "invalid_length"),
        (6, {"sender": "FF-B7-44-81", "data": "7"}, "invalid_format"),
    ):
        reply = await send(msg_id, **fields)
        assert not reply["success"] and reply["error"]["code"] == code
    assert len(entry.runtime_data.hub.monitor.history(entry.entry_id)) == 1

    # "teach in" from the panel: the device's teach-in telegram from its sender ID
    teach = {"type": "enocean_eltako/teach_in", "entry_id": entry.entry_id}
    await client.send_json(
        {"id": 7, **teach, "device": next(iter(entry.subentries)), "profile": "central"}
    )
    reply = await client.receive_json()
    assert reply["success"] and reply["result"] == {"ute": False, "window": 0}
    await hass.async_block_till_done()
    history = entry.runtime_data.hub.monitor.history(entry.entry_id)
    assert len(history) == 2 and history[-1].telegram.sender == 0xFFB74481
    for msg_id, fields, code in (
        (8, {"device": next(iter(entry.subentries)), "profile": "rocker"}, "unknown_sender"),
        (9, {"device": "nope", "profile": "central"}, "unknown_sender"),
        (10, {"entry_id": "nope", "device": "x", "profile": "central"}, "not_found"),
    ):
        await client.send_json({"id": msg_id, **teach, **fields})
        reply = await client.receive_json()
        assert not reply["success"] and reply["error"]["code"] == code
    entry.runtime_data.hub.hidden[entry.entry_id] = {0x0199887F}
    await client.send_json({"id": 100, "type": "enocean_eltako/gateways"})
    (status,) = (await client.receive_json())["result"]
    assert status["hidden"] == ["01-99-88-7F"]
    await hass.config_entries.async_unload(entry.entry_id)
    await server.stop()


async def test_websocket_lists_and_frees_sender_ids(hass: HomeAssistant, hass_ws_client):
    from homeassistant.config_entries import ConfigSubentryData

    server = await FakeGateway(Protocol.ESP2).start()
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="FAM-USB",
        unique_id="FF-B7-44-80",
        data={
            "model": "fam_usb",
            "device": {"type": "tcp", "host": "127.0.0.1", "port": server.port},
            "base_id": "FF-B7-44-80",
        },
        subentries_data=[
            ConfigSubentryData(
                data={
                    "schema": 2,
                    "model": "switch",
                    "device_id": "05-10-A2-B3",
                    "senders": [{"profile": "central", "sender_id": "FF-B7-44-81"}],
                },
                subentry_type="device",
                title="Licht Diele",
                unique_id="05-10-A2-B3",
            ),
        ],
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await server.connected.wait()
    pool = entry.runtime_data.senders.pool
    pool.assign(0xFFB74481, "device:05-10-A2-B3:central")
    pool.assign(0xFFB74482, "device:gone:controller")
    pool.release(0xFFB74482)
    client = await hass_ws_client(hass)

    await client.send_json({"id": 1, "type": "enocean_eltako/sender_pools"})
    (result,) = (await client.receive_json())["result"]
    assert (result["id"], result["kind"], result["title"]) == (
        f"radio:{entry.entry_id}",
        "radio",
        "FAM-USB",
    )
    assert (result["start"], result["end"], result["size"]) == ("FF-B7-44-81", "FF-B7-44-FF", 127)
    assert result["free"] == 125
    assert result["first"] == 0xFFB74481
    assert result["next_free"] == "FF-B7-44-83"
    assert result["unavailable"] == []
    assert result["rows"] == [
        {
            "id": "FF-B7-44-81",
            "decimal": 0xFFB74481,
            "device": "Licht Diele",
            "ref": "05-10-A2-B3",
            "profile": "central",
            "state": "assigned",
            "external": False,
        },
        {
            "id": "FF-B7-44-82",
            "decimal": 0xFFB74482,
            "device": None,
            "ref": "gone",
            "profile": "controller",
            "state": "blocked",
            "external": False,
        },
    ]

    async def free(msg_id: int, sender: str, pool_id: str | None = None):
        await client.send_json(
            {
                "id": msg_id,
                "type": "enocean_eltako/sender_pools/free",
                "pool": pool_id or result["id"],
                "sender": sender,
            }
        )
        return await client.receive_json()

    # an assigned ID, an unused one, bad input and an unknown pool are refused
    for msg_id, sender, pool_id, code in (
        (2, "FF-B7-44-81", None, "not_blocked"),
        (3, "FF-B7-44-90", None, "not_blocked"),
        (4, "nope", None, "invalid_id"),
        (5, "FF-B7-44-82", "radio:unknown", "not_found"),
    ):
        reply = await free(msg_id, sender, pool_id)
        assert not reply["success"] and reply["error"]["code"] == code
    assert pool.get(0xFFB74482) is not None

    assert (await free(6, "FF-B7-44-82"))["success"]
    assert pool.get(0xFFB74482) is None and pool.get(0xFFB74481) is not None

    async def free_all(msg_id: int, **extra):
        await client.send_json(
            {
                "id": msg_id,
                "type": "enocean_eltako/sender_pools/free_all",
                "pool": result["id"],
                **extra,
            }
        )
        return await client.receive_json()

    # a listed assigned ID refuses the whole request, nothing is freed
    for sender in (0xFFB74483, 0xFFB74484):
        pool.assign(sender, f"device:gone{sender}:controller")
        pool.release(sender)
    reply = await free_all(7, senders=["FF-B7-44-83", "FF-B7-44-81"])
    assert not reply["success"] and reply["error"]["code"] == "not_blocked"
    assert pool.get(0xFFB74483) is not None
    reply = await free_all(8, senders=["nope"])
    assert not reply["success"] and reply["error"]["code"] == "invalid_id"
    # the listed ones only, then all that are left
    reply = await free_all(9, senders=["FF-B7-44-83"])
    assert reply["result"] == {"freed": 1}
    assert pool.get(0xFFB74483) is None and pool.get(0xFFB74484) is not None
    reply = await free_all(10)
    assert reply["result"] == {"freed": 1}
    assert pool.get(0xFFB74484) is None and pool.get(0xFFB74481) is not None
    reply = await free_all(11)
    assert reply["result"] == {"freed": 0}
    await hass.config_entries.async_unload(entry.entry_id)
    await server.stop()


async def test_panel_registered_with_frontend(hass: HomeAssistant):
    from unittest.mock import AsyncMock, MagicMock, patch

    from custom_components.enocean_eltako import panel

    hass.http = MagicMock(async_register_static_paths=AsyncMock())
    hass.config.components.add("frontend")
    with patch.object(panel.panel_custom, "async_register_panel", AsyncMock()) as register:
        await panel.async_register_panel(hass)
    kwargs = register.call_args.kwargs
    assert kwargs["frontend_url_path"] == "enocean-eltako"
    assert kwargs["require_admin"] is True
    assert kwargs["module_url"].startswith("/enocean_eltako_static/monitor-panel.js?v=")
    assert panel.PANEL_FILE.is_file()


async def test_websocket_device_details(hass: HomeAssistant, hass_ws_client) -> None:
    """The devices view opens a row: what is known of the device, as the panel shows it."""
    from homeassistant.config_entries import ConfigSubentryData

    server = await FakeGateway(Protocol.ESP2).start()
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="FAM-USB Keller",
        unique_id="FF-B7-44-80",
        data={
            "model": "fam_usb",
            "device": {"type": "tcp", "host": "127.0.0.1", "port": server.port},
            "base_id": "FF-B7-44-80",
        },
        options={"message_delay": 0},
        subentries_data=[
            ConfigSubentryData(
                data={
                    "schema": 4,
                    "model": "switch",
                    "device_id": "05-10-A2-B3",
                    "senders": [{"profile": "central", "sender_id": "FF-B7-44-81"}],
                    "platform": "light",
                    "invert": False,
                    "model_name": "FSR14-4x",
                },
                subentry_type="device",
                title="Licht Diele",
                unique_id="05-10-A2-B3",
            ),
        ],
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await server.connected.wait()
    client = await hass_ws_client(hass)
    key = next(iter(entry.subentries))
    server.push(
        esp2.Esp2Frame(esp2.HSeq.RRT, 0x05, bytes([0x70, 0, 0, 0]), 0x0510A2B3, 0x30).encode()
    )
    await asyncio.sleep(0.05)
    await hass.async_block_till_done()

    await client.send_json(
        {
            "id": 1,
            "type": "enocean_eltako/device_details",
            "entry_id": entry.entry_id,
            "device": key,
        }
    )
    details = (await client.receive_json())["result"]
    assert details["key"] == key and details["gateway_name"] == "FAM-USB Keller"
    assert details["model"] == "FSR14-4x" and details["model_name"] == "FSR14-4x"
    assert "FSR14-2x" in details["models"]
    assert details["eep"] == "M5-38-08:eltako" and details["telegrams"] == 1
    assert details["senders"] == [{"profile": "central", "id": "FF-B7-44-81", "ute": False}]
    assert details["commands"]["sent"] == 0  # an actuator: statistics, none yet
    assert details["settings"] == {"platform": "light", "invert": False}  # identity left out
    assert {e["entity_id"].split(".")[0] for e in details["entities"]} >= {"light"}
    # the last telegram of the device: its bytes, status and when, kept by the notes
    (last,) = details["last_telegrams"]
    assert (last["sender"], last["rorg"], last["data"], last["status"]) == (
        "05-10-A2-B3",
        "F6",
        "70",
        0x30,
    )
    assert last["time"] > 0 and last["gateway"] == entry.entry_id

    for msg_id, fields, code in (
        (2, {"entry_id": "nope", "device": key}, "not_found"),
        (3, {"entry_id": entry.entry_id, "device": "nope"}, "unknown_device"),
    ):
        await client.send_json({"id": msg_id, "type": "enocean_eltako/device_details", **fields})
        reply = await client.receive_json()
        assert not reply["success"] and reply["error"]["code"] == code
    await hass.config_entries.async_unload(entry.entry_id)
    await server.stop()


async def test_websocket_set_model(hass: HomeAssistant, hass_ws_client) -> None:
    """The devices view picks a device's model; empty clears it; a kind without models refuses."""
    from homeassistant.config_entries import ConfigSubentryData

    server = await FakeGateway(Protocol.ESP2).start()
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="FAM-USB Keller",
        unique_id="FF-B7-44-80",
        data={
            "model": "fam_usb",
            "device": {"type": "tcp", "host": "127.0.0.1", "port": server.port},
            "base_id": "FF-B7-44-80",
        },
        options={"message_delay": 0},
        subentries_data=[
            ConfigSubentryData(
                data={
                    "schema": 4,
                    "model": "switch",
                    "device_id": "05-10-A2-B3",
                    "senders": [{"profile": "central", "sender_id": "FF-B7-44-81"}],
                },
                subentry_type="device",
                title="Licht Diele",
                unique_id="05-10-A2-B3",
            ),
            ConfigSubentryData(
                data={"schema": 4, "model": "weather", "device_id": "FF-85-EF-81"},
                subentry_type="device",
                title="Wetter",
                unique_id="FF-85-EF-81",
            ),
            ConfigSubentryData(
                data={"schema": 4, "model": "co2", "device_id": "01-82-0A-11"},
                subentry_type="device",
                title="Bad",
                unique_id="01-82-0A-11",
            ),
        ],
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await server.connected.wait()
    client = await hass_ws_client(hass)
    by_title = {s.title: sid for sid, s in entry.subentries.items()}

    async def call(msg_id: int, title: str, model_name: str, **extra):
        await client.send_json(
            {
                "id": msg_id,
                "type": "enocean_eltako/set_model",
                "entry_id": entry.entry_id,
                "device": by_title.get(title, title),
                "model_name": model_name,
                **extra,
            }
        )
        return await client.receive_json()

    reply = await call(1, "Licht Diele", " FSR14-4x ")
    assert reply["success"] and reply["result"] == {"model_name": "FSR14-4x"}
    await hass.async_block_till_done()
    assert entry.subentries[by_title["Licht Diele"]].data["model_name"] == "FSR14-4x"

    # the entry reloaded with the change; a pick not among the models is fine, empty clears it
    assert (await call(2, "Licht Diele", "FSR14-4x special"))["success"]
    await hass.async_block_till_done()
    assert entry.subentries[by_title["Licht Diele"]].data["model_name"] == "FSR14-4x special"
    assert (await call(3, "Licht Diele", ""))["result"] == {"model_name": ""}
    await hass.async_block_till_done()
    assert "model_name" not in entry.subentries[by_title["Licht Diele"]].data

    for msg_id, title, code in (
        (4, "Bad", "no_models"),
        (5, "nope", "unknown_device"),
    ):
        reply = await call(msg_id, title, "X")
        assert not reply["success"] and reply["error"]["code"] == code
    reply = await call(6, "Licht Diele", "x" * 65)
    assert not reply["success"] and reply["error"]["code"] == "invalid_format"
    await hass.config_entries.async_unload(entry.entry_id)
    await server.stop()


async def test_websocket_remove_devices(hass: HomeAssistant, hass_ws_client) -> None:
    """The devices view removes devices at once: one reload, their sender IDs stay blocked."""
    from homeassistant.config_entries import ConfigSubentryData

    server = await FakeGateway(Protocol.ESP2).start()
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="FAM-USB Keller",
        unique_id="FF-B7-44-80",
        data={
            "model": "fam_usb",
            "device": {"type": "tcp", "host": "127.0.0.1", "port": server.port},
            "base_id": "FF-B7-44-80",
        },
        options={"message_delay": 0},
        subentries_data=[
            ConfigSubentryData(
                data={
                    "schema": 4,
                    "model": "switch",
                    "device_id": "05-10-A2-B3",
                    "senders": [{"profile": "central", "sender_id": "FF-B7-44-81"}],
                },
                subentry_type="device",
                title="Licht Diele",
                unique_id="05-10-A2-B3",
            ),
            ConfigSubentryData(
                data={"schema": 4, "model": "weather", "device_id": "FF-85-EF-81"},
                subentry_type="device",
                title="Wetter",
                unique_id="FF-85-EF-81",
            ),
            ConfigSubentryData(
                data={"schema": 4, "model": "co2", "device_id": "01-82-0A-11"},
                subentry_type="device",
                title="Bad",
                unique_id="01-82-0A-11",
            ),
        ],
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await server.connected.wait()
    client = await hass_ws_client(hass)
    by_title = {s.title: sid for sid, s in entry.subentries.items()}

    async def call(msg_id: int, devices: list[str], entry_id: str | None = None):
        await client.send_json(
            {
                "id": msg_id,
                "type": "enocean_eltako/remove_devices",
                "entry_id": entry_id or entry.entry_id,
                "devices": devices,
            }
        )
        return await client.receive_json()

    for msg_id, devices, entry_id, code in (
        (1, ["nope"], None, "unknown_device"),
        (2, [by_title["Bad"], "nope"], None, "unknown_device"),
        (3, [by_title["Bad"]], "nope", "not_found"),
    ):
        reply = await call(msg_id, devices, entry_id)
        assert not reply["success"] and reply["error"]["code"] == code
    assert len(entry.subentries) == 3  # a refused request removes nothing

    from custom_components.enocean_eltako.subentry_flow import sender_owner

    store = entry.runtime_data.senders
    store.pool.assign(parse_id("FF-B7-44-81"), sender_owner(parse_id("05-10-A2-B3"), "central"))
    await store.async_save()
    reply = await call(4, [by_title["Licht Diele"], by_title["Bad"], by_title["Bad"]])
    assert reply["success"] and reply["result"] == {"removed": 2}
    await hass.async_block_till_done()
    assert [s.title for s in entry.subentries.values()] == ["Wetter"]
    assert entry.state is ConfigEntryState.LOADED
    # the removed device's sender ID is blocked, not free, until its teach-out is confirmed
    pool = entry.runtime_data.senders.pool
    assert pool.get(parse_id("FF-B7-44-81")).state is SenderState.BLOCKED
    await hass.config_entries.async_unload(entry.entry_id)
    await server.stop()


async def test_websocket_hide_sender(hass: HomeAssistant, hass_ws_client) -> None:
    """The telegram list hides an unknown sender from discovery; a set-up device is refused."""
    from homeassistant.config_entries import ConfigSubentryData

    server = await FakeGateway(Protocol.ESP2).start()
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="FAM-USB Keller",
        unique_id="FF-B7-44-80",
        data={
            "model": "fam_usb",
            "device": {"type": "tcp", "host": "127.0.0.1", "port": server.port},
            "base_id": "FF-B7-44-80",
        },
        options={"message_delay": 0},
        subentries_data=[
            ConfigSubentryData(
                data={"schema": 4, "model": "weather", "device_id": "FF-85-EF-81"},
                subentry_type="device",
                title="Wetter",
                unique_id="FF-85-EF-81",
            ),
        ],
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await server.connected.wait()
    client = await hass_ws_client(hass)

    async def hide(msg_id: int, sender: str, entry_id: str | None = None):
        await client.send_json(
            {
                "id": msg_id,
                "type": "enocean_eltako/hide_sender",
                "entry_id": entry_id or entry.entry_id,
                "sender": sender,
            }
        )
        return await client.receive_json()

    for msg_id, sender, entry_id, code in (
        (1, "01-90-8C-14", "nope", "not_found"),
        (2, "nope", None, "invalid_id"),
        (3, "FF-85-EF-81", None, "known_device"),
    ):
        reply = await hide(msg_id, sender, entry_id)
        assert not reply["success"] and reply["error"]["code"] == code
    hidden = entry.runtime_data.hub.hidden
    assert not hidden.get(entry.entry_id)  # a refused request hides nothing

    assert (await hide(4, "01-90-8C-14"))["success"]
    assert (await hide(5, "00-00-05-20"))["success"]
    assert hidden[entry.entry_id] == {0x01908C14, 0x00000520}
    await client.send_json({"id": 6, "type": "enocean_eltako/gateways"})
    (status,) = (await client.receive_json())["result"]
    assert status["hidden"] == ["00-00-05-20", "01-90-8C-14"]
    await hass.config_entries.async_unload(entry.entry_id)
    await server.stop()


async def test_websocket_park_senders(hass: HomeAssistant, hass_ws_client) -> None:
    """Senders are filed as button, unused or ignored and brought back; nothing is half done."""
    from homeassistant.config_entries import ConfigSubentryData

    server = await FakeGateway(Protocol.ESP2).start()
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="FAM-USB Keller",
        unique_id="FF-B7-44-80",
        data={
            "model": "fam_usb",
            "device": {"type": "tcp", "host": "127.0.0.1", "port": server.port},
            "base_id": "FF-B7-44-80",
        },
        options={"message_delay": 0},
        subentries_data=[
            ConfigSubentryData(
                data={"schema": 4, "model": "weather", "device_id": "FF-85-EF-81"},
                subentry_type="device",
                title="Wetter",
                unique_id="FF-85-EF-81",
            ),
        ],
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await server.connected.wait()
    client = await hass_ws_client(hass)
    hub = entry.runtime_data.hub
    msg_ids = iter(range(1, 100))

    async def park(senders: list[str], kind: str | None, entry_id: str | None = None):
        await client.send_json(
            {
                "id": next(msg_ids),
                "type": "enocean_eltako/park_senders",
                "entry_id": entry_id or entry.entry_id,
                "senders": senders,
                "kind": kind,
            }
        )
        return await client.receive_json()

    for senders, kind, entry_id, code in (
        (["01-90-8C-14"], "unused", "nope", "not_found"),
        (["nope"], "unused", None, "invalid_id"),
        (["01-90-8C-14", "FF-85-EF-81"], "unused", None, "known_device"),
    ):
        reply = await park(senders, kind, entry_id)
        assert not reply["success"] and reply["error"]["code"] == code
    assert not hub.hidden.get(entry.entry_id)  # a refused request parks nothing

    assert (await park(["01-90-8C-14", "00-00-05-20"], "unused"))["success"]
    assert (await park(["00-00-05-21"], "button"))["success"]
    assert hub.hidden[entry.entry_id] == {0x01908C14, 0x00000520, 0x00000521}
    await client.send_json({"id": next(msg_ids), "type": "enocean_eltako/gateways"})
    (status,) = (await client.receive_json())["result"]
    assert status["bus_ranges"] == []  # no bus with master and base ID written down
    assert status["parked"] == {
        "00-00-05-20": "unused",
        "00-00-05-21": "button",
        "01-90-8C-14": "unused",
    }
    assert status["hidden"] == ["00-00-05-20", "00-00-05-21", "01-90-8C-14"]

    # filing again moves a sender; a sender that stays keeps its kind
    reply = await park(["00-00-05-20"], "ignored")
    assert reply["success"], reply
    assert hub.parked[entry.entry_id][0x00000520] == "ignored"
    assert hub.parked[entry.entry_id][0x01908C14] == "unused"

    # bringing senders back takes them out of both views
    assert (await park(["00-00-05-20", "00-00-05-21"], None))["success"]
    assert hub.hidden[entry.entry_id] == {0x01908C14}
    assert hub.parked[entry.entry_id] == {0x01908C14: "unused"}
    await hass.config_entries.async_unload(entry.entry_id)
    await server.stop()


async def test_websocket_external_senders(hass: HomeAssistant, hass_ws_client) -> None:
    """IDs of the pool can be kept for another system; the status says which are taken."""
    server = await FakeGateway(Protocol.ESP2).start()
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="FAM-USB Keller",
        unique_id="FF-B7-44-80",
        data={
            "model": "fam_usb",
            "device": {"type": "tcp", "host": "127.0.0.1", "port": server.port},
            "base_id": "FF-B7-44-80",
        },
        options={"message_delay": 0},
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await server.connected.wait()
    client = await hass_ws_client(hass)
    msg_ids = iter(range(1, 100))

    async def keep(senders: list[str], keep: bool, entry_id: str | None = None):
        await client.send_json(
            {
                "id": next(msg_ids),
                "type": "enocean_eltako/external_senders",
                "entry_id": entry_id or entry.entry_id,
                "senders": senders,
                "keep": keep,
            }
        )
        return await client.receive_json()

    async def pool_of_status() -> dict:
        await client.send_json({"id": next(msg_ids), "type": "enocean_eltako/gateways"})
        return (await client.receive_json())["result"][0]["pool"]

    for senders, entry_id, code in (
        (["FF-B7-44-85"], "nope", "not_found"),
        (["nope"], None, "invalid_id"),
        (["FF-B7-44-85", "FF-C2-4A-85"], None, "out_of_range"),  # one outside: nothing is kept
    ):
        reply = await keep(senders, True, entry_id)
        assert not reply["success"] and reply["error"]["code"] == code
    assert (await pool_of_status())["taken"] == {}

    assert (await keep(["FF-B7-44-85", "FF-B7-44-86"], True))["success"]
    pool = await pool_of_status()
    assert (pool["first"], pool["last"]) == (0xFFB74481, 0xFFB744FF)
    assert pool["taken"] == {"FF-B7-44-85": "external", "FF-B7-44-86": "external"}
    # kept IDs are not handed out
    assert entry.runtime_data.senders.pool.next_free() == 0xFFB74481
    assert (await keep(["FF-B7-44-85"], False))["success"]
    assert (await pool_of_status())["taken"] == {"FF-B7-44-86": "external"}
    # an ID that was never kept for another system is not handed back: an error, nothing changes
    reply = await keep(["FF-B7-44-86", "FF-B7-44-87"], False)
    assert not reply["success"] and reply["error"]["code"] == "not_external"
    assert (await pool_of_status())["taken"] == {"FF-B7-44-86": "external"}
    await hass.config_entries.async_unload(entry.entry_id)
    await server.stop()


async def test_hidden_store_version_1_becomes_ignored(hass: HomeAssistant) -> None:
    """Senders hidden before the kinds existed are filed as "ignored"."""
    from custom_components.enocean_eltako.discovery import _HiddenStore

    store = _HiddenStore(hass, 2, "enocean_eltako.hidden.test")
    migrated = await store._async_migrate_func(1, 1, {"ids": ["01-90-8C-14", "00-00-05-20"]})
    assert migrated == {"senders": {"01-90-8C-14": "ignored", "00-00-05-20": "ignored"}}
    already = {"senders": {"01-90-8C-14": "button"}}
    assert await store._async_migrate_func(2, 1, already) == already


async def test_commands_reject_a_gateway_that_is_not_loaded(
    hass: HomeAssistant, setup, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    for i, (type_, fields) in enumerate(
        [
            ("send", {"sender": "FF-B7-44-81", "rorg": "F6", "data": "70"}),
            ("teach_in", {"device": "x", "profile": "central"}),
            ("device_details", {"device": "x"}),
            ("set_model", {"device": "x", "model_name": "m"}),
            ("remove_devices", {"devices": ["x"]}),
            ("hide_sender", {"sender": "FF-B7-44-81"}),
        ],
        start=1,
    ):
        await client.send_json(
            {"id": i, "type": f"enocean_eltako/{type_}", "entry_id": "unknown", **fields}
        )
        reply = await client.receive_json()
        assert reply["success"] is False, type_
        assert reply["error"]["code"] == "not_found", type_


async def test_sender_pool_commands_reject_an_unknown_pool(
    hass: HomeAssistant, setup, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    for i, (type_, fields) in enumerate(
        [("free", {"sender": "FF-B7-44-81"}), ("free_all", {})], start=1
    ):
        await client.send_json(
            {"id": i, "type": f"enocean_eltako/sender_pools/{type_}", "pool": "nope", **fields}
        )
        reply = await client.receive_json()
        assert reply["error"]["code"] == "not_found", type_


async def test_a_bus_gateway_offers_no_radio_sender_ids(
    hass: HomeAssistant, hass_ws_client
) -> None:
    """A FAM14 sends no radio, and base ID + n is what its bus device at address n answers with."""
    server = await FakeGateway(Protocol.ESP2).start()
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="FAM14",
        unique_id="FF-C2-4A-80",
        data={
            "model": "fam14",
            "device": {"type": "tcp", "host": "127.0.0.1", "port": server.port},
            "base_id": "FF-C2-4A-80",
            "bus_group": "bus",
        },
        options={"message_delay": 0},
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await server.connected.wait()

    assert entry.runtime_data.senders.pool.next_free() is None
    client = await hass_ws_client(hass)
    await client.send_json({"id": 1, "type": "enocean_eltako/sender_pools"})
    assert [p["kind"] for p in (await client.receive_json())["result"]] == ["bus"]
    await client.send_json({"id": 2, "type": "enocean_eltako/gateways"})
    (status,) = (await client.receive_json())["result"]
    assert status["pool"] is None
    await hass.config_entries.async_unload(entry.entry_id)
    await server.stop()


async def test_device_of_another_gateway_is_not_unknown(
    hass: HomeAssistant, hass_ws_client
) -> None:
    """A device set up on one gateway is not offered as unknown (or parked) on another one."""
    from homeassistant.config_entries import ConfigSubentryData

    from custom_components.enocean_eltako.discovery import pending, stored_unknown
    from custom_components.enocean_eltako.protocol.dispatcher import ReceivedTelegram
    from custom_components.enocean_eltako.protocol.ids import format_id

    server = await FakeGateway(Protocol.ESP2).start()
    other_server = await FakeGateway(Protocol.ESP2).start()

    def gateway_entry(title, base_id, port, **kwargs):
        return MockConfigEntry(
            domain=DOMAIN,
            title=title,
            unique_id=base_id,
            data={
                "model": "fam_usb",
                "device": {"type": "tcp", "host": "127.0.0.1", "port": port},
                "base_id": base_id,
            },
            options={"message_delay": 0},
            **kwargs,
        )

    owner = gateway_entry(
        "Keller",
        "FF-B7-44-80",
        server.port,
        subentries_data=[
            ConfigSubentryData(
                data={"schema": 4, "model": "weather", "device_id": "FF-C2-4A-81"},
                subentry_type="device",
                title="Hauseingang",
                unique_id="FF-C2-4A-81",
            ),
        ],
    )
    second = gateway_entry("FAM14", "FF-C2-4A-80", other_server.port)
    for entry in (owner, second):
        entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(owner.entry_id)
    await hass.async_block_till_done()
    await server.connected.wait()
    await other_server.connected.wait()

    hub = second.runtime_data.hub
    notes = hub.notes[second.entry_id]
    for sender in ("FF-C2-4A-81", "FF-C2-4A-82"):  # heard before the device was set up
        notes.remember_heard(sender, "A5", -60, 1000.0)
    hub.discovered[0xFFC24A81] = ReceivedTelegram(
        RadioTelegram(0xF6, b"\x70", 0xFFC24A81, 0x30), second.entry_id, 1000.0, 0xFFC24A81
    )

    assert [r["id"] for r in stored_unknown(second)] == ["FF-C2-4A-82"]
    assert [format_id(t.sender) for t in pending(second)] == []

    client = await hass_ws_client(hass)
    for msg_id, command in (
        (1, {"type": "enocean_eltako/park_senders", "senders": ["FF-C2-4A-81"], "kind": "unused"}),
        (2, {"type": "enocean_eltako/hide_sender", "sender": "FF-C2-4A-81"}),
    ):
        await client.send_json({"id": msg_id, "entry_id": second.entry_id, **command})
        reply = await client.receive_json()
        assert not reply["success"] and reply["error"]["code"] == "known_device"

    for entry in (owner, second):
        await hass.config_entries.async_unload(entry.entry_id)
    await server.stop()
    await other_server.stop()
