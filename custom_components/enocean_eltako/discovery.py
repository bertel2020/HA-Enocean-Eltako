"""Discovery: senders no device listens to are offered under "Add device" of the gateway.

The hub keeps the last telegram of each unknown sender (the newest MAX_DISCOVERED); the
device flow lists them as "Discovered devices". One card per gateway in
Home Assistant's "Discovered" area announces them (a config flow of its own, replaced
whenever the count changes) and is refreshed whenever the gateway loads. Senders that are
not the user's can be hidden per gateway (stored, shown again from the gateway's options).
Our own sender IDs (pools) are skipped; a gateway can switch discovery off in its options.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.config_entries import SOURCE_INTEGRATION_DISCOVERY
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import discovery_flow
from homeassistant.helpers.event import async_call_later, async_track_time_interval
from homeassistant.helpers.selector import SelectOptionDict
from homeassistant.helpers.storage import Store

from .const import CONF_DISCOVERY, CONF_FORGET_DAYS, DEFAULT_FORGET_DAYS, DOMAIN
from .protocol.dispatcher import ReceivedTelegram
from .protocol.eep.teach_in import decode_teach_in_4bs
from .protocol.ids import format_id, parse_id
from .protocol.telegram import RadioTelegram, Rorg

if TYPE_CHECKING:
    from . import EnOceanEltakoConfigEntry


MAX_DISCOVERED = 100
FORGET_CHECK = timedelta(hours=6)  # how often unknown senders gone quiet for too long are dropped
STORAGE_VERSION = 2

# Where a parked sender is filed: the user's decision, never made automatically.
PARK_BUTTON = "button"  # a wall switch taught straight into actuators
PARK_UNUSED = "unused"  # known, part of the installation, not in use in Home Assistant
PARK_IGNORED = "ignored"  # cannot be placed, or not the user's
PARK_KINDS = (PARK_BUTTON, PARK_UNUSED, PARK_IGNORED)


class _HiddenStore(Store[dict[str, Any]]):
    """Version 1 kept a list of hidden IDs; every one of them becomes "ignored"."""

    async def _async_migrate_func(
        self, old_major_version: int, old_minor_version: int, old_data: dict[str, Any]
    ) -> dict[str, Any]:
        if old_major_version == 1:
            return {"senders": {s: PARK_IGNORED for s in old_data.get("ids", [])}}
        return old_data


def _write_lock(hass: HomeAssistant, kind: str, entry_id: str) -> asyncio.Lock:
    """One lock per file: saves run in the order they were asked for (a Store is new each time,
    so two writes in the executor could finish in the wrong order and keep the older state)."""
    locks: dict[str, asyncio.Lock] = hass.data.setdefault(f"{DOMAIN}_{kind}_locks", {})
    return locks.setdefault(entry_id, asyncio.Lock())


def _store(hass: HomeAssistant, entry_id: str) -> _HiddenStore:
    return _HiddenStore(hass, STORAGE_VERSION, f"{DOMAIN}.hidden.{entry_id}")


async def async_load_hidden(hass: HomeAssistant, entry: EnOceanEltakoConfigEntry) -> None:
    """Read the parked senders of this gateway into the hub."""
    stored = await _store(hass, entry.entry_id).async_load() or {}
    kinds: dict[int, str] = {}
    for text, kind in stored.get("senders", {}).items():
        try:
            kinds[parse_id(text)] = kind if kind in PARK_KINDS else PARK_IGNORED
        except ValueError:
            continue
    hub = entry.runtime_data.hub
    hub.hidden[entry.entry_id] = set(kinds)
    hub.parked[entry.entry_id] = kinds


LABEL_MAX = 60


def _label_store(hass: HomeAssistant, entry_id: str) -> Store[dict[str, Any]]:
    return Store(hass, 1, f"{DOMAIN}.sender_labels.{entry_id}")


async def async_load_labels(hass: HomeAssistant, entry: EnOceanEltakoConfigEntry) -> None:
    """Read the labels of this gateway's unknown senders into the hub."""
    stored = await _label_store(hass, entry.entry_id).async_load() or {}
    labels: dict[int, str] = {}
    for text, label in stored.get("labels", {}).items():
        try:
            labels[parse_id(text)] = str(label)[:LABEL_MAX]
        except ValueError:
            continue
    entry.runtime_data.hub.labels[entry.entry_id] = labels


