"""The installation store: the Eltako bus as the user documents it, one for all gateways.

A bus does not belong to one gateway (a FAM-USB reaches it by radio, an FGW14-USB sits on it), so
its buses, cabinets with their rows and modules with their channels live in a store of their own
(enocean_eltako.installation, version 2), not in the notes of a gateway. What the notes held for
the bus before (notes version 7: bus address, feedback ID and power of a device, power supplies
with address ranges, bus entries by hand) is taken over once per gateway; the notes keep those
fields as a copy that this store writes back, so the older views, the print and the CSV read
the same values, and an edit there is taken over here. Config entry and subentry data stay as
they are: this is documentation, not configuration.
"""

from __future__ import annotations

import asyncio
import copy
import logging
import time
from collections.abc import Mapping, Sequence
from dataclasses import asdict
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from .bus_devices import ADDRESSES, BUS_TYPES, bus_type, is_bus_model
from .bus_writes import BusWrites
from .catalog import CENTRAL, CONTROLLER, OPT_ROCKER_OFF, OPT_ROCKER_ON, ROCKER
from .const import (
    CONF_BASE_ID,
    CONF_BUS_GROUP,
    CONF_MODEL,
    CONF_SENDER_ID,
    CONF_SENDERS,
    DOMAIN,
)
from .hub import async_get_hub
from .installation_checks import cabinet_links, run_checks
from .installation_data import (
    BUS_FIELDS,
    MIRROR_FIELDS,
    absorb,
    address_count,
    apply_device,
    channel_values,
    check_bus,
    check_cabinet,
    check_module,
    couple,
    document_inventory,
    empty,
    ensure_master,
    forget_taught,
    is_coupler,
    manual_values,
    module_at,
    move_module,
    new_id,
    normalize,
    remove_module,
    restore_access,
    retire_access,
    rows_by_id,
    set_taught,
    supply_values,
    sync_manual,
    sync_supplies,
)
from .notes import FIELDS, SAVE_DELAY, Notes, device_key
from .protocol.bus.fam import FAM_ADDRESS, LAST_ADDRESS, Inventory
from .protocol.bus.observe import Heard, answers, base_candidates
from .protocol.bus.write import Job, JobResult, Layout, layout_for
from .protocol.ids import format_id, parse_id
from .protocol.models import MODELS

# 2: the FBA14 bus couplers name each other; 3: taught-in senders; 4: the bus access of removed
# gateways; 5: modules without a bridge to the next one; 6: an open start of the bus; 7: a bus
# cable names the row it leads to
STORAGE_VERSION = 7
STORAGE_KEY = f"{DOMAIN}.installation"
# the last reading through a FAM14 per bus: what was read, not what the user documents
FAM14_STORAGE_KEY = f"{DOMAIN}.fam14"
FEEDBACK_HEARD = 7 * 86400  # seconds: heard by radio within this, the confirmation arrives
_LOGGER = logging.getLogger(__name__)

DATA_INSTALLATION: HassKey[Installation] = HassKey(f"{DOMAIN}_installation")
_LOCK: HassKey[asyncio.Lock] = HassKey(f"{DOMAIN}_installation_lock")
# the catalog of the series 14 as the panel gets it
TYPES = {key: {**asdict(found), "assumed": list(found.assumed)} for key, found in BUS_TYPES.items()}


def gateway_of(entry: ConfigEntry) -> dict[str, Any]:
    """What the pure functions need to know of a gateway."""
    model = MODELS.get(entry.data.get(CONF_MODEL, ""))
    return {
        "entry_id": entry.entry_id,
        "title": entry.title,
        "wired": bool(model and model.bus),
        "bus_group": entry.data.get(CONF_BUS_GROUP),
    }


def device_of(device: Any, notes: Notes) -> dict[str, Any]:
    key = device_key(device.subentry)
    fields = notes.device(key)
    return {
        "key": key,
        "name": device.subentry.title,
        "model": device._model_label or "",
        "group": fields["group"],
        "location": fields["location"],
        **{f: fields[f] for f in BUS_FIELDS},
    }


def _taught(inventory: Inventory, address: int) -> dict[str, Any]:
    """What a reading keeps of a device's taught-in senders; nothing when they were not read."""
    if (senders := inventory.senders.get(address)) is None:
        return {}
    return {
        "senders": [
            {"id": format_id(s.id), "key": s.key, "function": s.function, "channels": s.channels}
            for s in senders
        ],
        "senders_complete": address not in inventory.incomplete,
    }


def _keep_senders(devices: list[dict[str, Any]], previous: dict[str, Any]) -> None:
    """A reading of the device list only, or one stopped before the senders, keeps those read
    before, with the time they were read."""
    before = {(d["address"], d["code"]): d for d in previous["devices"] if "senders" in d}
    for device in devices:
        old = before.get((device["address"], device["code"]))
        if "senders" in device or old is None:
            continue
        device["senders"] = old["senders"]
        device["senders_complete"] = old.get("senders_complete", False)
        device["senders_time"] = old.get("senders_time", previous["time"])


def _on_bus(entry: ConfigEntry) -> bool:
    model = MODELS.get(entry.data.get(CONF_MODEL, ""))
    return model is not None and model.bus


def couple_from_rows(data: dict[str, Any]) -> dict[str, Any]:
    """Version 1 said "continues with an FBA14" at a row. Where that clearly means two couplers,
    one in that row and one in the cabinet the bus reaches there, they are coupled and the row's
    note goes; anything less clear stays as it was written."""
    rows = rows_by_id(data)
    for bus in data["buses"]:
        modules = [m for m in data["modules"] if m["bus"] == bus["id"]]
        for link in cabinet_links(data, modules):
            if link["kind"] != "fba14" or "coupler" in link:
                continue
            free = [m for m in modules if is_coupler(m) and not m["peer"] and m["row"]]
            out = [m for m in free if m["row"] == link["from_row"]]
            into = [m for m in free if rows[m["row"]][0]["id"] == link["to_cabinet"]]
            if len(out) != 1 or len(into) != 1:
                continue
            out[0]["peer"], into[0]["peer"] = into[0]["id"], out[0]["id"]
            out[0]["peer_length_m"] = into[0]["peer_length_m"] = link["length_m"]
            rows[link["from_row"]][1]["next"] = {"kind": "", "length_m": None}
    return data


