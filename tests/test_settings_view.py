"""The websocket commands of the panel's settings view."""

import json
from pathlib import Path
from typing import Any

import pytest
from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.enocean_eltako.const import DOMAIN
from custom_components.enocean_eltako.protocol.models import MODELS
from custom_components.enocean_eltako.websocket import gateway_settings, gateway_status

from .test_devices import gateway  # noqa: F401

pytestmark = pytest.mark.usefixtures("socket_enabled")


async def _call(client: Any, **message: Any) -> dict[str, Any]:
    await client.send_json_auto_id(message)
    return await client.receive_json()


@pytest.mark.parametrize("connection", ["serial", "tcp"])
@pytest.mark.parametrize("model", sorted(MODELS))
async def test_same_settings_as_the_options_flow(
    hass: HomeAssistant, model: str, connection: str
) -> None:
    entry = MockConfigEntry(domain=DOMAIN, data={"model": model, "device": {"type": connection}})
    entry.add_to_hass(hass)
    result = await hass.config_entries.options.async_init(entry.entry_id)
    result = await hass.config_entries.options.async_configure(
        result["flow_id"], {"next_step_id": "settings"}
    )
    flow = {str(key): key.default() for key in result["data_schema"].schema}
    settings = gateway_settings(entry)
    assert settings.pop("forget_unknown_days") == 30  # only the panel edits it
    assert settings == flow


async def test_save_settings(
    hass: HomeAssistant,
    gateway,  # noqa: F811
    hass_ws_client,
) -> None:
    entry, _server = gateway
    hass.config_entries.async_update_entry(entry, options={**entry.options, "gateway_number": 7})
    await hass.async_block_till_done()
    assert gateway_status(entry)["settings"] == {
        "message_delay": 0,
        "discovery": True,
        "forget_unknown_days": 30,
        "proxy_replay": False,
        "entity_prefix": False,
    }
    client = await hass_ws_client(hass)
    command = {"type": "enocean_eltako/gateway_settings", "entry_id": entry.entry_id}
    answer = await _call(client, **command, settings={"forget_unknown_days": 7, "discovery": False})
    assert answer["success"]
    await hass.async_block_till_done()
    # what was not sent stays
    assert entry.options == {
        "message_delay": 0,
        "gateway_number": 7,
        "forget_unknown_days": 7,
        "discovery": False,
    }

    before = dict(entry.options)
    for invalid in (
        {"forget_unknown_days": -1},
        {"forget_unknown_days": 3651},
        {"message_delay": 1001},
        {"message_delay": "5"},
        {"discovery": "yes"},
        {"mode": "sometimes"},
        {"gateway_number": 2},
    ):
        assert not (await _call(client, **command, settings=invalid))["success"], invalid
    # this gateway is no bus gateway and has no repeater; nothing of the call is saved
    for foreign in ({"mode": "on_demand"}, {"repeater": "off", "message_delay": 5}):
        answer = await _call(client, **command, settings=foreign)
        assert answer["error"]["code"] == "not_applicable"
    assert dict(entry.options) == before

    answer = await _call(client, **{**command, "entry_id": "gone"}, settings={})
    assert answer["error"]["code"] == "not_found"


async def test_save_settings_of_a_gateway_that_is_not_loaded(
    hass: HomeAssistant,
    gateway,  # noqa: F811
    hass_ws_client,
) -> None:
    other = MockConfigEntry(domain=DOMAIN, data={"model": "esp3"})
    other.add_to_hass(hass)
    assert gateway_status(other)["settings"]["repeater"] == "unchanged"
    client = await hass_ws_client(hass)
    answer = await _call(
        client,
        type="enocean_eltako/gateway_settings",
        entry_id=other.entry_id,
        settings={"repeater": "2"},
    )
    assert answer["success"]
    assert other.options["repeater"] == "2"
    assert other.options["gateway_number"]  # assigned as the options flow would


async def test_about_from_the_manifest(
    hass: HomeAssistant,
    gateway,  # noqa: F811
    hass_ws_client,
) -> None:
    manifest = json.loads(
        (Path(__file__).parents[1] / "custom_components/enocean_eltako/manifest.json").read_text()
    )
    client = await hass_ws_client(hass)
    answer = await _call(client, type="enocean_eltako/about")
    assert answer["result"] == {
        key: manifest[key] for key in ("version", "documentation", "issue_tracker")
    }