async def async_set_label(
    hass: HomeAssistant, entry: EnOceanEltakoConfigEntry, sender: int, label: str
) -> None:
    """Label an unknown sender; an empty label removes it."""
    labels = entry.runtime_data.hub.labels.setdefault(entry.entry_id, {})
    if label := label.strip()[:LABEL_MAX]:
        labels[sender] = label
    else:
        labels.pop(sender, None)
    data = {"labels": {format_id(s): v for s, v in sorted(labels.items())}}
    async with _write_lock(hass, "labels", entry.entry_id):
        await _label_store(hass, entry.entry_id).async_save(data)


async def async_remove_labels(hass: HomeAssistant, entry_id: str) -> None:
    await _label_store(hass, entry_id).async_remove()


def parked_kinds(entry: EnOceanEltakoConfigEntry) -> dict[int, str]:
    """The kind of every parked sender of this gateway (a sender without one is "ignored")."""
    hub = entry.runtime_data.hub
    kinds = hub.parked.get(entry.entry_id, {})
    return {s: kinds.get(s, PARK_IGNORED) for s in hub.hidden.get(entry.entry_id, ())}


async def async_set_hidden(
    hass: HomeAssistant,
    entry: EnOceanEltakoConfigEntry,
    senders: set[int],
    refresh: bool = True,
    kinds: dict[int, str] | None = None,
) -> None:
    """Replace the parked senders of this gateway and refresh the notification.

    A sender that is new to the set is filed under kinds[sender], else as "ignored"; one that
    stays keeps its kind unless kinds names another.
    """
    hub = entry.runtime_data.hub
    old = parked_kinds(entry)
    filed = {s: (kinds or {}).get(s) or old.get(s) or PARK_IGNORED for s in senders}
    hub.hidden[entry.entry_id] = set(filed)
    hub.parked[entry.entry_id] = filed
    for sender in senders:
        hub.discovered.pop(sender, None)
    data = {"senders": {format_id(s): k for s, k in sorted(filed.items())}}
    async with _write_lock(hass, "hidden", entry.entry_id):
        await _store(hass, entry.entry_id).async_save(data)
    if refresh:
        async_update_notification(hass, entry)


async def async_park(
    hass: HomeAssistant,
    entry: EnOceanEltakoConfigEntry,
    senders: set[int],
    kind: str | None,
) -> None:
    """File senders under `kind`; None takes them out again (they are listed as new when heard)."""
    current = parked_kinds(entry)
    if kind is None:
        await async_set_hidden(hass, entry, set(current) - senders)
    else:
        await async_set_hidden(
            hass, entry, set(current) | senders, kinds=dict.fromkeys(senders, kind)
        )


async def async_remove_hidden(hass: HomeAssistant, entry_id: str) -> None:
    await _store(hass, entry_id).async_remove()


CARD_DELAY = 5  # seconds: a burst of new senders makes one card, not one each

_TITLES = {
    "en": "{name}: {count} discovered devices",
    "de": "{name}: {count} entdeckte Geräte",
}


_KINDS = {
    "en": {0xF6: "rockers", 0xD5: "contacts", 0xA5: "sensors", 0xD2: "VLD devices"},
    "de": {0xF6: "Taster", 0xD5: "Kontakte", 0xA5: "Sensoren", 0xD2: "VLD-Geräte"},
}


def kind_name(hass: HomeAssistant, rorg: int) -> str:
    """The telegram type in words: "sensors", "Taster" (language of the instance)."""
    return _KINDS.get(hass.config.language, _KINDS["en"]).get(rorg, "RORG")


def sender_options(
    hass: HomeAssistant, entry: EnOceanEltakoConfigEntry
) -> tuple[dict[str, ReceivedTelegram], list[SelectOptionDict]]:
    """The pending senders, strongest signal first (devices close by are usually the user's)."""
    ordered = sorted(
        pending(entry),
        key=lambda t: t.telegram.dbm if t.telegram.dbm is not None else -999,
        reverse=True,
    )
    heard = {format_id(t.sender): t for t in ordered}
    options = []
    for sender_id, t in heard.items():
        data = t.telegram.data
        teach_in = decode_teach_in_4bs(data) if t.telegram.rorg == Rorg.BS4 else None
        dbm = f"{t.telegram.dbm} dBm" if t.telegram.dbm is not None else "- dBm"
        kind = f"{kind_name(hass, t.telegram.rorg)} ({t.telegram.rorg:02X})"
        label = f"{sender_id} · {teach_in.eep if teach_in else kind} · {dbm}"
        options.append(SelectOptionDict(value=sender_id, label=label))
    return heard, options


