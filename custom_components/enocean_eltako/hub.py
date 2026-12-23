"""Shared state of all gateway entries: dispatcher, sender IDs, monitor, bus groups."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import dataclass, field
from functools import partial

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.util.hass_dict import HassKey

from .const import DOMAIN
from .notes import Notes
from .protocol.bus_group import BusGroup, BusMember
from .protocol.dispatcher import Dispatcher, ReceivedTelegram
from .protocol.ids import format_id
from .protocol.monitor import TelegramMonitor
from .protocol.send_queue import SendQueue
from .protocol.sender_pool import BUS_POOL_START, SenderRegistry
from .senders import SenderStore, bus_key

HANDOVER_SECONDS = 600


@dataclass
class BusGroupRuntime:
    group: BusGroup
    senders: SenderStore  # bus sender IDs (00-00-B0-xx), shared by all members


@dataclass
class BusHold:
    """The send queues held back while a FAM14 bus is in use. A gateway that is loaded
    meanwhile joins through add(), so its new queue is held too."""

    applies: Callable[[ConfigEntry], bool]
    queues: list[SendQueue] = field(default_factory=list)

    def add(self, entry: ConfigEntry, queue: SendQueue) -> None:
        if self.applies(entry):
            queue.pause()
            self.queues.append(queue)

    def release(self) -> None:
        for queue in self.queues:
            queue.resume()
        self.queues.clear()


@dataclass
class Hub:
    """One per Home Assistant instance; every gateway entry feeds its dispatcher."""

    dispatcher: Dispatcher = field(default_factory=Dispatcher)
    # the IDs of the devices set up on any gateway (see configured_senders)
    configured: Callable[[], set[str]] = set
    senders: SenderRegistry = field(default_factory=SenderRegistry)
    monitor: TelegramMonitor = field(default_factory=TelegramMonitor)
    bus_groups: dict[str, BusGroupRuntime] = field(default_factory=dict)
    # unknown senders heard (last telegram each), offered under "Add device"
    discovered: dict[int, ReceivedTelegram] = field(default_factory=dict)
    # the sender the panel's "add as device" handed over (sender ID, monotonic time): the next
    # "Add device" of its gateway goes straight to it, within HANDOVER_SECONDS
    handed_over: tuple[int, float] | None = None
    hidden: dict[str, set[int]] = field(default_factory=dict)  # parked senders per gateway, stored
    # the kind of each parked sender (button, unused, ignored); a sender missing here is ignored
    parked: dict[str, dict[int, str]] = field(default_factory=dict)
    # the user's short label for an unknown sender (function, place), per gateway, stored
    labels: dict[str, dict[int, str]] = field(default_factory=dict)
    notes: dict[str, Notes] = field(default_factory=dict)  # per gateway entry, stored
    card_timer: dict[str, Callable[[], None]] = field(
        default_factory=dict
    )  # pending card refreshes
    _bus_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    # one reading through a FAM14 at a time
    bus_read_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    bus_hold: BusHold | None = None
    # bus ID -> set to stop the write that runs on it, after the actuator it is at
    bus_write_stops: dict[str, asyncio.Event] = field(default_factory=dict)
    # gateway entries whose unlock was not confirmed: sent again at the next connect
    locked_buses: set[str] = field(default_factory=set)

    def __post_init__(self) -> None:
        self.dispatcher.add_monitor(self.monitor.received)

    async def async_join_bus_group(
        self, hass: HomeAssistant, key: str, member: BusMember
    ) -> BusGroupRuntime:
        """Add a gateway to its bus group, creating the group and its sender pool."""
        async with self._bus_lock:
            if (runtime := self.bus_groups.get(key)) is None:
                pool = self.senders.create_pool(bus_key(key), BUS_POOL_START)
                store = SenderStore(hass, bus_key(key), pool)
                await store.async_load()
                runtime = self.bus_groups[key] = BusGroupRuntime(BusGroup(key), store)
            runtime.group.add(member)
            return runtime

    def leave_bus_group(self, key: str, member_key: str) -> None:
        if (runtime := self.bus_groups.get(key)) is None:
            return
        runtime.group.remove(member_key)
        if not len(runtime.group):
            del self.bus_groups[key]
            self.senders.remove_pool(bus_key(key))


DATA_HUB: HassKey[Hub] = HassKey(DOMAIN)


def configured_senders(hass: HomeAssistant) -> set[str]:
    """The IDs of the devices set up on any gateway, loaded or not.

    A device is heard by every gateway in reach (by radio, or on the bus by the FAM14), so it
    must not count as unknown on any of them, only on the one it was added to.
    """
    ids: set[str] = set()
    for entry in hass.config_entries.async_entries(DOMAIN, include_ignore=False):
        ids.update(s.unique_id.split("_")[0] for s in entry.subentries.values() if s.unique_id)
        # a device with several IDs (FUTH) lists the others only once it is loaded
        if (runtime := getattr(entry, "runtime_data", None)) is not None:
            for device in runtime.devices.values():
                ids.update(format_id(sender) for sender in device.radio_ids)
    return ids


def async_get_hub(hass: HomeAssistant) -> Hub:
    if (hub := hass.data.get(DATA_HUB)) is None:
        hub = hass.data[DATA_HUB] = Hub(configured=partial(configured_senders, hass))
    return hub
