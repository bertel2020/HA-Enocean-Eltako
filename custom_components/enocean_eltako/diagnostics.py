"""Diagnostics: connection, counters, queue, sender pool and the last telegrams."""

from __future__ import annotations

from typing import Any

from homeassistant.components.diagnostics import REDACTED, async_redact_data
from homeassistant.const import CONF_HOST
from homeassistant.core import HomeAssistant

from . import EnOceanEltakoConfigEntry
from .const import CONF_PROXY_REPLAY
from .installation import DATA_INSTALLATION
from .protocol.ids import format_id
from .protocol.transport import TcpConnection
from .proxy_status import CONF_PROXY_STATUS_PORT, DEFAULT_STATUS_PORT

TELEGRAMS = 100
# the network address of a LAN gateway; IDs, serial port and counters are what an issue needs
TO_REDACT = {CONF_HOST}


def _bus_memory(hass: HomeAssistant, entry_id: str) -> dict[str, Any]:
    """The memory rows of the last reading of the buses this gateway reaches."""
    if (installation := hass.data.get(DATA_INSTALLATION)) is None:
        return {}
    return {
        bus_id: rows
        for bus_id, rows in installation.fam14_memory.items()
        if entry_id in (installation.access(bus_id) or {})
    }


def _bus_writes(hass: HomeAssistant, entry_id: str) -> dict[str, Any]:
    """What was written into actuator memory on the buses this gateway reaches."""
    if (installation := hass.data.get(DATA_INSTALLATION)) is None:
        return {}
    return {
        bus["id"]: entries
        for bus in installation.data["buses"]
        if entry_id in (installation.access(bus["id"]) or {})
        and (entries := installation.bus_writes.entries(bus["id"]))
    }


async def async_get_config_entry_diagnostics(
    hass: HomeAssistant, entry: EnOceanEltakoConfigEntry
) -> dict[str, Any]:
    runtime = entry.runtime_data
    connection = runtime.gateway.connection
    return {
        "entry": {
            "title": entry.title,
            "data": async_redact_data(dict(entry.data), TO_REDACT),
            "options": dict(entry.options),
        },
        "gateway": {
            "connected": runtime.gateway.connected,
            "connection": (
                f"{REDACTED}:{connection.port}"
                if isinstance(connection, TcpConnection)
                else str(connection)
            ),
            "telegrams_received": runtime.gateway.telegrams_received,
            "polls_dropped": runtime.gateway.polls_dropped,
            "bytes_received": runtime.gateway.bytes_received,
            "bytes_unparsed": runtime.gateway.bytes_unparsed,
            "ignored_packets": dict(runtime.gateway.ignored),
            "on_demand": runtime.on_demand,
        },
        "proxy": (
            {
                "status_url": f"http://{REDACTED}:"
                f"{entry.data.get(CONF_PROXY_STATUS_PORT, DEFAULT_STATUS_PORT)}/api/status",
                "status": runtime.proxy,
                "last_error": runtime.proxy_error,
            }
            if entry.options.get(CONF_PROXY_REPLAY)
            else None
        ),
        "bus_group": runtime.bus.group.as_dict() if runtime.bus else None,
        "bus_sender_pool": runtime.bus.senders.pool.as_dict() if runtime.bus else None,
        "dispatcher": runtime.hub.dispatcher.stats.as_dict(),
        "send_queue": {"length": len(runtime.queue), **runtime.queue.stats.as_dict()},
        "sender_pool": runtime.senders.pool.as_dict(),
        "devices": [
            {
                "title": d.subentry.title,
                "model": d.model.id,
                "device_id": format_id(d.device_id),
                "senders": {profile: format_id(s) for profile, s in d.senders.items()},
                "receive_eep": str(d.model.receive) if d.model.receive else None,
                "send_eep": str(d.model.send) if d.model.send else None,
                "last_telegram": d.last_received.timestamp if d.last_received else None,
            }
            for d in runtime.devices.values()
        ],
        # what the last reading through a FAM14 of this gateway's bus found in the actuator memories
        "bus_memory": _bus_memory(hass, entry.entry_id),
        "bus_writes": _bus_writes(hass, entry.entry_id),
        "telegrams": [e.as_dict() for e in runtime.hub.monitor.history(entry.entry_id, TELEGRAMS)],
    }