def card_unique_id(entry: EnOceanEltakoConfigEntry) -> str:
    return f"discovered_{entry.entry_id}"


def card_title(hass: HomeAssistant, entry: EnOceanEltakoConfigEntry, count: int) -> str:
    return _TITLES.get(hass.config.language, _TITLES["en"]).format(name=entry.title, count=count)


@callback
def async_update_notification(hass: HomeAssistant, entry: EnOceanEltakoConfigEntry) -> None:
    """Refresh the gateway's discovery card shortly (bursts of senders are taken together)."""
    hub = entry.runtime_data.hub
    if (cancel := hub.card_timer.pop(entry.entry_id, None)) is not None:
        cancel()

    @callback
    def refresh(_now: object) -> None:
        hub.card_timer.pop(entry.entry_id, None)
        async_refresh_card(hass, entry)

    hub.card_timer[entry.entry_id] = async_call_later(hass, CARD_DELAY, refresh)


@callback
def async_refresh_card(hass: HomeAssistant, entry: EnOceanEltakoConfigEntry) -> None:
    """One card in "Discovered" with the number of senders; none when there are none."""
    count = len(pending(entry))
    unique_id = card_unique_id(entry)
    flows = [
        flow
        for flow in hass.config_entries.flow.async_progress_by_handler(DOMAIN)
        if flow["context"].get("unique_id") == unique_id
    ]
    title = card_title(hass, entry, count)
    if count and any(
        f["context"].get("title_placeholders", {}).get("name") == title for f in flows
    ):
        return  # the card says the right number already
    for flow in flows:
        hass.config_entries.flow.async_abort(flow["flow_id"])
    if count:
        discovery_flow.async_create_flow(
            hass,
            DOMAIN,
            {"source": SOURCE_INTEGRATION_DISCOVERY},
            {"entry_id": entry.entry_id},
        )


@callback
def async_remove_card(hass: HomeAssistant, entry: EnOceanEltakoConfigEntry) -> None:
    """The gateway unloads: its card and a pending refresh go."""
    hub = entry.runtime_data.hub
    if (cancel := hub.card_timer.pop(entry.entry_id, None)) is not None:
        cancel()
    for flow in hass.config_entries.flow.async_progress_by_handler(DOMAIN):
        if flow["context"].get("unique_id") == card_unique_id(entry):
            hass.config_entries.flow.async_abort(flow["flow_id"])


@callback
def async_forget_unknown(
    hass: HomeAssistant, entry: EnOceanEltakoConfigEntry, days: float | None
) -> int:
    """Drop the unknown senders not heard for `days` (None: all of them); returns how many.

    They are kept across restarts (the notes store); this is the only thing that removes them,
    apart from the hub's cap. A sender that is heard again is simply listed again.
    """
    hub = entry.runtime_data.hub
    notes = hub.notes.get(entry.entry_id)
    cutoff = None if days is None else time.time() - days * 86400
    configured = entry.runtime_data.hub.configured()
    gone: set[str] = set()
    if notes is not None:
        gone = {
            sender
            for sender, values in notes.heard.items()
            if cutoff is None or values["last"] < cutoff
        }
        notes.forget_heard(gone, configured)
    for sender, t in list(hub.discovered.items()):
        if t.gateway == entry.entry_id and (cutoff is None or t.timestamp < cutoff):
            del hub.discovered[sender]
            gone.add(format_id(sender))
    if gone:
        async_update_notification(hass, entry)
    return len(gone)


