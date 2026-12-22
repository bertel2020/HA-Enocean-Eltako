"""Optional gateway prefix in entity IDs (eno_gw1, eno_gw2 ...)."""

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import entity_registry as er
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.enocean_eltako.const import DOMAIN
from custom_components.enocean_eltako.entity_ids import planned_renames
from custom_components.enocean_eltako.protocol.models import Protocol

from .fake_gateway import FakeGateway
from .test_devices import _subentry

pytestmark = pytest.mark.usefixtures("socket_enabled")

BASE = "FF-B7-44-80"


async def _setup(hass: HomeAssistant, options: dict) -> tuple[MockConfigEntry, FakeGateway]:
    server = await FakeGateway(Protocol.ESP2).start()
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="FAM USB",
        unique_id=BASE,
        data={
            "model": "fam_usb",
            "device": {"type": "tcp", "host": "127.0.0.1", "port": server.port},
            "base_id": BASE,
        },
        options={"message_delay": 0, **options},
        subentries_data=[_subentry("switch", "05-10-A2-B8", "Licht Flur", platform="light")],
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    await server.connected.wait()
    return entry, server


def _ids(hass: HomeAssistant, entry: MockConfigEntry) -> set[str]:
    return {
        e.entity_id for e in er.async_entries_for_config_entry(er.async_get(hass), entry.entry_id)
    }


def _prefix_sensor(hass: HomeAssistant, entry: MockConfigEntry) -> str | None:
    unique_id = f"{entry.entry_id}_gateway_entity_prefix"
    return er.async_get(hass).async_get_entity_id("sensor", DOMAIN, unique_id)


async def _teardown(hass: HomeAssistant, entry: MockConfigEntry, server: FakeGateway) -> None:
    await hass.config_entries.async_unload(entry.entry_id)
    await server.stop()


async def test_without_prefix_home_assistant_names_entities(hass: HomeAssistant) -> None:
    entry, server = await _setup(hass, {})
    ids = _ids(hass, entry)
    assert "light.licht_flur" in ids
    assert "sensor.licht_flur_enocean_id" in ids
    assert "binary_sensor.eno_gw1_connection" in ids  # the gateway's own entities: always
    assert not any("licht_flur" in i and "eno_gw" in i for i in ids)  # devices: only with option
    assert hass.states.get(_prefix_sensor(hass, entry)).state == "eno_gw1"
    await _teardown(hass, entry, server)


async def test_prefix_on_new_entities(hass: HomeAssistant) -> None:
    entry, server = await _setup(hass, {"entity_prefix": True, "gateway_number": 2})
    ids = _ids(hass, entry)
    assert "light.eno_gw2_licht_flur" in ids
    assert "sensor.eno_gw2_licht_flur_enocean_id" in ids
    assert "binary_sensor.eno_gw2_connection" in ids
    assert hass.states.get("light.eno_gw2_licht_flur") is not None
    sensor = _prefix_sensor(hass, entry)
    assert sensor == "sensor.eno_gw2_entity_id_prefix"
    assert hass.states.get(sensor).state == "eno_gw2"
    await _teardown(hass, entry, server)


async def _set_prefix(hass: HomeAssistant, entry, on: bool) -> None:
    result = await hass.config_entries.options.async_init(entry.entry_id)
    assert result["type"] is FlowResultType.MENU
    assert result["menu_options"] == ["settings", "rename"]
    result = await hass.config_entries.options.async_configure(
        result["flow_id"], {"next_step_id": "settings"}
    )
    result = await hass.config_entries.options.async_configure(
        result["flow_id"], {"message_delay": 0, "discovery": True, "entity_prefix": on}
    )
    assert result["type"] is FlowResultType.CREATE_ENTRY
    await hass.async_block_till_done()


async def _rename_step(hass: HomeAssistant, entry) -> dict:
    result = await hass.config_entries.options.async_init(entry.entry_id)
    return await hass.config_entries.options.async_configure(
        result["flow_id"], {"next_step_id": "rename"}
    )


