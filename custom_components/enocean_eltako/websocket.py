"""Websocket API of the telegram monitor (E4) and its panel.

Each telegram is sent with what Home Assistant knows about it: the gateway's name, the
device it comes from (or, for sent telegrams, the device and sender profile of the sender
ID), the decoded values, and the EEP of a 4BS teach-in from an unknown sender, or the profiles
that fit its telegram.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from functools import partial
from typing import Any

import probatio as vol
from homeassistant.components import websocket_api
from homeassistant.config_entries import (
    ConfigEntry,
    ConfigEntryState,
)
from homeassistant.const import CONF_DEVICE, EVENT_HOMEASSISTANT_STOP
from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.translation import async_get_translations
from homeassistant.loader import async_get_integration
from homeassistant.util.hass_dict import HassKey

from .catalog import CATALOG, GENERIC_EEP
from .const import (
    CONF_BASE_ID,
    CONF_BUS_GROUP,
    CONF_DISCOVERY,
    CONF_ENTITY_PREFIX,
    CONF_FORGET_DAYS,
    CONF_GATEWAY_NUMBER,
    CONF_MESSAGE_DELAY,
    CONF_MODE,
    CONF_MODEL,
    CONF_MODEL_NAME,
    CONF_PROXY_REPLAY,
    CONF_REPEATER,
    DEFAULT_FORGET_DAYS,
    DEFAULT_MESSAGE_DELAY,
    DOMAIN,
    MODE_ALWAYS,
    MODE_ON_DEMAND,
    REPEATER_LEVELS,
    REPEATER_UNCHANGED,
)
from .device import UTE_WINDOW
from .discovery import (
    LABEL_MAX,
    PARK_KINDS,
    async_forget_unknown,
    async_park,
    async_set_hidden,
    async_set_label,
    parked_kinds,
    stored_unknown,
)
from .documentation import IMPORTABLE_VERSIONS
from .documentation import collect as collect_documentation
from .entity_ids import free_gateway_number
from .heard import heard_by
from .hub import async_get_hub
from .installation import (
    Installation,
    async_get_installation,
    get_installation,
    reading_layout,
)
from .installation_data import held_while_read
from .notes import (
    FIELDS,
    LINK_FIELDS,
    MANUAL_FIELDS,
    MAX_LINKS,
    MAX_MANUAL,
    MAX_NOTE,
    MAX_SUPPLIES,
    SUPPLY_FIELDS,
    device_key,
)
from .protocol.bus.fam import BusReadError, Inventory, read_bus
from .protocol.bus.observe import Heard
from .protocol.bus.write import Job, JobResult, Layout, plan_rows, write_senders
from .protocol.dispatcher import ReceivedTelegram
from .protocol.eep import EEPRef
from .protocol.eep.codecs import decode_command, decode_telegram
from .protocol.eep.teach_in import decode_teach_in_4bs
from .protocol.gateway import Gateway
from .protocol.ids import BROADCAST, format_id, parse_id
from .protocol.models import MODELS, Protocol
from .protocol.monitor import MonitorEntry
from .protocol.send_queue import Priority
from .protocol.sender_pool import EXTERNAL, SenderIdError, SenderState
from .protocol.telegram import RadioTelegram, Rorg
from .subentry_flow import candidates
from .takeover_ws import async_setup_takeover_websocket

_LOGGER = logging.getLogger(__name__)

MAX_CANDIDATES = 5
COMMAND_UNITS = {
    "dim": "%",
    "setpoint": "°C",
    "temperature": "°C",
    "night_setback": "K",
    "run_time": "s",
}
MAX_BULK = 500  # devices in one table edit
MAX_IMPORT_GATEWAYS = 20
# telegram types the panel may send, with the data lengths in bytes
SEND_LENGTHS = {Rorg.RPS: (1,), Rorg.BS1: (1,), Rorg.BS4: (4,), Rorg.VLD: tuple(range(1, 15))}


@callback
def async_setup_websocket(hass: HomeAssistant) -> None:
    websocket_api.async_register_command(hass, ws_subscribe_telegrams)
    websocket_api.async_register_command(hass, ws_gateways)
    websocket_api.async_register_command(hass, ws_discover)
    websocket_api.async_register_command(hass, ws_send)
    websocket_api.async_register_command(hass, ws_teach_in)
    websocket_api.async_register_command(hass, ws_device_details)
    websocket_api.async_register_command(hass, ws_sender_test)
    websocket_api.async_register_command(hass, ws_documentation)
    websocket_api.async_register_command(hass, ws_set_note)
    websocket_api.async_register_command(hass, ws_set_manual)
    websocket_api.async_register_command(hass, ws_set_supplies)
    websocket_api.async_register_command(hass, ws_set_fields)
    websocket_api.async_register_command(hass, ws_set_links)
    websocket_api.async_register_command(hass, ws_set_link_learn)
    websocket_api.async_register_command(hass, ws_prune_notes)
    websocket_api.async_register_command(hass, ws_import_documentation)
    websocket_api.async_register_command(hass, ws_set_model)
    websocket_api.async_register_command(hass, ws_remove_devices)
    websocket_api.async_register_command(hass, ws_hide_sender)
    websocket_api.async_register_command(hass, ws_park_senders)
    websocket_api.async_register_command(hass, ws_sender_label)
    websocket_api.async_register_command(hass, ws_gateway_settings)
    websocket_api.async_register_command(hass, ws_about)
    websocket_api.async_register_command(hass, ws_external_senders)
    websocket_api.async_register_command(hass, ws_forget_unknown)
    websocket_api.async_register_command(hass, ws_sender_pools)
    websocket_api.async_register_command(hass, ws_free_sender)
    websocket_api.async_register_command(hass, ws_free_senders)
    websocket_api.async_register_command(hass, ws_installation)
    websocket_api.async_register_command(hass, ws_installation_set)
    websocket_api.async_register_command(hass, ws_installation_remove)
    websocket_api.async_register_command(hass, ws_installation_move)
    websocket_api.async_register_command(hass, ws_installation_move_cabinet)
    websocket_api.async_register_command(hass, ws_installation_listen)
    websocket_api.async_register_command(hass, ws_installation_read_fam14)
    websocket_api.async_register_command(hass, ws_installation_write_senders)
    websocket_api.async_register_command(hass, ws_installation_stop_write)
    websocket_api.async_register_command(hass, ws_installation_document_fam14)
    websocket_api.async_register_command(hass, ws_installation_name_sender)
    async_setup_takeover_websocket(hass)


LABELS: HassKey[dict[str, dict[str, str]]] = HassKey(f"{DOMAIN}_monitor_labels")


async def async_load_labels(hass: HomeAssistant) -> dict[str, str]:
    """Entity names in the server language: ours, and HA's device class names."""
    cache = hass.data.setdefault(LABELS, {})
    language = hass.config.language
    if language not in cache:
        own = await async_get_translations(hass, language, "entity", [DOMAIN])
        classes = await async_get_translations(
            hass, language, "entity_component", ["sensor", "binary_sensor"]
        )
        cache[language] = {**classes, **own}
    return cache[language]


def readable_fields(
    device: Any, values: dict[str, Any], labels: dict[str, str]
) -> list[dict[str, Any]]:
    """Decoded values as the device's entities show them: name, value, unit.

    Uses the platforms' entity descriptions, so "MR 15, DT 1, DIV 0" reads "Power 15 W".
    Kinds without sensors (switches, rockers, covers) keep their raw keys, minus LRN bits.
    """
    from .binary_sensor import model_binary_descriptions  # noqa: PLC0415 - platforms import this
    from .sensor import generic_descriptions, model_descriptions  # noqa: PLC0415

    model = device.model
    sensors = model_descriptions(device)
    if model.kind == GENERIC_EEP and model.receive is not None:  # every field, chosen or not
        sensors = generic_descriptions(model.receive.eep)
    fields: list[dict[str, Any]] = []
    for platform, descriptions in (
        ("sensor", sensors),
        ("binary_sensor", model_binary_descriptions(device)),
    ):
        for description in descriptions:
            if description.entity_registry_enabled_default is False:
                continue
            try:
                value = description.value_fn(values)
            except (KeyError, TypeError, ValueError, ZeroDivisionError):
                continue
            if value is None:
                continue
            key = description.translation_key
            device_class = description.device_class
            prefix = (
                f"component.{DOMAIN}.entity.{platform}.{key}"
                if key
                else f"component.{platform}.entity_component.{device_class}"
            )
            name = description.name if isinstance(description.name, str) else None
            label = labels.get(f"{prefix}.name") or name or description.key
            if isinstance(value, bool):
                value = labels.get(f"{prefix}.state.{'on' if value else 'off'}", value)
            elif isinstance(value, str):
                value = labels.get(f"{prefix}.state.{value}", value)
            unit = getattr(description, "native_unit_of_measurement", None)
            fields.append({"label": label, "value": _json_value(value), "unit": unit})
    if fields:
        return fields
    return [
        {"label": k, "value": _json_value(v), "unit": None}
        for k, v in values.items()
        if not k.upper().startswith("LRN")
    ]


def _json_value(value: Any) -> Any:
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    return str(value)


def _catalog_refs() -> list[EEPRef]:
    refs: dict[EEPRef, None] = {}
    for model in CATALOG.values():
        for ref in (model.receive, *model.receive_extra):
            if ref is not None:
                refs[ref] = None
    return list(refs)