def _normal_id(text: str) -> str:
    """An ID as written down by hand in the usual form; "" when it is none."""
    try:
        return format_id(parse_id(text))
    except ValueError:
        return ""


def _same_id(text: str, sender_id: str) -> bool:
    return _normal_id(text) == sender_id


def ha_bus_entry(device: Any, profile_id: str, layout: Layout) -> tuple[str, int] | None:
    """(function ID, key) of the ID table row a sender profile of a Home Assistant device needs
    in an actuator of this layout; None when such a row cannot be written for it."""
    functions = {f.id for f in layout.functions}
    if profile_id == ROCKER.id and "rocker" in functions:
        on = device.options.get(OPT_ROCKER_ON, device.model.rocker_buttons[0])
        off = device.options.get(OPT_ROCKER_OFF, device.model.rocker_buttons[1])
        # only the plain rocker: on / up is x0 and off / down x1 of the same side
        if on[0] == off[0] and on[1] == "0" and off[1] == "1":
            return "rocker", 5 if on[0] == "a" else 6
    elif profile_id == CENTRAL.id and "dim" in functions:
        return "dim", 0
    elif profile_id == CONTROLLER.id and "controller" in functions:
        return "controller", 0
    return None


def reading_layout(device: Mapping[str, Any]) -> Layout | None:
    """The ID table layout of an actuator of a reading; None: nothing can be written into it."""
    model = bytes.fromhex(device.get("code", ""))
    return layout_for(model, device["channels"]) if len(model) == 4 else None


def _write_info(device: Mapping[str, Any]) -> dict[str, Any] | None:
    """What can be written into a read actuator; None: nothing."""
    if (layout := reading_layout(device)) is None:
        return None
    return {
        "channels": layout.channels,
        "functions": [
            {
                "id": f.id,
                "number": f.number,
                "keys": list(f.keys),
                "all_channels": f.all_channels,
            }
            for f in layout.functions
        ],
    }


class _InstallationStore(Store[dict[str, Any]]):
    async def _async_migrate_func(
        self, old_major_version: int, old_minor_version: int, old_data: dict[str, Any]
    ) -> dict[str, Any]:
        data = normalize(old_data)
        return couple_from_rows(data) if old_major_version < 2 else data