def stored_unknown(entry: EnOceanEltakoConfigEntry) -> list[dict[str, Any]]:
    """The unknown senders heard (also before a restart), for the panel's device list."""
    hub = entry.runtime_data.hub
    notes = hub.notes.get(entry.entry_id)
    if notes is None:
        return []
    configured = entry.runtime_data.hub.configured()
    hidden = {format_id(s) for s in hub.hidden.get(entry.entry_id, ())}
    rows = []
    for sender, values in notes.heard.items():
        if sender in configured or hub.senders.status(parse_id(sender)) == "ours":
            continue
        last = notes.last.get(sender, {})
        rows.append(
            {
                "id": sender,
                "rorg": values["rorg"],
                "dbm": values["dbm"],
                "last": values["last"],
                "data": last.get("data", ""),
            }
        )
    # parked senders stay listed (the panel files them under their chip) even when they were
    # never heard since the notes were last pruned
    listed = {r["id"] for r in rows}
    for sender in sorted(hidden - listed - configured):
        rows.append({"id": sender, "rorg": "", "dbm": None, "last": 0, "data": ""})
    return sorted(rows, key=lambda r: r["last"], reverse=True)


def pending(entry: EnOceanEltakoConfigEntry) -> list[ReceivedTelegram]:
    """Unknown senders this gateway heard that are not set up as devices (newest first)."""
    hub = entry.runtime_data.hub
    configured = hub.configured()
    hidden = hub.hidden.get(entry.entry_id, set())
    heard = [
        t
        for t in hub.discovered.values()
        if t.gateway == entry.entry_id
        and t.sender not in hidden
        and format_id(t.sender) not in configured
    ]
    return sorted(heard, key=lambda t: t.timestamp, reverse=True)


@callback
def async_setup_discovery(
    hass: HomeAssistant, entry: EnOceanEltakoConfigEntry
) -> Callable[[], None]:
    """Remember each unknown sender this gateway hears; tell when a new one shows up."""
    hub = entry.runtime_data.hub

    @callback
    def heard(received: ReceivedTelegram) -> None:
        sender = received.sender
        if (
            received.gateway != entry.entry_id
            or not entry.options.get(CONF_DISCOVERY, True)
            or sender in hub.hidden.get(entry.entry_id, ())
            or hub.senders.status(sender) == "ours"
        ):
            return
        new = sender not in hub.discovered
        hub.discovered[sender] = received
        if (notes := hub.notes.get(entry.entry_id)) is not None:
            notes.remember_last(
                format_id(sender),
                received.gateway,
                received.telegram.rorg,
                received.telegram.data,
                received.telegram.status,
                received.telegram.dbm,
                received.timestamp,
            )
            notes.remember_heard(
                format_id(sender),
                f"{received.telegram.rorg:02X}",
                received.telegram.dbm,
                received.timestamp,
            )
        if len(hub.discovered) > MAX_DISCOVERED:  # the oldest one goes
            hub.discovered.pop(min(hub.discovered, key=lambda s: hub.discovered[s].timestamp))
        if new:
            async_update_notification(hass, entry)

    notes = hub.notes.get(entry.entry_id)
    if notes is not None and entry.options.get(CONF_DISCOVERY, True):
        configured = entry.runtime_data.hub.configured()
        hidden = hub.hidden.get(entry.entry_id, set())
        for sender_text, saved in notes.last.items():  # senders heard before the restart
            if sender_text not in notes.heard or sender_text in configured:
                continue
            sender = parse_id(sender_text)
            if sender in hub.discovered or sender in hidden or hub.senders.status(sender) == "ours":
                continue
            hub.discovered[sender] = ReceivedTelegram(
                RadioTelegram(
                    int(saved["rorg"], 16),
                    bytes.fromhex(saved["data"]),
                    sender,
                    saved["status"],
                    dbm=saved["dbm"],
                ),
                entry.entry_id,
                saved["time"],
                sender,
            )

    @callback
    def forget(_now: object = None) -> None:
        if days := entry.options.get(CONF_FORGET_DAYS, DEFAULT_FORGET_DAYS):
            async_forget_unknown(hass, entry, days)

    forget()
    async_update_notification(hass, entry)  # after a reload: the count is current again
    # a device added here is no longer unknown to the other gateways: their cards too
    for other in hass.config_entries.async_loaded_entries(DOMAIN):
        if other is not entry:
            async_update_notification(hass, other)
    remove = hub.dispatcher.add_unknown_listener(heard)
    remove_timer = async_track_time_interval(hass, forget, FORGET_CHECK)

    @callback
    def stop() -> None:
        remove()
        remove_timer()
        async_remove_card(hass, entry)

    return stop