def candidate_eeps(telegram: RadioTelegram) -> list[str]:
    """Profiles of the catalog that decode this telegram: a hint for an unknown sender.

    Only profiles a device can be added with. A telegram that fits many of them (any 4BS
    data telegram fits about a dozen) says nothing about the sender, so there is no hint
    then; short VLD telegrams and 1BS contacts are narrow enough.
    """
    found = [str(ref) for ref in _catalog_refs() if decode_telegram(ref, telegram)]
    # a rocker (F6-02) is the likeliest sender of a press or release telegram: it comes first
    found.sort(key=lambda eep: not eep.startswith("F6-02"))
    return found if len(found) <= MAX_CANDIDATES else []


def fitting_models(device: Any, telegram: RadioTelegram) -> list[str]:
    """Other catalog models that read a telegram the device's own model cannot.

    Said when it is few enough to mean something: a device saved under the wrong model
    shows raw bytes, and this names the models that would decode them.
    """
    found = [
        model.examples or model.id
        for model in CATALOG.values()
        if model.id != device.model.id
        and any(
            ref is not None and decode_telegram(ref, telegram)
            for ref in (model.receive, *model.receive_extra)
        )
    ]
    return found if len(found) <= MAX_CANDIDATES else []


@callback
def describe(hass: HomeAssistant, entry: MonitorEntry) -> dict[str, Any]:
    """The monitor line plus gateway name, device, profile, decoded values, teach-in EEP."""
    data = entry.as_dict()
    gateway = hass.config_entries.async_get_entry(entry.gateway)
    data["gateway_name"] = gateway.title if gateway is not None else entry.gateway
    telegram = entry.telegram
    for config_entry in hass.config_entries.async_loaded_entries(DOMAIN):
        for device in config_entry.runtime_data.devices.values():
            if entry.direction == "tx":
                profile = next((p for p, s in device.senders.items() if s == telegram.sender), None)
                if profile is not None:
                    data["device"] = device.subentry.title
                    # names need not be unique: the panel pairs command and answer by this key
                    data["device_key"] = device.subentry.subentry_id
                    data["ha_device"] = ha_device_id(device)
                    data["profile"] = profile
                    sender = next((p for p in device.model.senders if p.id == profile), None)
                    if sender is not None and (values := decode_command(sender.eep, telegram)):
                        data["eep"] = str(sender.eep)
                        data["fields"] = [
                            {"label": k, "value": _json_value(v), "unit": COMMAND_UNITS.get(k)}
                            for k, v in values.items()
                        ]
                    return data
            elif device.owns(telegram.sender):
                data["device"] = device.subentry.title
                data["device_key"] = device.subentry.subentry_id
                data["ha_device"] = ha_device_id(device)
                if label := device._model_label:
                    data["model"] = label
                elif device.model.example_list:
                    data["models"] = list(device.model.example_list)  # which of these is unknown
                for ref in device.receive_refs(telegram.sender):
                    if values := decode_telegram(ref, telegram):
                        data["eep"] = str(ref)
                        data["values"] = {k: _json_value(v) for k, v in values.items()}
                        data["fields"] = readable_fields(
                            device, values, hass.data.get(LABELS, {}).get(hass.config.language, {})
                        )
                        break
                if "values" not in data and not decode_teach_in_4bs(telegram.data):
                    if fits := fitting_models(device, telegram):
                        data["fits"] = fits
                return data
    if telegram.rorg == Rorg.BS4 and (teach_in := decode_teach_in_4bs(telegram.data)):
        data["teach_in"] = teach_in.eep
    elif entry.direction == "rx" and (candidates := candidate_eeps(telegram)):
        data["candidates"] = candidates
    return data


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/telegrams/subscribe",
        vol.Optional("entry_id"): str,
        vol.Optional("history", default=0): vol.All(int, vol.Range(min=0, max=500)),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_subscribe_telegrams(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Stream telegrams live; with history > 0 the last N buffered ones first.

    Buffered ones carry "history": true, so the panel can skip what it already shows when
    the frontend subscribes again (websocket reconnect, panel reattached).
    """
    await async_load_labels(hass)
    monitor = async_get_hub(hass).monitor
    entry_id = msg.get("entry_id")

    @callback
    def forward(entry: MonitorEntry, history: bool = False) -> None:
        if entry_id is None or entry.gateway == entry_id:
            data = describe(hass, entry)
            if history:
                data["history"] = True
            connection.send_message(websocket_api.event_message(msg["id"], data))

    connection.subscriptions[msg["id"]] = monitor.subscribe(forward)
    connection.send_result(msg["id"])
    if msg["history"]:
        for entry in monitor.history(entry_id, msg["history"]):
            forward(entry, history=True)


@websocket_api.websocket_command({vol.Required("type"): "enocean_eltako/gateways"})
@websocket_api.require_admin
@callback
def ws_gateways(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """The gateway entries with their state: the panel's overview and filter."""
    entries = hass.config_entries.async_entries(DOMAIN, include_ignore=False)
    installation = get_installation(hass)
    statuses = [gateway_status(e) for e in entries]
    for status in statuses:
        # the radio ID ranges of the buses (master and base ID written down) this gateway reaches:
        # the panel marks the unknown senders that lie in one and offers to park them together
        status["bus_ranges"] = installation.bus_ranges(status["entry_id"]) if installation else []
    connection.send_result(msg["id"], statuses)


def own_senders(runtime: Any) -> list[dict[str, str]]:
    """The gateway's sender IDs that a device uses: what the panel may send from."""
    pool = runtime.senders.pool
    return [
        {"id": format_id(sender_id), "device": device.subentry.title, "profile": profile}
        for device in runtime.devices.values()
        for profile, sender_id in device.senders.items()
        if sender_id in pool
        and getattr(pool.get(sender_id), "state", SenderState.ASSIGNED) is SenderState.ASSIGNED
    ]


def ha_device_id(device: Any) -> str | None:
    """The device's entry in Home Assistant's device registry: the panel links to its page."""
    entry = dr.async_get(device.hass).async_get_device_by_identifier(
        (DOMAIN, device.unique_prefix), device.entry.entry_id
    )
    return entry.id if entry else None


def radio_devices(runtime: Any) -> list[dict[str, Any]]:
    """The gateway's devices that send by radio or bus: the panel's list of set-up devices."""
    rows = []
    for device in runtime.devices.values():
        if device.virtual is not None:  # I9: a virtual sensor has no telegrams of its own
            continue
        hass = device.hass
        entry = dr.async_get(hass).async_get_device_by_identifier(
            (DOMAIN, device.unique_prefix), device.entry.entry_id
        )
        area = ar.async_get(hass).async_get_area(entry.area_id) if entry and entry.area_id else None
        entities = er.async_entries_for_device(er.async_get(hass), entry.id) if entry else []
        installation = get_installation(hass)
        row = {
            "id": format_id(device.radio_ids[0]),
            "device": device.subentry.title,
            "last_seen": device.stats.last_seen,
            "silent": device.silent,
            "eep": str(device.model.receive) if device.model.receive else None,
            "model": device._model_label,
            "models": [] if device._model_label else list(device.model.example_list),
            "category": device.model.category,
            "area": area.name if area else None,
            "entities": len(entities),
            # what the device shows: the enabled entities that are not diagnostics or settings
            "entity_ids": [e.entity_id for e in entities if e.entity_category is None],
            "ha_device": entry.id if entry else None,
            "labels": sorted(entry.labels) if entry else [],
            "disabled": bool(entry and entry.disabled),
            # the panel's "teach in": the device's sender IDs; a UTE profile waits for the query
            "key": device.subentry.subentry_id,
            # what a bus channel refers to: the address, which a deleted and re-added device keeps
            "note_key": device_key(device.subentry),
            # for the panel's teach-in steps: the kind of device, and whether it sits on the bus
            "kind": device.model.kind,
            "on_bus": MODELS[device.entry.data[CONF_MODEL]].bus,
            "teach": [
                {
                    "profile": profile,
                    "id": format_id(sender),
                    "ute": not device.model.sender_profile(profile).teach_in,
                    # what writing this sender into its actuator over the bus would take
                    "bus": installation.bus_target(device, profile) if installation else None,
                }
                for profile, sender in device.senders.items()
            ],
        }
        rows.append(row)
        # a device with several IDs (FUTH): one line per ID, the entities counted once
        rows += [
            {**row, "id": format_id(radio_id), "entities": 0, "entity_ids": [], "teach": []}
            for radio_id in device.radio_ids[1:]
        ]
    return rows


def pool_overview(pool: Any) -> dict[str, Any]:
    """The radio sender pool for the panel: its range and every ID that is not free for a
    foreign sender to be using: "ours" (allocated, or a device ID) or "external" (kept for
    another system). An ID in the range that is not listed and is heard, comes from someone else."""
    taken = {}
    for sender in range(pool.start, pool.start + pool.size):
        if (allocation := pool.get(sender)) is not None:
            taken[format_id(sender)] = "external" if allocation.owner == EXTERNAL else "ours"
        elif not pool.is_free(sender):
            taken[format_id(sender)] = "ours"
    return {"first": pool.start, "last": pool.start + pool.size - 1, "taken": taken}


def gateway_settings(entry: ConfigEntry) -> dict[str, Any]:
    """The settings this gateway has, as set or preset.

    The same ones under the same conditions as the options flow's settings step (plus the days
    after which unknown senders are forgotten, which only the panel edits).
    """
    model = MODELS.get(entry.data.get(CONF_MODEL, ""))
    presets: dict[str, Any] = {
        CONF_MESSAGE_DELAY: DEFAULT_MESSAGE_DELAY,
        CONF_DISCOVERY: True,
        CONF_FORGET_DAYS: DEFAULT_FORGET_DAYS,
    }
    if entry.data.get(CONF_DEVICE, {}).get("type") == "tcp":
        presets[CONF_PROXY_REPLAY] = False
    if model and model.bus:
        presets[CONF_MODE] = MODE_ALWAYS
    if model and model.protocol is Protocol.ESP3:
        presets[CONF_REPEATER] = REPEATER_UNCHANGED
    presets[CONF_ENTITY_PREFIX] = False
    return {key: entry.options.get(key, preset) for key, preset in presets.items()}


def gateway_status(entry: ConfigEntry) -> dict[str, Any]:
    model = MODELS.get(entry.data.get(CONF_MODEL, ""))
    status: dict[str, Any] = {
        "entry_id": entry.entry_id,
        "title": entry.title,
        "model": model.name if model else None,
        "base_id": entry.data.get(CONF_BASE_ID),
        "loaded": entry.state is ConfigEntryState.LOADED,
        # the panel's settings form; also without a connection, as in the options flow
        "settings": gateway_settings(entry),
        # the server's clock: the panel measures "x s ago" against it, not the browser's
        "server_time": time.time(),
    }
    runtime = getattr(entry, "runtime_data", None)
    if status["loaded"] and runtime is not None:
        gateway = runtime.gateway
        status |= {
            "connected": gateway.connected,
            "on_demand": runtime.on_demand,
            "connection": str(gateway.connection),
            "telegrams": gateway.telegrams_received,
            "per_minute": runtime.hub.monitor.received_since(entry.entry_id, time.time() - 60),
            "last_telegram": gateway.last_telegram,
            "queue": len(runtime.queue),
            "unconfirmed": runtime.queue.stats.unconfirmed + runtime.queue.stats.failed,
            "devices": len(runtime.devices),
            "free_senders": runtime.senders.pool.free_count(),
            "pool": pool_overview(runtime.senders.pool)
            if runtime.bus is None or runtime.senders.pool.allocations()
            else None,
            "senders": own_senders(runtime),
            "radio_devices": radio_devices(runtime),
            # senders hidden from discovery: the panel does not offer them as new devices
            "hidden": sorted(format_id(s) for s in runtime.hub.hidden.get(entry.entry_id, ())),
            # the same senders by kind (button, unused, ignored): the panel files them in groups
            "parked": {format_id(s): k for s, k in sorted(parked_kinds(entry).items())},
            # the user's labels of unknown senders (function, place)
            "labels": {
                format_id(s): v
                for s, v in sorted(runtime.hub.labels.get(entry.entry_id, {}).items())
            },
            # unknown senders heard before the last restart: the panel lists them as well
            "heard_unknown": stored_unknown(entry),
            "note": runtime.hub.notes[entry.entry_id].gateway,
            "manual": runtime.hub.notes[entry.entry_id].manual,
            "supplies": runtime.hub.notes[entry.entry_id].supplies,
            "orphan_notes": len(runtime.hub.notes[entry.entry_id].orphans(_device_keys(entry))),
            "disconnected_since": runtime.disconnected_since,
            "proxy": runtime.proxy,
            "proxy_error": runtime.proxy_error,
            "via_proxy": bool(entry.options.get(CONF_PROXY_REPLAY)),
        }
    return status


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/discover",
        vol.Required("sender"): str,
        # the gateway the user clicked on: several gateways can hear the same sender
        vol.Optional("entry_id"): str,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_discover(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Panel "add as device": offer a sender from the monitor under "Add device".

    Uses the sender's last received telegram; works also with discovery switched off. The
    result names the gateway (the panel opens its integration page), or why it cannot be added.
    """
    try:
        sender = parse_id(msg["sender"])
    except ValueError:
        connection.send_error(msg["id"], "invalid_id", "invalid sender ID")
        return
    hub = async_get_hub(hass)
    last = next(
        (
            e
            for e in reversed(hub.monitor.history())
            if e.direction == "rx"
            and e.telegram.sender == sender
            and msg.get("entry_id") in (None, e.gateway)
        ),
        None,
    )
    if last is None:
        connection.send_error(msg["id"], "not_found", "no telegram from this sender")
        return
    entry = hass.config_entries.async_get_entry(last.gateway)
    if entry is None or getattr(entry, "runtime_data", None) is None:
        connection.send_result(msg["id"], {"reason": "gateway_not_loaded"})
        return
    if format_id(sender) in hub.configured():
        connection.send_result(msg["id"], {"reason": "already_configured"})
        return
    data = last.telegram.data
    teach_in = decode_teach_in_4bs(data) if last.telegram.rorg == Rorg.BS4 else None
    if not candidates(last.telegram.rorg, teach_in, data):
        connection.send_result(msg["id"], {"reason": "no_matching_kind"})
        return
    hub.discovered[sender] = ReceivedTelegram(last.telegram, last.gateway, last.timestamp, sender)
    hub.handed_over = (sender, time.monotonic())
    connection.send_result(msg["id"], {"entry_id": entry.entry_id})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/send",
        vol.Required("entry_id"): str,
        vol.Required("sender"): str,
        vol.Required("rorg"): vol.In([f"{r:02X}" for r in SEND_LENGTHS]),
        vol.Required("data"): str,
        vol.Optional("status", default="00"): str,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_send(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Panel "send telegram": a raw telegram through the send queue, to try out an actuator.

    Only from a sender ID a device of this gateway already uses (never an arbitrary ID), at
    user priority; it shows up in the monitor like any sent telegram.
    """
    entry = hass.config_entries.async_get_entry(msg["entry_id"])
    if entry is None or entry.domain != DOMAIN or entry.state is not ConfigEntryState.LOADED:
        connection.send_error(msg["id"], "not_found", "gateway not loaded")
        return
    runtime = entry.runtime_data
    try:
        sender = parse_id(msg["sender"])
        data = bytes.fromhex(msg["data"].replace(" ", ""))
        status = bytes.fromhex(msg["status"].replace(" ", ""))
    except ValueError:
        connection.send_error(msg["id"], "invalid_format", "invalid ID or hex data")
        return
    rorg = Rorg(int(msg["rorg"], 16))
    if len(data) not in SEND_LENGTHS[rorg] or len(status) != 1:
        connection.send_error(msg["id"], "invalid_length", "wrong data length for this type")
        return
    if format_id(sender) not in {s["id"] for s in own_senders(runtime)}:
        connection.send_error(msg["id"], "invalid_sender", "not a sender ID of a device")
        return
    result = await runtime.queue.submit(RadioTelegram(rorg, data, sender, status[0]), Priority.USER)
    connection.send_result(msg["id"], {"result": result.value})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/teach_in",
        vol.Required("entry_id"): str,
        vol.Required("device"): str,
        vol.Required("profile"): str,
    }
)
@websocket_api.require_admin
@callback
def ws_teach_in(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Panel "teach in": what the device's teach-in button sends, for one of its sender IDs.

    A UTE profile (VLD actuators) sends nothing yet: it answers the actuator's query within the
    window, which the result names.
    """
    entry = hass.config_entries.async_get_entry(msg["entry_id"])
    if entry is None or entry.domain != DOMAIN or entry.state is not ConfigEntryState.LOADED:
        connection.send_error(msg["id"], "not_found", "gateway not loaded")
        return
    device = entry.runtime_data.devices.get(msg["device"])
    if device is None or msg["profile"] not in device.senders:
        connection.send_error(msg["id"], "unknown_sender", "no such device or sender profile")
        return
    device.teach_in(msg["profile"])
    ute = not device.model.sender_profile(msg["profile"]).teach_in
    connection.send_result(msg["id"], {"ute": ute, "window": UTE_WINDOW if ute else 0})


# subentry data that is the device's identity or kept elsewhere, not a setting to show
NOT_SETTINGS = ("schema", "model", "device_id", "senders", "eep", "custom", CONF_MODEL_NAME)


def device_details(device: Any) -> dict[str, Any]:
    """Everything known of a set-up device, for the panel's opened row in the devices view."""
    hass, stats, model = device.hass, device.stats, device.model
    entry = dr.async_get(hass).async_get_device_by_identifier(
        (DOMAIN, device.unique_prefix), device.entry.entry_id
    )
    registry = er.async_get(hass)
    entities: list[dict[str, Any]] = []
    for ent in er.async_entries_for_device(registry, entry.id) if entry else ():
        state = hass.states.get(ent.entity_id)
        entities.append(
            {
                "name": ent.name
                or ent.original_name
                or (state.attributes.get("friendly_name") if state else None)
                or ent.entity_id,
                "entity_id": ent.entity_id,
                "state": state.state if state else None,
                "unit": state.attributes.get("unit_of_measurement") if state else None,
                "device_class": ent.device_class or ent.original_device_class,
                "diagnostic": ent.entity_category is not None,
            }
        )
    # what the device does first, then its readings, the diagnostics last
    entities.sort(
        key=lambda e: (
            e["diagnostic"],
            str(e["entity_id"]).split(".")[0] not in ("switch", "light", "cover", "climate"),
            str(e["name"]).casefold(),
        )
    )
    commands = None
    if model.actuator:
        latencies = list(stats.latencies)
        commands = {
            "sent": stats.commands,
            "confirmed": stats.confirmed,
            "rate": stats.success_rate,
            "latency_avg": round(sum(latencies) / len(latencies), 1) if latencies else None,
            "latency_max": round(max(latencies), 1) if latencies else None,
        }
    gateway = device.entry
    notes = gateway.runtime_data.hub.notes[gateway.entry_id]
    labels = hass.data.get(LABELS, {}).get(hass.config.language, {})
    last_telegrams = []
    for radio_id in device.radio_ids:  # the newest telegram of each ID, also from before a restart
        if (saved := notes.last.get(format_id(radio_id))) is None:
            continue
        item = {"sender": format_id(radio_id), **saved}
        telegram = RadioTelegram(
            int(saved["rorg"], 16),
            bytes.fromhex(saved["data"]),
            radio_id,
            saved["status"],
            dbm=saved["dbm"],
        )
        for ref in device.receive_refs(radio_id):
            if values := decode_telegram(ref, telegram):
                item["fields"] = readable_fields(device, values, labels)
                break
        last_telegrams.append(item)
    return {
        "last_telegrams": last_telegrams,
        "key": device.subentry.subentry_id,
        "entry_id": gateway.entry_id,
        "gateway_name": gateway.title,
        "model": device._model_label,
        "model_name": str(device.options.get(CONF_MODEL_NAME) or ""),
        "models": list(model.models),
        "eep": str(model.receive) if model.receive else None,
        "eep_extra": [str(ref) for ref in model.receive_extra],
        "category": model.category,
        "signal": {"rssi": stats.rssi, "min": stats.rssi_min, "max": stats.rssi_max},
        "repeat": stats.repeat_count,
        "heard_by": heard_by(device),
        "note": device.entry.runtime_data.hub.notes[device.entry.entry_id].device(
            device_key(device.subentry)
        )["note"],
        "sender_test": device.sender_test_error() is None,
        "telegrams": stats.telegrams,
        "interval": model.interval,
        "silent": device.silent,
        "senders": [
            {
                "profile": profile,
                "id": format_id(sender),
                "ute": not model.sender_profile(profile).teach_in,
            }
            for profile, sender in device.senders.items()
        ],
        "commands": commands,
        "settings": {
            k: v
            for k, v in device.subentry.data.items()
            if k not in NOT_SETTINGS and isinstance(v, str | int | float | bool)
        },
        "entities": entities,
    }


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/device_details",
        vol.Required("entry_id"): str,
        vol.Required("device"): str,
    }
)
@websocket_api.require_admin
@callback
def ws_device_details(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Panel devices view: what is known of one set-up device (an opened row)."""
    entry = hass.config_entries.async_get_entry(msg["entry_id"])
    if entry is None or entry.domain != DOMAIN or entry.state is not ConfigEntryState.LOADED:
        connection.send_error(msg["id"], "not_found", "gateway not loaded")
        return
    device = entry.runtime_data.devices.get(msg["device"])
    if device is None:
        connection.send_error(msg["id"], "unknown_device", "no such device")
        return
    connection.send_result(msg["id"], device_details(device))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/set_note",
        vol.Required("entry_id"): str,
        vol.Optional("device"): str,  # a device of the gateway; without it the gateway's own note
        vol.Required("text"): vol.All(str, vol.Length(max=MAX_NOTE)),
    }
)
@websocket_api.require_admin
@callback
def ws_set_note(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """A note for the installation documentation: of the gateway, or of one of its devices."""
    entry = hass.config_entries.async_get_entry(msg["entry_id"])
    if entry is None or entry.domain != DOMAIN or entry.state is not ConfigEntryState.LOADED:
        connection.send_error(msg["id"], "not_found", "gateway not loaded")
        return
    notes = entry.runtime_data.hub.notes[entry.entry_id]
    if "device" not in msg:
        notes.set_gateway(msg["text"])
    elif (device := entry.runtime_data.devices.get(msg["device"])) is None:
        connection.send_error(msg["id"], "unknown_device", "no such device")
        return
    else:
        notes.set_device(device_key(device.subentry), msg["text"])
    connection.send_result(msg["id"])


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/import_documentation",
        vol.Required("doc"): dict,  # a JSON export of the documentation
        vol.Optional("overwrite", default=False): bool,
        # old base ID -> entry ID of the gateway that takes its place (a swapped gateway)
        vol.Optional("gateway_map", default={}): {str: str},
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_import_documentation(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Take over the notes and entries made by hand from an export, e.g. after a gateway swap.

    Gateways are matched by their base ID, devices by their address; without overwrite only
    what is empty is filled in. The devices themselves are not touched.
    """
    doc = msg["doc"]
    gateways = doc.get("gateways")
    if doc.get("version") not in IMPORTABLE_VERSIONS or not isinstance(gateways, list):
        connection.send_error(msg["id"], "unsupported_version", "not a documentation export")
        return
    loaded = {e.data.get(CONF_BASE_ID): e for e in hass.config_entries.async_loaded_entries(DOMAIN)}
    matched: list[tuple[dict[str, Any], ConfigEntry | None]] = []
    for gateway in gateways[:MAX_IMPORT_GATEWAYS]:
        if not isinstance(gateway, dict):
            continue
        base_id = gateway.get("base_id")
        entry = loaded.get(base_id) if isinstance(base_id, str) else None  # JSON: may be a list
        if entry is None and (mapped := msg["gateway_map"].get(str(base_id))):
            entry = next((e for e in loaded.values() if e.entry_id == mapped), None)
        matched.append((gateway, entry))
    installation = await async_get_installation(hass)
    # version 3 carries the bus as documented; its gateways are those of this file
    modules = 0
    if doc.get("version") == 3:
        entry_map = {
            str(gateway.get("entry_id")): entry.entry_id
            for gateway, entry in matched
            if entry is not None and gateway.get("entry_id")
        }
        modules = installation.import_block(
            doc.get("installation"), entry_map, overwrite=msg["overwrite"]
        )
    result = []
    for gateway, entry in matched:
        if entry is None:
            result.append(
                {
                    "title": str(gateway.get("title", "")),
                    "base_id": gateway.get("base_id"),
                    "matched": False,
                }
            )
            continue
        notes, manual, links = entry.runtime_data.hub.notes[entry.entry_id].import_from(
            gateway, overwrite=msg["overwrite"]
        )
        # what came into the notes (bus fields of older files too) is taken over into the store
        modules += installation.reconcile_entry(entry, entry.runtime_data.hub.notes[entry.entry_id])
        result.append(
            {
                "title": entry.title,
                "matched": True,
                "notes": notes,
                "manual": manual,
                "links": links,
            }
        )
        entry.runtime_data.hub.notes[entry.entry_id].add_log(
            "import", "", f"{notes} notes, {manual} entries, {links} links"
        )
    connection.send_result(msg["id"], {"gateways": result, "modules": modules})


FIELD_VALUES: dict[Any, Any] = {
    vol.Optional(f): vol.All(str, vol.Length(max=n)) for f, n in FIELDS.items()
}


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/set_fields",
        vol.Required("entry_id"): str,
        vol.Required("items"): vol.All(
            [{vol.Required("device"): str, vol.Required("values"): FIELD_VALUES}],
            vol.Length(max=MAX_BULK),
        ),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_set_fields(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Typed fields of devices (location, circuit, fuse ...): one device, a selection or a table."""
    entry = hass.config_entries.async_get_entry(msg["entry_id"])
    if entry is None or entry.domain != DOMAIN or entry.state is not ConfigEntryState.LOADED:
        connection.send_error(msg["id"], "not_found", "gateway not loaded")
        return
    notes = entry.runtime_data.hub.notes[entry.entry_id]
    installation = await async_get_installation(hass)
    saved, rejected = 0, []
    for item in msg["items"]:
        device = entry.runtime_data.devices.get(item["device"])
        if device is None or not notes.set_fields(device_key(device.subentry), item["values"]):
            rejected.append(item["device"])
        else:
            saved += 1
            # the bus fields of an older view: the documented bus follows
            installation.legacy_device(entry, device, item["values"])
    connection.send_result(msg["id"], {"saved": saved, "rejected": rejected})


LINK_ENTRY: dict[Any, Any] = {
    vol.Required("id"): vol.All(str, vol.Length(min=1, max=32)),
    **{vol.Optional(k): vol.All(str, vol.Length(max=n)) for k, n in LINK_FIELDS.items()},
}


def _loaded_entry(hass: HomeAssistant, entry_id: str) -> ConfigEntry | None:
    entry = hass.config_entries.async_get_entry(entry_id)
    if entry is None or entry.domain != DOMAIN or entry.state is not ConfigEntryState.LOADED:
        return None
    return entry


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/set_links",
        vol.Required("entry_id"): str,
        vol.Required("links"): vol.All([LINK_ENTRY], vol.Length(max=MAX_LINKS)),
    }
)
@websocket_api.require_admin
@callback
def ws_set_links(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """The links the user writes down: a button or sender taught into an actuator."""
    if (entry := _loaded_entry(hass, msg["entry_id"])) is None:
        connection.send_error(msg["id"], "not_found", "gateway not loaded")
        return
    entry.runtime_data.hub.notes[entry.entry_id].set_links(msg["links"])
    connection.send_result(msg["id"])


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/set_link_learn",
        vol.Required("entry_id"): str,
        vol.Required("link_key"): vol.All(str, vol.Length(min=1, max=200)),
        vol.Required("learn"): vol.All(str, vol.Length(max=LINK_FIELDS["learn"])),
    }
)
@websocket_api.require_admin
@callback
def ws_set_link_learn(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """The learn position written down for a link Home Assistant derives."""
    if (entry := _loaded_entry(hass, msg["entry_id"])) is None:
        connection.send_error(msg["id"], "not_found", "gateway not loaded")
        return
    entry.runtime_data.hub.notes[entry.entry_id].set_link_learn(msg["link_key"], msg["learn"])
    connection.send_result(msg["id"])


def _device_keys(entry: Any) -> set[str]:
    return {device_key(d.subentry) for d in entry.runtime_data.devices.values()}


@websocket_api.websocket_command(
    {vol.Required("type"): "enocean_eltako/prune_notes", vol.Required("entry_id"): str}
)
@websocket_api.require_admin
@callback
def ws_prune_notes(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Forget the notes of devices that were deleted."""
    entry = hass.config_entries.async_get_entry(msg["entry_id"])
    if entry is None or entry.domain != DOMAIN or entry.state is not ConfigEntryState.LOADED:
        connection.send_error(msg["id"], "not_found", "gateway not loaded")
        return
    removed = entry.runtime_data.hub.notes[entry.entry_id].prune(_device_keys(entry))
    connection.send_result(msg["id"], {"removed": removed})


MANUAL_ENTRY: dict[Any, Any] = {
    vol.Required("id"): vol.All(str, vol.Length(min=1, max=32)),
    **{vol.Optional(k): vol.All(str, vol.Length(max=n)) for k, n in MANUAL_FIELDS.items()},
}


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/set_manual",
        vol.Required("entry_id"): str,
        vol.Required("entries"): vol.All([MANUAL_ENTRY], vol.Length(max=MAX_MANUAL)),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_set_manual(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Devices Home Assistant cannot see, written down for the installation documentation."""
    entry = hass.config_entries.async_get_entry(msg["entry_id"])
    if entry is None or entry.domain != DOMAIN or entry.state is not ConfigEntryState.LOADED:
        connection.send_error(msg["id"], "not_found", "gateway not loaded")
        return
    entry.runtime_data.hub.notes[entry.entry_id].set_manual(msg["entries"])
    (await async_get_installation(hass)).legacy_manual(entry)
    connection.send_result(msg["id"])


SUPPLY_ENTRY: dict[Any, Any] = {
    vol.Optional("id"): vol.All(str, vol.Length(max=32)),
    **{vol.Optional(k): vol.All(str, vol.Length(max=n)) for k, n in SUPPLY_FIELDS.items()},
}


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/set_supplies",
        vol.Required("entry_id"): str,
        vol.Required("supplies"): vol.All([SUPPLY_ENTRY], vol.Length(max=MAX_SUPPLIES)),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_set_supplies(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """The power supplies of the FAM14 bus, for the load of the bus in the documentation."""
    entry = hass.config_entries.async_get_entry(msg["entry_id"])
    if entry is None or entry.domain != DOMAIN or entry.state is not ConfigEntryState.LOADED:
        connection.send_error(msg["id"], "not_found", "gateway not loaded")
        return
    if not entry.runtime_data.hub.notes[entry.entry_id].set_supplies(msg["supplies"]):
        connection.send_error(msg["id"], "invalid_format", "watts, first or last are not valid")
        return
    (await async_get_installation(hass)).legacy_supplies(entry)
    connection.send_result(msg["id"])


@websocket_api.websocket_command({vol.Required("type"): "enocean_eltako/documentation"})
@websocket_api.require_admin
@callback
def ws_documentation(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """The installation documentation: print view, CSV and JSON of the panel are made from it."""
    connection.send_result(msg["id"], collect_documentation(hass))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/sender_test",
        vol.Required("entry_id"): str,
        vol.Required("device"): str,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_sender_test(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Which senders of a switching actuator does it answer: its current state, sent through
    each in turn, at background priority."""
    entry = hass.config_entries.async_get_entry(msg["entry_id"])
    if entry is None or entry.domain != DOMAIN or entry.state is not ConfigEntryState.LOADED:
        connection.send_error(msg["id"], "not_found", "gateway not loaded")
        return
    device = entry.runtime_data.devices.get(msg["device"])
    if device is None:
        connection.send_error(msg["id"], "unknown_device", "no such device")
        return
    if (error := device.sender_test_error()) is not None:
        connection.send_error(msg["id"], error, "the senders cannot be tested")
        return
    connection.send_result(msg["id"], {"results": await device.async_test_senders()})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/set_model",
        vol.Required("entry_id"): str,
        vol.Required("device"): str,
        vol.Required("model_name"): vol.All(str, vol.Length(max=64)),
    }
)
@websocket_api.require_admin
@callback
def ws_set_model(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Panel devices view: the model of a set-up device (display only); empty clears it.

    Changing the device data reloads the gateway's entry, like any change of a device.
    """
    entry = hass.config_entries.async_get_entry(msg["entry_id"])
    if entry is None or entry.domain != DOMAIN or entry.state is not ConfigEntryState.LOADED:
        connection.send_error(msg["id"], "not_found", "gateway not loaded")
        return
    device = entry.runtime_data.devices.get(msg["device"])
    if device is None:
        connection.send_error(msg["id"], "unknown_device", "no such device")
        return
    if not device.model.models:
        connection.send_error(msg["id"], "no_models", "the kind of this device has no models")
        return
    data = dict(device.subentry.data)
    if model_name := msg["model_name"].strip():
        data[CONF_MODEL_NAME] = model_name
    else:
        data.pop(CONF_MODEL_NAME, None)
    if data != dict(device.subentry.data):
        hass.config_entries.async_update_subentry(entry, device.subentry, data=data)
    connection.send_result(msg["id"], {"model_name": data.get(CONF_MODEL_NAME, "")})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/remove_devices",
        vol.Required("entry_id"): str,
        vol.Required("devices"): vol.All([str], vol.Length(min=1)),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_remove_devices(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Panel devices view: remove set-up devices from Home Assistant, one reload for all of them.

    The sender IDs of a removed device stay blocked until the teach-out is confirmed (the
    entry's setup releases them), so nothing is handed out again that an actuator still knows.
    """
    entry = hass.config_entries.async_get_entry(msg["entry_id"])
    if entry is None or entry.domain != DOMAIN or entry.state is not ConfigEntryState.LOADED:
        connection.send_error(msg["id"], "not_found", "gateway not loaded")
        return
    keys = list(dict.fromkeys(msg["devices"]))
    if unknown := [key for key in keys if key not in entry.subentries]:
        connection.send_error(msg["id"], "unknown_device", f"no such device: {unknown[0]}")
        return
    runtime = entry.runtime_data
    runtime.suspend_reload()
    try:
        for key in keys:
            hass.config_entries.async_remove_subentry(entry, key)
    finally:
        await hass.config_entries.async_reload(entry.entry_id)
    connection.send_result(msg["id"], {"removed": len(keys)})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/hide_sender",
        vol.Required("entry_id"): str,
        vol.Required("sender"): str,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_hide_sender(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Panel telegram list: hide an unknown sender from this gateway's discovery.

    Shown again under Configure -> Hidden senders. A sender of a set-up device is refused.
    """
    entry = hass.config_entries.async_get_entry(msg["entry_id"])
    if entry is None or entry.domain != DOMAIN or entry.state is not ConfigEntryState.LOADED:
        connection.send_error(msg["id"], "not_found", "gateway not loaded")
        return
    try:
        sender = parse_id(msg["sender"])
    except ValueError:
        connection.send_error(msg["id"], "invalid_id", "invalid sender ID")
        return
    runtime = entry.runtime_data
    if format_id(sender) in runtime.hub.configured():
        connection.send_error(msg["id"], "known_device", "this sender is a set-up device")
        return
    hidden = runtime.hub.hidden.get(entry.entry_id, set())
    await async_set_hidden(hass, entry, {*hidden, sender})
    connection.send_result(msg["id"])


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/park_senders",
        vol.Required("entry_id"): str,
        vol.Required("senders"): vol.All([str], vol.Length(min=1, max=500)),
        # a kind files the senders there; None takes them out of the parked ones again
        vol.Required("kind"): vol.Any(None, vol.In(PARK_KINDS)),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_park_senders(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Panel device list: file unknown senders as button, unused or ignored, or bring them back.

    Nothing is parked on its own: this is always the user's decision. A sender of a set-up
    device is refused, and so is the whole request (nothing is half done).
    """
    entry = hass.config_entries.async_get_entry(msg["entry_id"])
    if entry is None or entry.domain != DOMAIN or entry.state is not ConfigEntryState.LOADED:
        connection.send_error(msg["id"], "not_found", "gateway not loaded")
        return
    try:
        senders = {parse_id(text) for text in msg["senders"]}
    except ValueError:
        connection.send_error(msg["id"], "invalid_id", "invalid sender ID")
        return
    runtime = entry.runtime_data
    if msg["kind"] is not None and runtime.hub.configured() & {format_id(s) for s in senders}:
        connection.send_error(msg["id"], "known_device", "a sender is a set-up device")
        return
    await async_park(hass, entry, senders, msg["kind"])
    connection.send_result(msg["id"], {"count": len(senders)})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/sender_label",
        vol.Required("entry_id"): str,
        vol.Required("sender"): str,
        vol.Required("label"): vol.All(str, vol.Length(max=LABEL_MAX)),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_sender_label(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Panel device list: label an unknown sender (function, place); an empty label removes it."""
    entry = hass.config_entries.async_get_entry(msg["entry_id"])
    if entry is None or entry.domain != DOMAIN or entry.state is not ConfigEntryState.LOADED:
        connection.send_error(msg["id"], "not_found", "gateway not loaded")
        return
    try:
        sender = parse_id(msg["sender"])
    except ValueError:
        connection.send_error(msg["id"], "invalid_id", "invalid sender ID")
        return
    if any(device.owns(sender) for device in entry.runtime_data.devices.values()):
        connection.send_error(msg["id"], "known_device", "this sender is a set-up device")
        return
    await async_set_label(hass, entry, sender, msg["label"])
    connection.send_result(msg["id"])


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/gateway_settings",
        vol.Required("entry_id"): str,
        # the limits of the options flow
        vol.Required("settings"): {
            vol.Optional(CONF_MESSAGE_DELAY): vol.All(int, vol.Range(min=0, max=1000)),
            vol.Optional(CONF_DISCOVERY): bool,
            vol.Optional(CONF_FORGET_DAYS): vol.All(int, vol.Range(min=0, max=3650)),
            vol.Optional(CONF_PROXY_REPLAY): bool,
            vol.Optional(CONF_MODE): vol.In([MODE_ALWAYS, MODE_ON_DEMAND]),
            vol.Optional(CONF_REPEATER): vol.In([REPEATER_UNCHANGED, *REPEATER_LEVELS]),
            vol.Optional(CONF_ENTITY_PREFIX): bool,
        },
    }
)
@websocket_api.require_admin
@callback
def ws_gateway_settings(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Panel settings view: save the settings of one gateway.

    The same options as under the gateway's settings; saving them reloads the gateway like there.
    Options not sent stay as they are.
    """
    entry = hass.config_entries.async_get_entry(msg["entry_id"])
    if entry is None or entry.domain != DOMAIN:
        connection.send_error(msg["id"], "not_found", "gateway not found")
        return
    if foreign := msg["settings"].keys() - gateway_settings(entry).keys():
        connection.send_error(
            msg["id"], "not_applicable", f"not a setting of this gateway: {sorted(foreign)}"
        )
        return
    options = {**entry.options, **msg["settings"]}
    if CONF_GATEWAY_NUMBER not in options:  # assigned once, as in the options flow
        options[CONF_GATEWAY_NUMBER] = free_gateway_number(hass, entry)
    hass.config_entries.async_update_entry(entry, options=options)
    connection.send_result(msg["id"])


@websocket_api.websocket_command({vol.Required("type"): "enocean_eltako/about"})
@websocket_api.require_admin
@websocket_api.async_response
async def ws_about(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Version and links of the integration, from its manifest."""
    integration = await async_get_integration(hass, DOMAIN)
    connection.send_result(
        msg["id"],
        {
            "version": str(integration.version),
            "documentation": integration.documentation,
            "issue_tracker": integration.issue_tracker,
        },
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/external_senders",
        vol.Required("entry_id"): str,
        vol.Required("senders"): vol.All([str], vol.Length(min=1, max=127)),
        vol.Required("keep"): bool,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_external_senders(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Keep sender IDs of this gateway's pool for another system (a legacy controller) so Home
    Assistant never hands them out, or give them back. All or nothing."""
    entry = hass.config_entries.async_get_entry(msg["entry_id"])
    if entry is None or entry.domain != DOMAIN or entry.state is not ConfigEntryState.LOADED:
        connection.send_error(msg["id"], "not_found", "gateway not loaded")
        return
    try:
        senders = [parse_id(text) for text in msg["senders"]]
    except ValueError:
        connection.send_error(msg["id"], "invalid_id", "invalid sender ID")
        return
    store = entry.runtime_data.senders
    pool = store.pool
    before = {s: pool.get(s) for s in senders}
    if not msg["keep"] and any(getattr(a, "owner", None) != EXTERNAL for a in before.values()):
        # an ID of a device (or a free one) is not ours to hand back: nothing to do, say so
        connection.send_error(msg["id"], "not_external", "not a sender ID kept for another system")
        return
    try:
        for sender in senders:
            if msg["keep"]:
                pool.reserve_external(sender)
            else:
                pool.release_external(sender)
    except SenderIdError as err:
        for sender, allocation in before.items():  # nothing is half done
            pool.restore(sender, allocation)
        connection.send_error(msg["id"], err.reason, str(err))
        return
    await store.async_save()
    connection.send_result(msg["id"], {"count": len(senders)})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/forget_unknown",
        vol.Required("entry_id"): str,
        # only senders not heard for this many days; without it all of them
        vol.Optional("days"): vol.All(vol.Coerce(float), vol.Range(min=0.01, max=3650)),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_forget_unknown(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Panel device list: drop the unknown senders of this gateway, all or those not heard for
    `days` (heard again, listed again)."""
    entry = hass.config_entries.async_get_entry(msg["entry_id"])
    if entry is None or entry.domain != DOMAIN or entry.state is not ConfigEntryState.LOADED:
        connection.send_error(msg["id"], "not_found", "gateway not loaded")
        return
    connection.send_result(
        msg["id"], {"removed": async_forget_unknown(hass, entry, msg.get("days"))}
    )


def _pools(hass: HomeAssistant) -> dict[str, tuple[str, ConfigEntry, Any]]:
    """The sender pools of the loaded gateways by panel ID: radio per gateway, one per bus group."""
    pools: dict[str, tuple[str, ConfigEntry, Any]] = {}
    for entry in hass.config_entries.async_loaded_entries(DOMAIN):
        runtime = entry.runtime_data
        # a bus gateway has a radio pool only for IDs it took over before
        if runtime.bus is None or runtime.senders.pool.allocations():
            pools[f"radio:{entry.entry_id}"] = ("radio", entry, runtime.senders)
        if runtime.bus is not None:
            # the members of a bus group share one pool: listed once, under the first member
            bus_id = f"bus:{entry.data[CONF_BUS_GROUP]}"
            pools.setdefault(bus_id, ("bus", entry, runtime.bus.senders))
    return pools


def _pool_rows(hass: HomeAssistant, store: Any) -> list[dict[str, Any]]:
    titles = {
        s.unique_id: s.title
        for e in hass.config_entries.async_entries(DOMAIN, include_ignore=False)
        for s in e.subentries.values()
    }
    rows = []
    for sender, allocation in store.pool.allocations():
        _kind, _sep, rest = allocation.owner.partition(":")
        device, _sep, profile = rest.rpartition(":")
        rows.append(
            {
                "id": format_id(sender),
                "decimal": sender,
                "device": titles.get(device),  # None: the device was deleted, the ID is blocked
                "ref": device,
                "profile": profile,
                "state": allocation.state.value,
                "external": allocation.owner == EXTERNAL,
            }
        )
    return rows


@websocket_api.websocket_command({vol.Required("type"): "enocean_eltako/sender_pools"})
@websocket_api.require_admin
@callback
def ws_sender_pools(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Who uses which sender ID, per pool: the panel's sender ID table."""
    result = []
    for pool_id, (kind, entry, store) in _pools(hass).items():
        pool = store.pool
        result.append(
            {
                "id": pool_id,
                "kind": kind,
                "title": entry.title,
                "start": format_id(pool.start),
                "end": format_id(pool.start + pool.size - 1),
                "size": pool.size,
                "first": pool.start,
                "free": pool.free_count(),
                "next_free": format_id(nxt) if (nxt := pool.next_free()) is not None else None,
                # in the range but unusable without an allocation of ours (device IDs, bus aliases)
                "unavailable": [
                    s
                    for s in range(pool.start, pool.start + pool.size)
                    if pool.get(s) is None and not pool.is_free(s)
                ],
                "rows": _pool_rows(hass, store),
            }
        )
    connection.send_result(msg["id"], result)


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/sender_pools/free",
        vol.Required("pool"): str,
        vol.Required("sender"): str,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_free_sender(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Free a blocked sender ID once the actuator has forgotten it (teach-out done)."""
    found = _pools(hass).get(msg["pool"])
    if found is None:
        connection.send_error(msg["id"], "not_found", "pool not found")
        return
    store = found[2]
    try:
        sender = parse_id(msg["sender"])
    except ValueError:
        connection.send_error(msg["id"], "invalid_id", "invalid sender ID")
        return
    allocation = store.pool.get(sender)
    if allocation is None or allocation.state is not SenderState.BLOCKED:
        connection.send_error(msg["id"], "not_blocked", "only a blocked sender ID can be freed")
        return
    store.pool.confirm_teach_out(sender)
    await store.async_save()
    connection.send_result(msg["id"])


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/sender_pools/free_all",
        vol.Required("pool"): str,
        vol.Optional("senders"): [str],
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_free_senders(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Free the blocked sender IDs of a pool (the listed ones, else all) after their teach-out."""
    found = _pools(hass).get(msg["pool"])
    if found is None:
        connection.send_error(msg["id"], "not_found", "pool not found")
        return
    pool = found[2].pool
    if "senders" in msg:
        try:
            senders = [parse_id(s) for s in msg["senders"]]
        except ValueError:
            connection.send_error(msg["id"], "invalid_id", "invalid sender ID")
            return
        # all or nothing: one ID that is not blocked refuses the whole request
        for sender in senders:
            allocation = pool.get(sender)
            if allocation is None or allocation.state is not SenderState.BLOCKED:
                connection.send_error(
                    msg["id"], "not_blocked", "only a blocked sender ID can be freed"
                )
                return
    else:
        senders = [s for s, a in pool.allocations() if a.state is SenderState.BLOCKED]
    for sender in senders:
        pool.confirm_teach_out(sender)
    if senders:
        await found[2].async_save()
    connection.send_result(msg["id"], {"freed": len(senders)})


INSTALLATION_KINDS = ("module", "cabinet", "bus")
MAX_PAYLOAD_ITEMS = 64  # rows of a cabinet, channels of a module: the data check is stricter


@websocket_api.websocket_command({vol.Required("type"): "enocean_eltako/installation"})
@websocket_api.require_admin
@websocket_api.async_response
async def ws_installation(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """The bus as documented (buses, cabinets, modules), its checks and the catalog."""
    connection.send_result(msg["id"], (await async_get_installation(hass)).payload())


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/installation/set",
        vol.Required("kind"): vol.In(INSTALLATION_KINDS),
        vol.Required("item"): vol.All(dict, vol.Length(max=MAX_PAYLOAD_ITEMS)),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_installation_set(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Add or change a module, a cabinet with its rows or a bus; checked before it is kept.

    A module must fit its row (half-TE grid, width, no overlap) and its addresses lie in 1 to
    126; a duplicate address is kept and named by the checks. The result is the whole store
    with its checks, and the ID of what was saved.
    """
    installation = await async_get_installation(hass)
    setter = {
        "module": installation.set_module,
        "cabinet": installation.set_cabinet,
        "bus": installation.set_bus,
    }[msg["kind"]]
    saved, reason = setter(msg["item"])
    if saved is None:
        connection.send_error(msg["id"], reason, f"the {msg['kind']} was not saved: {reason}")
        return
    connection.send_result(msg["id"], {"id": saved["id"], **installation.payload()})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/installation/remove",
        vol.Required("kind"): vol.In(INSTALLATION_KINDS),
        vol.Required("item_id"): vol.All(str, vol.Length(min=1, max=32)),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_installation_remove(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Remove a module, a cabinet (its modules keep no place) or an empty bus."""
    installation = await async_get_installation(hass)
    if msg["kind"] == "bus":
        reason = installation.remove_bus(msg["item_id"])
    elif msg["kind"] == "cabinet":
        reason = "" if installation.remove_cabinet(msg["item_id"]) else "not_found"
    else:
        reason = "" if installation.remove_module(msg["item_id"]) else "not_found"
    if reason:
        connection.send_error(msg["id"], reason, f"the {msg['kind']} was not removed: {reason}")
        return
    connection.send_result(msg["id"], installation.payload())


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/installation/document_fam14",
        vol.Required("bus_id"): vol.All(str, vol.Length(min=1, max=32)),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_installation_document_fam14(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Document what was read through the FAM14 and is not documented yet."""
    installation = await async_get_installation(hass)
    if (result := installation.document_fam14(msg["bus_id"])) is None:
        connection.send_error(msg["id"], "not_found", "nothing was read on this bus")
        return
    connection.send_result(msg["id"], {**installation.payload(), "result": result})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/installation/name_sender",
        vol.Required("sender_id"): vol.Match(r"^[0-9A-F]{2}(-[0-9A-F]{2}){3}$"),
        vol.Required("name"): vol.All(str, vol.Length(max=80)),
        vol.Required("bus_id"): vol.All(str, vol.Length(min=1, max=32)),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_installation_name_sender(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """A name for a taught-in sender Home Assistant does not know."""
    installation = await async_get_installation(hass)
    if not installation.name_sender(msg["bus_id"], msg["sender_id"], msg["name"].strip()):
        connection.send_error(msg["id"], "no_gateway", "no gateway is loaded")
        return
    connection.send_result(msg["id"], installation.payload())


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/installation/move",
        vol.Required("module_id"): vol.All(str, vol.Length(min=1, max=32)),
        vol.Required("direction"): vol.In([-1, 1]),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_installation_move(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Arrange a module on its rail: swap it with its left or right neighbour, or at the end of
    the row move it by half a TE; refused when it would overlap or leave the row."""
    installation = await async_get_installation(hass)
    if reason := installation.move_module(msg["module_id"], msg["direction"]):
        connection.send_error(msg["id"], reason, f"the module was not moved: {reason}")
        return
    connection.send_result(msg["id"], installation.payload())


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/installation/move_cabinet",
        vol.Required("cabinet_id"): vol.All(str, vol.Length(min=1, max=32)),
        vol.Required("direction"): vol.In([-1, 1]),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_installation_move_cabinet(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Change the order of the cabinets: the bus runs through them one after the other."""
    installation = await async_get_installation(hass)
    if reason := installation.move_cabinet(msg["cabinet_id"], msg["direction"]):
        connection.send_error(msg["id"], reason, f"the cabinet was not moved: {reason}")
        return
    connection.send_result(msg["id"], installation.payload())


MAX_LISTEN = 120  # seconds a listening session may last
LISTEN_PROGRESS = 5  # seconds between progress events


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/installation/listen",
        vol.Required("bus_id"): vol.All(str, vol.Length(min=1, max=32)),
        vol.Required("seconds"): vol.All(int, vol.Range(min=0, max=MAX_LISTEN)),
        # the panel asks for an explicit yes before it reads the bus
        vol.Required("opt_in"): True,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_installation_listen(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Read the bus on demand, only by listening.

    Nothing is sent: the FAM14 itself queries the confirmation telegrams of the actuators and
    sends them with its base ID plus the device address. The session takes what the gateways of
    the bus heard before and listens for the given seconds more; it ends by itself (events
    "progress", then "done" with the comparison) or when the panel unsubscribes.
    """
    installation = await async_get_installation(hass)
    access = installation.access(msg["bus_id"])
    if access is None:
        connection.send_error(msg["id"], "not_found", "no such bus")
        return
    heard = installation.heard_before(msg["bus_id"])
    hub = async_get_hub(hass)

    @callback
    def collect(received: ReceivedTelegram) -> None:
        if received.gateway in access:
            t = received.telegram
            heard.append(
                Heard(
                    t.sender,
                    received.gateway,
                    access[received.gateway],
                    t.rorg,
                    t.data,
                    received.timestamp,
                )
            )

    remove = hub.dispatcher.add_listener(None, collect)

    async def run() -> None:
        try:
            left = msg["seconds"]
            while left > 0:
                step = min(LISTEN_PROGRESS, left)
                await asyncio.sleep(step)
                left -= step
                connection.send_message(
                    websocket_api.event_message(
                        msg["id"], {"type": "progress", "left": left, "heard": len(heard)}
                    )
                )
        finally:
            remove()
        installation.observe(msg["bus_id"], heard, msg["seconds"])
        connection.send_message(
            websocket_api.event_message(msg["id"], {"type": "done", **installation.payload()})
        )

    # the result first: the task may finish at once (no seconds to listen) and send "done"
    connection.send_result(msg["id"])
    task = hass.async_create_task(run(), "enocean_eltako bus listening")

    @callback
    def stop() -> None:
        task.cancel()  # the listener goes in run's finally

    connection.subscriptions[msg["id"]] = stop


def _cancel(task: asyncio.Task[None]) -> None:
    task.cancel()


def _bus_gateway(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
    installation: Installation,
) -> ConfigEntry | None:
    """The FAM14 gateway of the bus when the bus is free, else None after telling the panel.
    _start_bus_action must follow without awaiting anything in between."""
    entry_id = installation.fam14_gateways().get(msg["bus_id"])
    entry = hass.config_entries.async_get_entry(entry_id) if entry_id else None
    if entry is None or entry.runtime_data.bus is None:
        connection.send_error(msg["id"], "no_gateway", "no FAM14 gateway reaches this bus")
        return None
    if async_get_hub(hass).bus_read_lock.locked():
        connection.send_error(msg["id"], "busy", "the bus is in use already")
        return None
    return entry


@callback
def _send_event(
    connection: websocket_api.ActiveConnection, msg_id: int, event: dict[str, Any]
) -> None:
    connection.send_message(websocket_api.event_message(msg_id, event))


# what runs under the lock; returns what to do once the bus is free again (send "done")
type BusAction = Callable[[Gateway, Callable[[], None]], Awaitable[Callable[[], None]]]


async def _start_bus_action(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
    installation: Installation,
    entry: ConfigEntry,
    action: BusAction,
    *,
    name: str,
    unsubscribe: Callable[[asyncio.Task[None]], None],
) -> None:
    """Run an action that locks the bus of a FAM14: one at a time, the other gateways of the bus
    holding their sends, cancelled (which unlocks the bus) on unload and shutdown. Sends the
    result of the command, then the events of the action or "failed"."""
    group = entry.runtime_data.bus.group
    hub = async_get_hub(hass)
    lock = hub.bus_read_lock
    await lock.acquire()  # free: nothing awaits between the check and this

    async def run() -> None:
        # The FAM14 executes no radio command while its bus is locked, whichever gateway sends
        # it: the other gateways of this bus hold theirs back too (exclusive() does it for the
        # bus group). Gateways of another bus carry on.
        others = [
            e.runtime_data.queue
            for e in hass.config_entries.async_loaded_entries(DOMAIN)
            if (e.runtime_data.bus is None or e.runtime_data.bus.group is not group)
            and (
                held_while_read(
                    installation.data, msg["bus_id"], e.entry_id, e.runtime_data.bus is not None
                )
                or installation.commands_bus(e, msg["bus_id"], entry.data[CONF_BASE_ID])
            )
        ]
        for queue in others:
            queue.pause()
        try:
            async with group.exclusive(entry.entry_id) as gateway:
                finish = await action(gateway, lambda: hub.locked_buses.add(entry.entry_id))
        except BusReadError as err:
            _send_event(connection, msg["id"], {"type": "failed", "code": err.code})
        except (OSError, TimeoutError):
            _send_event(connection, msg["id"], {"type": "failed", "code": "not_connected"})
        except Exception:
            # the panel must not wait for ever
            _LOGGER.exception("%s failed", name)
            _send_event(connection, msg["id"], {"type": "failed", "code": "other"})
        else:
            try:
                finish()
            except Exception:
                _LOGGER.exception("The result of the %s could not be sent", name)
                _send_event(connection, msg["id"], {"type": "failed", "code": "other"})
        finally:
            for queue in others:
                queue.resume()

    # the result first, so events never come before it
    connection.send_result(msg["id"])
    task = hass.async_create_task(run(), f"enocean_eltako {name}", eager_start=False)
    entry.runtime_data.bus_read = task  # the unload of the entry cancels it first

    @callback
    def shutting_down(_event: Event) -> None:
        task.cancel()  # unlocks the bus while Home Assistant waits for the task

    remove_stop = hass.bus.async_listen(EVENT_HOMEASSISTANT_STOP, shutting_down)

    @callback
    def finished(task: asyncio.Task[None]) -> None:
        # however the task ends, also when it is cancelled before it started
        # an unload or a shutdown: a panel that still listens must not wait for ever (one that
        # unsubscribed is gone from the subscriptions)
        if task.cancelled() and msg["id"] in connection.subscriptions:
            _send_event(connection, msg["id"], {"type": "failed", "code": "cancelled"})
        lock.release()
        hub.bus_write_stops.pop(msg["bus_id"], None)
        remove_stop()

    task.add_done_callback(finished)

    @callback
    def stop() -> None:
        unsubscribe(task)

    connection.subscriptions[msg["id"]] = stop


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/installation/read_fam14",
        vol.Required("bus_id"): vol.All(str, vol.Length(min=1, max=32)),
        # the panel asks for an explicit yes before it locks the bus
        vol.Required("opt_in"): True,
        # also what is taught into the actuators: the bus stays locked far longer
        vol.Optional("senders", default=False): bool,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_installation_read_fam14(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Base ID and device list, asked from the FAM14 over its USB port. The bus is locked
    meanwhile and nothing is sent to it. Events "progress", then "done" or "failed";
    unsubscribing cancels and unlocks the bus."""
    installation = await async_get_installation(hass)
    if (entry := _bus_gateway(hass, connection, msg, installation)) is None:
        return

    def send(event: dict[str, Any]) -> None:
        _send_event(connection, msg["id"], event)

    def keep(inventory: Inventory) -> None:
        installation.record_fam14(msg["bus_id"], inventory)
        send({"type": "devices", **installation.payload()})

    async def read(gateway: Gateway, on_unlock_failed: Callable[[], None]) -> Callable[[], None]:
        inventory = await read_bus(
            gateway.bus_request,
            progress=lambda address, found: send(
                {"type": "progress", "address": address, "found": found}
            ),
            on_unlock_failed=on_unlock_failed,
            with_senders=msg["senders"],
            on_devices=keep,
            sender_progress=lambda index, readable, senders: send(
                {
                    "type": "progress",
                    "phase": "senders",
                    "address": readable[index - 1],
                    "index": index,
                    "total": len(readable),
                    "done": {str(address): len(rows) for address, rows in senders.items()},
                    "pending": list(readable[index:]),
                }
            ),
        )

        def done() -> None:
            installation.record_fam14(msg["bus_id"], inventory)
            send({"type": "done", **installation.payload()})

        return done

    await _start_bus_action(
        hass,
        connection,
        msg,
        installation,
        entry,
        read,
        name="FAM14 reading",
        unsubscribe=_cancel,  # read_bus unlocks the bus
    )


def _integer(value: Any) -> int:
    """A number, not true or false (which Python counts as 1 and 0)."""
    if type(value) is not int:
        raise vol.Invalid("not an integer")
    return value


_WRITE_TARGET = vol.Schema(
    {
        vol.Required("address"): _integer,  # the actuator's first address
        vol.Required("channels"): _integer,  # bit mask, bit 0 = channel 1
        vol.Required("function"): str,  # as the reading's "write" lists them
        vol.Required("key"): _integer,
    }
)


def _write_jobs(
    reading: dict[str, Any], sender: int, targets: list[dict[str, Any]]
) -> list[tuple[Job, Layout]] | None:
    """The jobs for the targets, None when one of them must not be written."""
    if sender == BROADCAST:
        return None
    jobs: list[tuple[Job, Layout]] = []
    for target in targets:
        device = next((d for d in reading["devices"] if d["address"] == target["address"]), None)
        if device is None:
            return None
        if (layout := reading_layout(device)) is None:
            return None
        function = next((f for f in layout.functions if f.id == target["function"]), None)
        if function is None:
            return None
        try:  # sender 0, the key and the channels
            plan_rows(layout, {}, sender, function, target["key"], target["channels"])
        except ValueError:
            return None
        # one row for all channels: asking for some of them would change the others too
        if function.all_channels and target["channels"] != (1 << layout.channels) - 1:
            return None
        job = Job(
            target["address"],
            bytes.fromhex(device["code"]),
            function.id,
            target["key"],
            target["channels"],
        )
        jobs.append((job, layout))
    return jobs


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/installation/write_senders",
        vol.Required("bus_id"): vol.All(str, vol.Length(min=1, max=32)),
        vol.Required("sender"): vol.Match(r"^[0-9A-Fa-f]{2}(-[0-9A-Fa-f]{2}){3}$"),
        vol.Required("targets"): vol.All([_WRITE_TARGET], vol.Length(min=1, max=64)),
        # it changes the actuators' memory: the panel asks for an explicit yes
        vol.Required("confirmed"): vol.All(bool, True),  # not 1
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_installation_write_senders(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Experimental: teach a sender into actuators, written over the FAM14's bus. Everything
    that can be checked without the bus is checked before it is locked. Events "progress", then
    "done" or "failed"; stop_write or unsubscribing ends it after the actuator it is at."""
    installation = await async_get_installation(hass)
    if (entry := _bus_gateway(hass, connection, msg, installation)) is None:
        return
    bus_id = msg["bus_id"]
    if (reading := installation.fam14_read.get(bus_id)) is None:
        connection.send_error(msg["id"], "no_reading", "this bus was not read yet")
        return
    sender = parse_id(msg["sender"])
    base_id = parse_id(reading["base_id"])
    if (targets := _write_jobs(reading, sender, msg["targets"])) is None:
        connection.send_error(msg["id"], "invalid_target", "this cannot be written")
        return
    if refusal := installation.sender_refusal(sender, base_id, targets):
        connection.send_error(msg["id"], refusal, "this sender does not belong there")
        return
    jobs = [job for job, _ in targets]
    stopped = asyncio.Event()

    def send(event: dict[str, Any]) -> None:
        _send_event(connection, msg["id"], event)

    def progress(index: int, address: int) -> None:
        try:
            send({"type": "progress", "index": index, "total": len(jobs), "address": address})
        except Exception:  # noqa: BLE001  # the write goes on
            _LOGGER.warning("The progress of a bus write could not be sent", exc_info=True)

    async def write(gateway: Gateway, on_unlock_failed: Callable[[], None]) -> Callable[[], None]:
        installation.bus_writes.begin(bus_id)
        results = await write_senders(
            gateway.bus_request,
            base_id,
            sender,
            jobs,
            progress=progress,
            should_stop=stopped.is_set,
            on_write=partial(installation.bus_writes.intend, bus_id, sender),
            on_unlock_failed=on_unlock_failed,
        )
        # at once: nothing that follows may lose it
        installation.record_bus_write(bus_id, sender, results)

        def done() -> None:
            send(
                {
                    "type": "done",
                    "results": [_write_result(r) for r in results],
                    **installation.payload(),
                }
            )

        return done

    async_get_hub(hass).bus_write_stops[bus_id] = stopped
    await _start_bus_action(
        hass,
        connection,
        msg,
        installation,
        entry,
        write,
        name="bus writing",
        # never cancelled for this: a write under way is finished and read back
        unsubscribe=lambda _: stopped.set(),
    )


def _write_result(result: JobResult) -> dict[str, Any]:
    return {
        "address": result.address,
        "status": result.status,
        "channels": {str(mask): state for mask, state in result.channels.items()},
        "written": [{"row": row, "bytes": data.hex().upper()} for row, data in result.written],
    }


@websocket_api.websocket_command(
    {
        vol.Required("type"): "enocean_eltako/installation/stop_write",
        vol.Required("bus_id"): vol.All(str, vol.Length(min=1, max=32)),
    }
)
@websocket_api.require_admin
@callback
def ws_installation_stop_write(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """End the write on a bus after the actuator it is at; "stopping": whether one runs."""
    stopped = async_get_hub(hass).bus_write_stops.get(msg["bus_id"])
    if stopped is not None:
        stopped.set()
    connection.send_result(msg["id"], {"stopping": stopped is not None})
