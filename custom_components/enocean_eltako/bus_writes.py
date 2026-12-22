"""The log of what was written into actuator memory through a FAM14, per bus.

A row is logged as "unconfirmed" right before it is sent, so it is known also when the action is
cancelled or Home Assistant stops; the result of the action settles it. In a store of its own
(enocean_eltako.bus_writes, version 1). Nothing here may get in the way of a write: the methods
that log do not raise.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Sequence
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store

from .const import DOMAIN
from .protocol.bus.write import JobResult
from .protocol.ids import format_id

_LOGGER = logging.getLogger(__name__)

STORAGE_KEY = f"{DOMAIN}.bus_writes"
STORAGE_VERSION = 1
MAX_ENTRIES = 100  # per bus


class BusWrites:
    """The entries of each bus, oldest first: time, address, sender, row, bytes, status
    ("unconfirmed", "done" or the status of the job that failed)."""

    def __init__(self, hass: HomeAssistant) -> None:
        self._store: Store[dict[str, list[dict[str, Any]]]] = Store(
            hass, STORAGE_VERSION, STORAGE_KEY
        )
        self._entries: dict[str, list[dict[str, Any]]] = {}
        # per bus the entries of the running action that its result has not settled
        self._open: dict[str, list[dict[str, Any]]] = {}

    async def async_load(self) -> None:
        stored = await self._store.async_load() or {}
        self._entries = {bus: list(rows) for bus, rows in stored.items() if isinstance(rows, list)}

    def entries(self, bus_id: str) -> list[dict[str, Any]]:
        return [dict(entry) for entry in self._entries.get(bus_id, [])]

    def begin(self, bus_id: str) -> None:
        """A new write action: what an earlier one left open (cancelled) stays unconfirmed."""
        self._open.pop(bus_id, None)

    def intend(self, bus_id: str, sender: int, address: int, row: int, data: bytes) -> None:
        """A row is about to be sent."""
        try:
            entry = self._add(bus_id, format_id(sender), address, row, data, "unconfirmed")
            self._open.setdefault(bus_id, []).append(entry)
            self._save()
        except Exception:  # noqa: BLE001  # the write goes on
            _LOGGER.warning(
                "The bus write to address %s could not be logged", address, exc_info=True
            )

    def record(self, bus_id: str, sender: int, results: Sequence[JobResult]) -> None:
        """The result of an action: settle what was announced, add what was not."""
        try:
            sender_id = format_id(sender)
            still = [e for e in self._open.pop(bus_id, []) if e["sender"] == sender_id]
            for result in results:
                for row, data in result.written:
                    wanted = (result.address, row, data.hex().upper())
                    for entry in still:
                        if (entry["address"], entry["row"], entry["bytes"]) == wanted:
                            entry["status"] = "done"
                            still.remove(entry)
                            break
                    else:
                        self._add(bus_id, sender_id, result.address, row, data, "done")
            # only after all written rows: one address may have several jobs
            for result in results:
                if result.status not in ("done", "not_run"):
                    for entry in [e for e in still if e["address"] == result.address]:
                        entry["status"] = result.status
                        still.remove(entry)
            self._save()
        except Exception:  # noqa: BLE001  # the result must still reach the user
            _LOGGER.warning("The result of a bus write could not be logged", exc_info=True)

    def _add(
        self, bus_id: str, sender: str, address: int, row: int, data: bytes, status: str
    ) -> dict[str, Any]:
        entry = {
            "time": time.time(),
            "address": address,
            "sender": sender,
            "row": row,
            "bytes": data.hex().upper(),
            "status": status,
        }
        entries = self._entries.setdefault(bus_id, [])
        entries.append(entry)
        del entries[:-MAX_ENTRIES]
        return entry

    def _save(self) -> None:
        # at once: an entry is there for the case that something goes wrong right after it
        self._store.async_delay_save(lambda: self._entries, 0)