class Installation:
    """The store and every change of it; a change is written back to the notes' copy."""

    def __init__(self, hass: HomeAssistant) -> None:
        self._hass = hass
        self._store = _InstallationStore(hass, STORAGE_VERSION, STORAGE_KEY)
        self.data: dict[str, Any] = empty()
        # per bus what was heard on demand (not stored: it is read again when asked for)
        self.observed: dict[str, dict[str, Any]] = {}
        self._fam14_store: Store[dict[str, Any]] = Store(hass, 1, FAM14_STORAGE_KEY)
        self.fam14_read: dict[str, dict[str, Any]] = {}  # last reading per bus
        # bus ID -> address -> the memory rows of the last reading since the start
        self.fam14_memory: dict[str, dict[str, Any]] = {}
        self.bus_writes = BusWrites(hass)

    async def async_load(self) -> None:
        self.data = normalize(await self._store.async_load())
        self.fam14_read = await self._fam14_store.async_load() or {}
        await self.bus_writes.async_load()

    def _save(self) -> None:
        self._store.async_delay_save(lambda: self.data, SAVE_DELAY)

    async def async_flush(self) -> None:
        await self._store.async_save(self.data)

    # ---- the notes of the gateways ------------------------------------------------------------

    def _notes(self, entry_id: str) -> Notes | None:
        """The notes of a loaded gateway whose bus fields were taken over."""
        entry = self._hass.config_entries.async_get_entry(entry_id)
        runtime = getattr(entry, "runtime_data", None) if entry else None
        notes = runtime.hub.notes.get(entry_id) if runtime is not None else None
        return notes if notes is not None and notes.migrated else None

    def _legacy(self, entry: ConfigEntry, notes: Notes) -> dict[str, Any]:
        devices = [
            device_of(d, notes) for d in entry.runtime_data.devices.values() if d.virtual is None
        ]
        return {
            **gateway_of(entry),
            "devices": devices,
            "supplies": notes.supplies,
            "manual": notes.manual,
        }

    def absorb_entry(self, entry: ConfigEntry, notes: Notes) -> int:
        """Take over what a gateway's notes hold for the bus, once (notes version 7 to 8)."""
        if notes.migrated:
            return 0
        added = absorb(self.data, self._legacy(entry, notes))
        notes.set_migrated()
        if added:
            self._save()
        return added

    def sync_places(self, entry: ConfigEntry, notes: Notes) -> int:
        """Once (notes version 9): the place of a channel's device in the notes becomes that of
        its module where the module has one, so the devices tab and the bus tab agree. Free
        text of a module without a place stays as it is. How many devices changed."""
        if notes.places_synced or not notes.migrated:
            return 0
        changed = 0
        for (entry_id, key), want in channel_values(self.data).items():
            if entry_id != entry.entry_id or not want["location"]:
                continue
            module = next(
                m
                for m in self.data["modules"]
                for c in m["channels"]
                if c["entry_id"] == entry_id and c["device_key"] == key
            )
            if module.get("row") and notes.device(key)["location"] != want["location"]:
                notes.set_fields(key, {"location": want["location"]})
                changed += 1
        notes.set_places_synced()
        return changed

    def reconcile_entry(self, entry: ConfigEntry, notes: Notes) -> int:
        """After an import into the notes: what they hold now is taken over (the same way as
        the first time); how many modules were added."""
        before = copy.deepcopy(self.data)
        count = len(self.data["modules"])
        gateway = self._legacy(entry, notes)
        for device in gateway["devices"]:
            values = {f: device[f] for f in BUS_FIELDS}
            apply_device(self.data, gateway, device, values, create=False)
        sync_supplies(self.data, gateway, notes.supplies)
        sync_manual(self.data, gateway, notes.manual)
        absorb(self.data, gateway, models=False)
        notes.set_migrated()
        self._commit(before, delete_manual=False)
        return max(0, len(self.data["modules"]) - count)

    def legacy_device(self, entry: ConfigEntry, device: Any, values: dict[str, str]) -> None:
        """Bus fields of a device written in an older view: its channel follows."""
        notes = self._notes(entry.entry_id)
        values = {f: v for f, v in values.items() if f in MIRROR_FIELDS}
        if notes is None or not values:
            return
        before = copy.deepcopy(self.data)
        if apply_device(self.data, gateway_of(entry), device_of(device, notes), values):
            self._commit(before, delete_manual=False)

    def legacy_supplies(self, entry: ConfigEntry) -> None:
        """The power supplies as the older bus view writes them: their modules follow."""
        if (notes := self._notes(entry.entry_id)) is None:
            return
        if sync_supplies(self.data, gateway_of(entry), notes.supplies):
            self._save()

    def legacy_manual(self, entry: ConfigEntry) -> None:
        """Entries by hand as the older views write them: one with a bus address is a channel."""
        if (notes := self._notes(entry.entry_id)) is None:
            return
        if sync_manual(self.data, gateway_of(entry), notes.manual):
            self._save()

    def _commit(self, before: dict[str, Any], *, delete_manual: bool = True) -> None:
        """Save, and write what changed back to the notes' copy (only real changes)."""
        self._mirror(before, delete_manual=delete_manual)
        self._save()

    def _mirror(self, before: dict[str, Any], *, delete_manual: bool) -> None:
        # a device that is no channel any more loses its bus fields, but keeps its place
        blank = dict.fromkeys(BUS_FIELDS, "")
        old, new = channel_values(before), channel_values(self.data)
        for entry_id, key in old.keys() | new.keys():
            want = new.get((entry_id, key), blank)
            if old.get((entry_id, key)) == want or (notes := self._notes(entry_id)) is None:
                continue
            have = notes.device(key)
            # the notes' fields are shorter than the place text (cabinet + row + slot): cut, as
            # set_fields would refuse the whole change otherwise and the copy would go stale
            was = old.get((entry_id, key), {})
            wanted = {
                f: want[f][: FIELDS[f]]
                for f in MIRROR_FIELDS
                if f in want and f in FIELDS and (want[f] or was.get(f))
            }
            if changed := {f: v for f, v in wanted.items() if have[f] != v}:
                notes.set_fields(key, changed)
        old_manual, new_manual = manual_values(before), manual_values(self.data)
        for entry_id in {e for e, _ in old_manual.keys() | new_manual.keys()}:
            if (notes := self._notes(entry_id)) is None:
                continue
            entries, dirty = [], False
            for item in notes.manual:
                ref = (entry_id, item["id"])
                if ref in new_manual:
                    merged = {**item, **new_manual[ref]}
                    dirty |= merged != item
                    entries.append(merged)
                elif ref in old_manual and delete_manual:
                    dirty = True  # its module was removed: the entry goes with it
                else:
                    entries.append(item)
            if dirty:
                notes.set_manual(entries)
        old_supply, new_supply = supply_values(before), supply_values(self.data)
        for entry_id in {e for e, _ in old_supply.keys() | new_supply.keys()}:
            if (notes := self._notes(entry_id)) is None:
                continue
            supplies, dirty = [], False
            for item in notes.supplies:
                ref = (entry_id, item["id"])
                if ref in new_supply:
                    merged = {**item, **new_supply[ref]}
                    dirty |= merged != item
                    supplies.append(merged)
                elif ref in old_supply:
                    dirty = True
                else:
                    supplies.append(item)
            if dirty:
                notes.set_supplies(supplies)

    # ---- edits from the panel -----------------------------------------------------------------

    def set_module(self, raw: dict[str, Any]) -> tuple[dict[str, Any] | None, str]:
        stored = next((m for m in self.data["modules"] if m["id"] == raw.get("id")), None)
        if stored is not None and "peer" not in raw:
            raw = {**raw, "peer": stored["peer"], "peer_length_m": stored["peer_length_m"]}
        module, reason = check_module(self.data, raw)
        if module is None:
            return None, reason
        before = copy.deepcopy(self.data)
        old = next((m for m in self.data["modules"] if m["id"] == module["id"]), None)
        if old is not None:
            # what the panel does not edit stays: where it came from in the notes
            module |= {k: old[k] for k in ("origin", "supply_id", "placeholder")}
            # what was read from the actuator goes with its address
            if (
                module["first_address"] == old["first_address"]
                and module["bus"] == old["bus"]
                and old["type"] in ("", module["type"])
            ):
                module |= {k: old[k] for k in ("taught", "taught_complete", "taught_date")}
            else:
                forget_taught(module)
            if module["type"] != old["type"] or module["row"]:
                module["placeholder"] = False
            self.data["modules"][self.data["modules"].index(old)] = module
        else:
            self.data["modules"].append(module)
        couple(self.data, module)
        self._commit(before)
        return module, ""

    def move_module(self, module_id: str, direction: int) -> str:
        """Arrange on the rail (swap with the neighbour, or half a TE at the end of the row)."""
        before = copy.deepcopy(self.data)
        if reason := move_module(self.data, module_id, direction):
            return reason
        self._commit(before)
        return ""

    def remove_module(self, module_id: str) -> bool:
        before = copy.deepcopy(self.data)
        if remove_module(self.data, module_id) is None:
            return False
        self._commit(before)
        return True

    def set_cabinet(self, raw: dict[str, Any]) -> tuple[dict[str, Any] | None, str]:
        cabinet, reason = check_cabinet(self.data, raw)
        if cabinet is None:
            return None, reason
        before = copy.deepcopy(self.data)
        old = next((c for c in self.data["cabinets"] if c["id"] == cabinet["id"]), None)
        if old is not None:
            kept = {r["id"] for r in cabinet["rows"]}
            for module in self.data["modules"]:
                if module["row"] in {r["id"] for r in old["rows"]} - kept:
                    module["row"], module["slot"] = None, None
            self.data["cabinets"][self.data["cabinets"].index(old)] = cabinet
        else:
            self.data["cabinets"].append(cabinet)
        self._commit(before)
        return cabinet, ""

    def move_cabinet(self, cabinet_id: str, direction: int) -> str:
        """Swap a cabinet with the one before or after it: the bus runs through them in order."""
        cabinets = self.data["cabinets"]
        at = next((i for i, c in enumerate(cabinets) if c["id"] == cabinet_id), None)
        if at is None:
            return "not_found"
        other = at + direction
        if not 0 <= other < len(cabinets):
            return "at_end"
        cabinets[at], cabinets[other] = cabinets[other], cabinets[at]
        self._save()
        return ""

    def remove_cabinet(self, cabinet_id: str) -> bool:
        old = next((c for c in self.data["cabinets"] if c["id"] == cabinet_id), None)
        if old is None:
            return False
        before = copy.deepcopy(self.data)
        rows = {r["id"] for r in old["rows"]}
        for module in self.data["modules"]:
            if module["row"] in rows:
                module["row"], module["slot"] = None, None
        self.data["cabinets"].remove(old)
        self._commit(before)
        return True

    def set_bus(self, raw: dict[str, Any]) -> tuple[dict[str, Any] | None, str]:
        bus, reason = check_bus(self.data, raw)
        if bus is None:
            return None, reason
        old = next((b for b in self.data["buses"] if b["id"] == bus["id"]), None)
        if old is not None:
            self.data["buses"][self.data["buses"].index(old)] = bus
        else:
            self.data["buses"].append(bus)
            ensure_master(self.data, bus)
        self._save()
        return bus, ""

    def remove_bus(self, bus_id: str) -> str:
        """Remove an empty bus (its placeholder master goes with it); "" or the reason not."""
        bus = next((b for b in self.data["buses"] if b["id"] == bus_id), None)
        if bus is None:
            return "not_found"
        mine = [m for m in self.data["modules"] if m["bus"] == bus_id]
        if any(not m["placeholder"] for m in mine):
            return "not_empty"
        self.data["modules"] = [m for m in self.data["modules"] if m["bus"] != bus_id]
        self.data["buses"].remove(bus)
        self._save()
        if self.fam14_read.pop(bus_id, None) is not None:
            self._save_fam14()
        return ""

    def remove_entry(self, entry: ConfigEntry) -> None:
        """A gateway was deleted: it no longer reaches a bus (its channels stay documented)."""
        base_id = format_id(parse_id(entry.data[CONF_BASE_ID]))
        if retire_access(self.data, entry.entry_id, base_id, entry.data[CONF_MODEL]):
            self._save()

    def adopt_entry(self, entry: ConfigEntry) -> None:
        """The same gateway added again (same base ID and type) gets its bus access back. Only
        when that is certain: with more than one removed gateway that fits, or a FAM14 whose
        entered base ID is not the one of the bus, the user assigns it in the panel."""
        if any(a["entry_id"] == entry.entry_id for b in self.data["buses"] for a in b["access"]):
            return
        base_id = format_id(parse_id(entry.data[CONF_BASE_ID]))
        model = entry.data[CONF_MODEL]
        found = [
            r
            for r in self.data["retired"]
            if (r["base_id"], r["model"]) == (base_id, model)
            and self._hass.config_entries.async_get_entry(r["entry_id"]) is None
        ]
        if model == "fam14":  # its base ID is typed by hand: compare with the bus
            buses = {b["id"]: b for b in self.data["buses"]}
            for item in found:
                known = self.fam14_read.get(item["bus_id"], {}).get("base_id") or buses.get(
                    item["bus_id"], {}
                ).get("base_id")
                if known and parse_id(known) != parse_id(base_id):
                    return
        if len(old := {r["entry_id"] for r in found}) != 1:
            return
        before = copy.deepcopy(self.data)
        restore_access(self.data, old.pop(), entry.entry_id, entry.data.get(CONF_BUS_GROUP))
        self._commit(before, delete_manual=False)

    def import_block(self, block: Any, entry_map: dict[str, str], *, overwrite: bool) -> int:
        """The installation of an export (version 3): taken when overwriting or when nothing is
        documented here yet; gateways of the file are mapped to the ones set up here. How many
        modules were taken."""
        mapped = couple_from_rows(normalize(block))  # a file from before the coupling
        real = [m for m in self.data["modules"] if not m["placeholder"]]
        if not mapped["modules"] or (real and not overwrite):
            return 0

        def map_id(entry_id: str | None) -> str | None:
            return entry_map.get(entry_id or "", entry_id)

        for bus in mapped["buses"]:
            for item in bus["access"]:
                item["entry_id"] = map_id(item["entry_id"])
        for module in mapped["modules"]:
            module["origin"] = map_id(module["origin"])
            for channel in module["channels"]:
                channel["entry_id"] = map_id(channel["entry_id"])
        before = copy.deepcopy(self.data)
        mapped["retired"] = self.data["retired"]  # of this installation, not of the file
        self.data = mapped
        self._commit(before, delete_manual=False)
        buses = {bus["id"] for bus in mapped["buses"]}
        if gone := [bus_id for bus_id in self.fam14_read if bus_id not in buses]:
            for bus_id in gone:
                del self.fam14_read[bus_id]
                self.fam14_memory.pop(bus_id, None)
            self._save_fam14()
        return len(mapped["modules"])

    # ---- what the panel shows -----------------------------------------------------------------

    def ha_devices(self) -> tuple[dict[tuple[str, str], dict[str, Any]], set[str]]:
        """The devices of the loaded gateways for the checks, and those gateways."""
        devices: dict[tuple[str, str], dict[str, Any]] = {}
        loaded = set()
        for entry in self._hass.config_entries.async_loaded_entries(DOMAIN):
            loaded.add(entry.entry_id)
            for device in entry.runtime_data.devices.values():
                if device.virtual is not None:
                    continue
                model = device._model_label or ""
                devices[(entry.entry_id, device_key(device.subentry))] = {
                    "name": device.subentry.title,
                    "model": model,
                    "bus": is_bus_model(model),
                }
        return devices, loaded

    def checks(self) -> dict[str, Any]:
        devices, loaded = self.ha_devices()
        return run_checks(self.data, devices, loaded, self.observed)

    def payload(self) -> dict[str, Any]:
        """The store, its checks and the catalog: what the panel's bus view is drawn from."""
        return {
            "installation": self.data,
            "checks": self.checks(),
            "types": TYPES,
            "observed": self.observed,
            "fam14": self.fam14(),
            "fam14_gateways": self.fam14_gateways(),
            "sender_names": self.sender_names(),
        }

    # ---- reading the bus through the FAM14 ------------------------------------------------------

    def fam14_gateways(self) -> dict[str, str]:
        """Bus ID -> entry ID of the loaded FAM14 gateway that reaches it."""
        loaded = {
            e.entry_id
            for e in self._hass.config_entries.async_loaded_entries(DOMAIN)
            if e.data.get(CONF_MODEL) == "fam14"
        }
        return {
            bus["id"]: access["entry_id"]
            for bus in self.data["buses"]
            for access in bus["access"]
            if access["entry_id"] in loaded
        }

    def _devices_by_id(self) -> dict[int, tuple[str, Any, str]]:
        """Radio ID -> (entry ID, device, note key) of the loaded gateways' devices."""
        found: dict[int, tuple[str, Any, str]] = {}
        for entry in self._hass.config_entries.async_loaded_entries(DOMAIN):
            for device in entry.runtime_data.devices.values():
                if device.virtual is None:
                    key = device_key(device.subentry)
                    found.setdefault(device.device_id, (entry.entry_id, device, key))
        return found

    def commands_bus(self, entry: ConfigEntry, bus_id: str, fam_base_id: str) -> bool:
        """Whether a gateway has a device that answers with an ID of this bus (base ID of its
        FAM14 + address): it commands an actuator there, documented or not."""
        written = next((b["base_id"] for b in self.data["buses"] if b["id"] == bus_id), "")
        read = self.fam14_read.get(bus_id, {}).get("base_id", "")
        bases = [parse_id(b) for b in (fam_base_id, written, read) if b]
        return any(
            0 < device.device_id - base <= LAST_ADDRESS
            for device in entry.runtime_data.devices.values()
            if device.virtual is None
            for base in bases
        )

    def sender_names(self) -> dict[str, dict[str, Any]]:
        """Who the written down and the read senders are."""
        ids = {s["id"] for m in self.data["modules"] for s in m["taught"]}
        ids |= {
            s["id"]
            for reading in self.fam14_read.values()
            for d in reading["devices"]
            for s in d.get("senders", ())
        }
        names = self._sender_names(self._devices_by_id())
        return {i: names[i] for i in sorted(ids & names.keys())}

    def _manual_entries(self) -> list[tuple[ConfigEntry, Notes, list[dict[str, str]]]]:
        """The entries made by hand of each loaded gateway."""
        result = []
        for entry in self._hass.config_entries.async_loaded_entries(DOMAIN):
            if (notes := entry.runtime_data.hub.notes.get(entry.entry_id)) is not None:
                result.append((entry, notes, [dict(e) for e in notes.manual]))
        return result

    def name_sender(self, bus_id: str, sender_id: str, name: str) -> bool:
        """A name for a sender Home Assistant does not know. It is the entry by hand of that ID,
        the one the radio view of the documentation shows: renamed where there is one, else added
        to the FAM14 gateway of the bus. An empty name takes it away, and with it an entry that
        says nothing else. False without a gateway to write it down in."""
        gateways = self._manual_entries()
        found = False
        for entry, notes, entries in gateways:
            mine = [e for e in entries if _same_id(e["address"], sender_id)]
            if not mine:
                continue
            found = True
            for item in mine:
                item["name"] = name
            said = [k for e in mine for k, v in e.items() if v and k not in ("id", "address")]
            if not name and not said:
                entries = [e for e in entries if e not in mine]
            notes.set_manual(entries)
            self.legacy_manual(entry)
        if found or not name:
            return True
        if not gateways:
            return False
        wanted = self.fam14_gateways().get(bus_id)
        entry, notes, entries = next((g for g in gateways if g[0].entry_id == wanted), gateways[0])
        notes.set_manual([*entries, {"id": new_id(), "name": name, "address": sender_id}])
        return True

    def _sender_names(self, by_id: dict[int, tuple[str, Any, str]]) -> dict[str, dict[str, Any]]:
        """Sender ID -> who it is: a sender ID Home Assistant sends from (name of the device and
        its profile), else a device of this ID, else the entry made by hand for it."""
        names: dict[str, dict[str, Any]] = {
            sender_id: {"name": e["name"], "own": True}
            for _, _, entries in self._manual_entries()
            for e in entries
            if e["name"] and (sender_id := _normal_id(e["address"]))
        }
        names |= {
            format_id(radio_id): {"name": device.subentry.title}
            for radio_id, (_, device, _) in by_id.items()
        }
        for entry in self._hass.config_entries.async_loaded_entries(DOMAIN):
            for device in entry.runtime_data.devices.values():
                for profile, sender_id in device.senders.items():
                    names[format_id(sender_id)] = {
                        "name": device.subentry.title,
                        "profile": profile,
                    }
        return names

    def taught_devices(self, entry_id: str) -> dict[str, dict[str, Any]]:
        """Note key of a gateway's device -> the senders its actuator knows, as read through the
        FAM14: from the last reading that has them, else from the documentation."""
        result: dict[str, dict[str, Any]] = {}

        def add(key: str, n: int, count: int, rows: list[dict[str, Any]], complete: bool) -> None:
            # one channel needs no mask, and a row without a mask does not say
            mine = [
                r for r in rows if count <= 1 or not r["channels"] or r["channels"] & (1 << (n - 1))
            ]
            result[key] = {"senders": mine, "complete": complete}

        for module in self.data["modules"]:
            if not module["taught_date"]:
                continue
            for channel in module["channels"]:
                if channel["entry_id"] == entry_id and channel["device_key"]:
                    add(
                        channel["device_key"],
                        channel["n"],
                        address_count(module),
                        module["taught"],
                        module["taught_complete"],
                    )
        for reading in self.fam14().values():
            for device in reading["devices"]:
                if "senders" not in device:
                    continue
                for match in device["matches"]:
                    if match["entry_id"] == entry_id:
                        add(
                            match["device_key"],
                            match["n"],
                            device["channels"],
                            device["senders"],
                            device["senders_complete"],
                        )
        return result

    def unlinked_senders(self) -> list[dict[str, Any]]:
        """The read senders of channels without a Home Assistant device: they have no place
        among the links of a gateway, so the links view lists them on their own."""
        names = self.sender_names()
        readings = self.fam14()
        rows: dict[tuple[str, int], dict[str, Any]] = {}

        def add(
            bus_id: str,
            address: int,
            n: int,
            count: int,
            model: str,
            name: str,
            senders: list[dict[str, Any]],
        ) -> None:
            mine = [
                {
                    "id": s["id"],
                    "function": s["function"],
                    "name": names.get(s["id"], {}).get("name", ""),
                }
                for s in senders
                if count <= 1 or not s["channels"] or s["channels"] & (1 << (n - 1))
            ]
            if mine:
                rows[(bus_id, address + n - 1)] = {
                    "bus_id": bus_id,
                    "address": address + n - 1,
                    "model": model,
                    "name": name,
                    "senders": mine,
                }

        # a reading that has the senders of a device replaces what is documented there
        read = {
            (bus_id, device["address"] + n)
            for bus_id, reading in readings.items()
            for device in reading["devices"]
            if "senders" in device
            for n in range(max(device["channels"], 1))
        }
        channels: dict[tuple[str, int], dict[str, Any]] = {}
        for module in self.data["modules"]:
            if not module["first_address"]:
                continue
            count = address_count(module)
            for n in range(1, count + 1):
                channel = next((c for c in module["channels"] if c["n"] == n), None)
                at = (module["bus"], module["first_address"] + n - 1)
                if channel:
                    channels[at] = channel
                if at in read or not module["taught_date"]:
                    continue
                if channel and (channel["device_key"] or channel["unused"]):
                    continue
                add(
                    module["bus"],
                    module["first_address"],
                    n,
                    count,
                    module["type"],
                    channel["name"] if channel else "",
                    module["taught"],
                )
        for bus_id, reading in readings.items():
            for device in reading["devices"]:
                if "senders" not in device:
                    continue
                matched = {m["n"] for m in device["matches"]}
                for n in range(1, max(device["channels"], 1) + 1):
                    channel = channels.get((bus_id, device["address"] + n - 1))
                    if n in matched or (channel and (channel["device_key"] or channel["unused"])):
                        continue
                    add(
                        bus_id,
                        device["address"],
                        n,
                        device["channels"],
                        device["model"],
                        channel["name"] if channel else "",
                        device["senders"],
                    )
        return [rows[at] for at in sorted(rows)]

    def fam14(self) -> dict[str, dict[str, Any]]:
        """The readings with the Home Assistant devices at each address: the FAM14 sends the
        confirmations of address n as its base ID + n. Taught-in senders are named where Home
        Assistant knows them, and a matched device is marked when none of the IDs it sends from
        is taught into its channel."""
        by_id = self._devices_by_id()
        names = self._sender_names(by_id)
        now = time.time()
        readings = {}
        for bus_id, reading in self.fam14_read.items():
            base = parse_id(reading["base_id"])
            devices = []
            for device in reading["devices"]:
                matches = []
                for n in range(1, max(device["channels"], 1) + 1):
                    if (hit := by_id.get(base + device["address"] + n - 1)) is not None:
                        entry_id, found, key = hit
                        match = {"n": n, "entry_id": entry_id, "device_key": key}
                        sends = {format_id(s) for s in found.senders.values()}
                        matches.append(
                            {**match, "name": found.subentry.title, "sends": sorted(sends)}
                        )
                        # only a complete list can say that something is missing
                        if sends and device.get("senders_complete"):
                            # one channel needs no mask (a dimmer keeps its ramp speed
                            # there), and a row without a mask does not say
                            one = device["channels"] <= 1
                            matches[-1]["taught"] = any(
                                s["id"] in sends
                                and (one or not s["channels"] or s["channels"] & (1 << (n - 1)))
                                for s in device["senders"]
                            )
                count = device["channels"]
                if listed := reading.get("feedback_list"):
                    for match in matches:
                        address = device["address"] + match["n"] - 1
                        if state := self._feedback(base + address, address in listed, device, now):
                            match["feedback"] = state
                at = module_at(self.data, bus_id, device["address"], count)
                extra: dict[str, Any] = {"matches": matches, "module": at["id"] if at else None}
                extra["write"] = _write_info(device)
                if "senders" in device:
                    extra["senders"] = [{**s, **names.get(s["id"], {})} for s in device["senders"]]
                    # what documenting would change of a module that is there already
                    extra["senders_open"] = bool(
                        at
                        and at["first_address"] == device["address"]
                        and set_taught(copy.copy(at), device, "0000-00-00")
                    )
                devices.append({**device, **extra})
            readings[bus_id] = {**reading, "devices": devices}
        return readings

    def _feedback(
        self, device_id: int, listed: bool, on_bus: dict[str, Any], now: float
    ) -> str | None:
        """How the confirmation of a Home Assistant device gets to it, by the FAM14's feedback
        list: "listed", "wired" (a bus gateway has the device, the list does not matter),
        "heard" (not listed, yet it arrived by radio lately) or "missing"; None for a module
        that has nothing to confirm."""
        if listed:
            return "listed"
        heard = 0.0
        for entry in self._hass.config_entries.async_loaded_entries(DOMAIN):
            for device in entry.runtime_data.devices.values():
                if device.virtual is not None or device.device_id != device_id:
                    continue
                if _on_bus(entry):
                    return "wired"
                seen = [(g, h.last) for g, h in device.stats.heard.items()]
                seen.append((device.stats.gateway, device.stats.last_seen or 0.0))
                for gateway_id, last in seen:
                    gateway = self._hass.config_entries.async_get_entry(gateway_id or "")
                    if gateway is not None and not _on_bus(gateway):
                        heard = max(heard, last)
        kind = bus_type(on_bus["model"])
        if kind is None or kind.role not in ("actuator", "meter"):
            return None
        return "heard" if now - heard < FEEDBACK_HEARD else "missing"

    # ---- writing senders into the actuators ----------------------------------------------------

    def bus_target(self, device: Any, profile_id: str) -> dict[str, Any] | None:
        """Where the sender of a device's profile goes over a read bus: the actuator and channel
        the device stands for (its ID is the bus's base ID + address); None when it cannot be
        written."""
        for bus_id, reading in self.fam14_read.items():
            address = device.device_id - parse_id(reading["base_id"])
            for found in reading["devices"]:
                n = address - found["address"]
                if not 0 <= n < found["channels"]:
                    continue
                layout = reading_layout(found)
                if layout is None or (entry := ha_bus_entry(device, profile_id, layout)) is None:
                    return None
                return {
                    "bus_id": bus_id,
                    "address": found["address"],
                    "channels": 1 << n,
                    "function": entry[0],
                    "key": entry[1],
                }
        return None

    def sender_refusal(
        self, sender: int, base_id: int, targets: Sequence[tuple[Job, Layout]]
    ) -> str | None:
        """Why this sender must not go to these actuators, None when it may. A sender of Home
        Assistant only goes to the actuator and channel of its device, with the function that
        fits what the device sends; a sender of anyone else goes anywhere."""
        entries = self._hass.config_entries
        own = [
            (profile, device)
            for entry in entries.async_loaded_entries(DOMAIN)
            for device in entry.runtime_data.devices.values()
            for profile, sends in device.senders.items()
            if sends == sender
        ]
        if not own:
            configured = any(
                parse_id(s[CONF_SENDER_ID]) == sender  # of a gateway that is not loaded
                for entry in entries.async_entries(DOMAIN)
                for subentry in entry.subentries.values()
                for s in subentry.data.get(CONF_SENDERS, ())
            )
            # an ID of our pools that no device has: blocked, or free for the next device
            status = async_get_hub(self._hass).senders.status(sender)
            return "ha_sender_foreign" if configured or status in ("ours", "foreign") else None
        for job, layout in targets:
            here = [
                (profile, device)
                for profile, device in own
                if device.virtual is None
                and 0 <= (n := device.device_id - base_id - job.address) < layout.channels
                and job.channels == 1 << n
            ]
            if not here:
                return "ha_sender_foreign"
            if (job.function, job.key) not in [ha_bus_entry(d, p, layout) for p, d in here]:
                return "invalid_target"
        return None

    def document_fam14(self, bus_id: str) -> dict[str, Any] | None:
        """Document everything read on a bus that is not documented yet; None without a
        reading."""
        reading = self.fam14().get(bus_id)
        if reading is None or all(b["id"] != bus_id for b in self.data["buses"]):
            return None
        # what the notes of the devices hold is kept by the module
        for device in reading["devices"]:
            for match in device["matches"]:
                if (notes := self._notes(match["entry_id"])) is not None:
                    have = notes.device(match["device_key"])
                    match["feedback_id"] = have["feedback_id"]
                    match["location"] = have["location"]
                    match["power"] = have["bus_power"]
        before = copy.deepcopy(self.data)
        result = document_inventory(self.data, bus_id, reading["devices"])
        result["senders"] = 0
        if "other_bus" not in result:
            date = dt_util.now().date().isoformat()
            for device in reading["devices"]:
                module = module_at(self.data, bus_id, device["address"], device["channels"])
                if module is not None and module["first_address"] == device["address"]:
                    read = device.get("senders_time")  # senders kept from an earlier reading
                    result["senders"] += set_taught(
                        module,
                        device,
                        dt_util.as_local(dt_util.utc_from_timestamp(read)).date().isoformat()
                        if read
                        else date,
                    )
        if result["added"] or result["completed"] or result["senders"]:
            self._commit(before, delete_manual=False)
        return result

    def _save_fam14(self) -> None:
        self._fam14_store.async_delay_save(lambda: self.fam14_read, SAVE_DELAY)

    def record_fam14(self, bus_id: str, inventory: Inventory) -> None:
        self.fam14_memory.pop(bus_id, None)  # never older than the reading shown
        # the raw rows are for diagnostics only and not stored
        rows_of = [
            (d.address, d, inventory.memory[d.address], d.address not in inventory.incomplete)
            for d in inventory.devices
            if d.address in inventory.memory
        ]
        if inventory.fam is not None and inventory.fam_memory:
            fam = inventory.fam
            rows_of.append((FAM_ADDRESS, fam, inventory.fam_memory, inventory.fam_complete))
        if rows_of:
            self.fam14_memory[bus_id] = {
                str(address): {
                    "model": d.model_name,
                    "code": d.model_code,
                    "memory_rows": d.memory_rows,
                    "complete": complete,
                    "rows": {str(row): value.hex().upper() for row, value in rows.items()},
                }
                for address, d, rows, complete in rows_of
            }
        previous = self.fam14_read.get(bus_id)
        now = time.time()
        self.fam14_read[bus_id] = {
            "time": now,
            "base_id": format_id(inventory.base_id),
            "version": inventory.fam.version if inventory.fam else "",
            "silent": inventory.silent,
            # None: could not be told; a reading without the key is from before it was read
            "feedback_list": None
            if inventory.feedback_list is None
            else list(inventory.feedback_list),
            "devices": [
                {
                    "address": d.address,
                    "channels": d.addresses,
                    "model": d.model_name,
                    "code": d.model_code,
                    "version": d.version,
                    # False: a type whose senders are not read (layout not known)
                    "senders_readable": d.reads_senders,
                    **_taught(inventory, d.address),
                }
                for d in inventory.devices
            ],
        }
        if previous is not None and previous["base_id"] == self.fam14_read[bus_id]["base_id"]:
            _keep_senders(self.fam14_read[bus_id]["devices"], previous)
        self._save_fam14()

    def record_bus_write(self, bus_id: str, sender: int, results: Sequence[JobResult]) -> None:
        """Log the result of a write, and bring the stored reading of the actuators up to date
        where the write read their whole ID table. Does not raise."""
        self.bus_writes.record(bus_id, sender, results)
        try:
            changed = False
            for result in results:
                if result.rows is not None:
                    changed |= self._update_reading(bus_id, result.address, result.rows)
            if changed:
                self._save_fam14()
        except Exception:  # noqa: BLE001  # the result of the write must still reach the user
            _LOGGER.warning("The bus reading could not be updated", exc_info=True)

    def _update_reading(self, bus_id: str, address: int, rows: Mapping[int, bytes]) -> bool:
        """`rows`: every row of the actuator's ID table that is not empty."""
        devices = self.fam14_read.get(bus_id, {}).get("devices", [])
        device = next((d for d in devices if d["address"] == address), None)
        if device is None:
            return False
        device["senders"] = [
            {
                "id": format_id(int.from_bytes(value[:4], "big")),
                "key": value[4],
                "function": value[5],
                "channels": value[6],
            }
            for _, value in sorted(rows.items())
            if any(value[:4])
        ]
        device["senders_complete"] = True
        device.pop("senders_time", None)  # read just now
        memory = self.fam14_memory.get(bus_id, {}).get(str(address))
        layout = layout_for(bytes.fromhex(device["code"]), device["channels"])
        if memory is not None and layout is not None:
            # the rows before the ID table were not read again
            kept = {r: v for r, v in memory["rows"].items() if int(r) < layout.scan_from}
            kept.update((str(row), value.hex().upper()) for row, value in sorted(rows.items()))
            memory["rows"], memory["complete"] = kept, True
        return True

    # ---- reading the bus: only listening, never sending ---------------------------------------

    def access(self, bus_id: str) -> dict[str, bool] | None:
        """The gateways that reach a bus: entry ID -> on the bus (wired)."""
        bus = next((b for b in self.data["buses"] if b["id"] == bus_id), None)
        return None if bus is None else {a["entry_id"]: a["via"] == "wired" for a in bus["access"]}

    def heard_before(self, bus_id: str) -> list[Heard]:
        """What the gateways of a bus heard already: the last telegram of each sender (kept
        across restarts) and the telegram monitor's buffer."""
        access = self.access(bus_id) or {}
        heard: list[Heard] = []
        for entry_id, wired in access.items():
            entry = self._hass.config_entries.async_get_entry(entry_id)
            runtime = getattr(entry, "runtime_data", None) if entry else None
            if runtime is None:
                continue
            notes = runtime.hub.notes.get(entry_id)
            for sender, last in (notes.last if notes else {}).items():
                try:
                    heard.append(
                        Heard(
                            parse_id(sender),
                            entry_id,
                            wired,
                            int(last["rorg"], 16),
                            bytes.fromhex(last["data"]),
                            float(last["time"]),
                        )
                    )
                except (KeyError, TypeError, ValueError):
                    continue
            for item in runtime.hub.monitor.history(entry_id):
                if item.direction == "rx":
                    t = item.telegram
                    heard.append(Heard(t.sender, entry_id, wired, t.rorg, t.data, item.timestamp))
        return heard

    def bus_ranges(self, entry_id: str) -> list[dict[str, Any]]:
        """The radio ID ranges of the buses a gateway reaches by radio, for those with a master and
        a base ID written down: base + 1 ... base + 126. Without both there is no range to name."""
        ranges = []
        for bus in self.data["buses"]:
            if not bus["master"] or not bus["base_id"]:
                continue
            if not any(a["entry_id"] == entry_id and a["via"] == "radio" for a in bus["access"]):
                continue
            try:
                base = parse_id(bus["base_id"])
            except ValueError:
                continue
            ranges.append(
                {
                    "bus": bus["id"],
                    "name": bus["name"],
                    "base": format_id(base),
                    "first": format_id(base + 1),
                    "last": format_id(base + ADDRESSES),
                }
            )
        return ranges

    def observe(self, bus_id: str, heard: list[Heard], seconds: int) -> dict[str, Any] | None:
        """Compare what was heard with the documentation of a bus; kept until the next time."""
        bus = next((b for b in self.data["buses"] if b["id"] == bus_id), None)
        if bus is None:
            return None
        own = []
        for entry in self._hass.config_entries.async_loaded_entries(DOMAIN):
            try:
                own.append(parse_id(entry.data.get(CONF_BASE_ID, "")))
            except ValueError:
                continue
        candidates = base_candidates(heard, own)
        base = parse_id(bus["base_id"]) if bus["base_id"] else None
        found = answers(heard, base)
        self.observed[bus_id] = {
            "seconds": seconds,
            "heard": len({h.sender for h in heard}),
            "base_id": bus["base_id"] or None,
            "candidates": [[format_id(b), n] for b, n in candidates[:3]],
            "answers": {
                str(a.address): {
                    "sender": format_id(a.sender),
                    "gateway": a.gateway,
                    "wired": a.wired,
                    "rorg": f"{a.rorg:02X}",
                    "data": a.data.hex().upper(),
                    "time": a.time,
                    "kind": a.kind,
                }
                for a in sorted(found.values(), key=lambda x: x.address)
            },
        }
        return self.observed[bus_id]


async def async_get_installation(hass: HomeAssistant) -> Installation:
    """The one installation store, loaded on first use."""
    lock = hass.data.setdefault(_LOCK, asyncio.Lock())
    async with lock:
        if (installation := hass.data.get(DATA_INSTALLATION)) is None:
            installation = Installation(hass)
            await installation.async_load()
            hass.data[DATA_INSTALLATION] = installation
    return installation


def get_installation(hass: HomeAssistant) -> Installation | None:
    """The installation store if it is loaded (it is once a gateway was set up)."""
    return hass.data.get(DATA_INSTALLATION)