async def test_options_rename_existing_entities(hass: HomeAssistant) -> None:
    entry, server = await _setup(hass, {})
    await _set_prefix(hass, entry, True)
    assert entry.options["gateway_number"] == 1
    assert "light.licht_flur" in _ids(hass, entry)  # saving the setting renames nothing

    result = await _rename_step(hass, entry)
    assert result["step_id"] == "rename"
    placeholders = result["description_placeholders"]
    assert int(placeholders["count"]) >= 1
    assert "eno_gw1" in placeholders["examples"]
    assert placeholders["automations"] == "0"
    # not without the tick
    result = await hass.config_entries.options.async_configure(
        result["flow_id"], {"confirm_rename": False}
    )
    assert result["errors"] == {"confirm_rename": "confirm_rename"}
    assert "light.licht_flur" in _ids(hass, entry)
    result = await hass.config_entries.options.async_configure(
        result["flow_id"], {"confirm_rename": True}
    )
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert "confirm_rename" not in entry.options
    await hass.async_block_till_done()
    ids = _ids(hass, entry)
    assert "light.eno_gw1_licht_flur" in ids
    assert "binary_sensor.eno_gw1_connection" in ids
    assert "light.licht_flur" not in ids
    assert hass.states.get("light.eno_gw1_licht_flur") is not None
    assert hass.states.get(_prefix_sensor(hass, entry)).state == "eno_gw1"
    result = await _rename_step(hass, entry)
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "nothing_to_rename"

    # and back: prefix off, renamed again
    await _set_prefix(hass, entry, False)
    result = await _rename_step(hass, entry)
    await hass.config_entries.options.async_configure(result["flow_id"], {"confirm_rename": True})
    await hass.async_block_till_done()
    assert "light.licht_flur" in _ids(hass, entry)
    assert "binary_sensor.eno_gw1_connection" in _ids(hass, entry)  # the gateway keeps its own
    await _teardown(hass, entry, server)


async def test_options_without_rename_keep_existing_ids(hass: HomeAssistant) -> None:
    entry, server = await _setup(hass, {})
    result = await hass.config_entries.options.async_init(entry.entry_id)
    result = await hass.config_entries.options.async_configure(
        result["flow_id"], {"next_step_id": "settings"}
    )
    await hass.config_entries.options.async_configure(
        result["flow_id"],
        {"message_delay": 0, "discovery": True, "entity_prefix": True},
    )
    await hass.async_block_till_done()
    assert "light.licht_flur" in _ids(hass, entry)  # registered before: Home Assistant keeps it
    await _teardown(hass, entry, server)


async def test_gateway_number_is_not_editable_and_kept(hass: HomeAssistant) -> None:
    entry = MockConfigEntry(domain=DOMAIN, data={"model": "fam_usb"}, options={"gateway_number": 3})
    entry.add_to_hass(hass)
    result = await hass.config_entries.options.async_init(entry.entry_id)
    result = await hass.config_entries.options.async_configure(
        result["flow_id"], {"next_step_id": "settings"}
    )
    assert "gateway_number" not in result["data_schema"].schema
    result = await hass.config_entries.options.async_configure(
        result["flow_id"], {"message_delay": 10, "discovery": True, "entity_prefix": True}
    )
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert entry.options["gateway_number"] == 3


async def test_options_rename_with_a_taken_id(hass: HomeAssistant) -> None:
    """A target another entity holds gets a suffix: previewed as such and not offered again."""
    entry, server = await _setup(hass, {})
    await _set_prefix(hass, entry, True)
    er.async_get(hass).async_get_or_create(
        "light", "test", "other", suggested_object_id="eno_gw1_licht_flur"
    )
    planned = dict(planned_renames(hass, entry, entry.options))
    assert planned["light.licht_flur"] == "light.eno_gw1_licht_flur_2"
    assert len(set(planned.values())) == len(planned)
    result = await _rename_step(hass, entry)
    await hass.config_entries.options.async_configure(result["flow_id"], {"confirm_rename": True})
    await hass.async_block_till_done()
    assert "light.eno_gw1_licht_flur_2" in _ids(hass, entry)
    result = await _rename_step(hass, entry)
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "nothing_to_rename"
    await _teardown(hass, entry, server)
