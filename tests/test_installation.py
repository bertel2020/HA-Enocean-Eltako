"""The installation store of the Eltako bus: taking over notes version 7, the edits of the panel,
the copy the notes keep, the checks, and export/import of version 3."""

import copy

import pytest
from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.enocean_eltako.bus_devices import BUS_TYPES, bus_power, bus_type
from custom_components.enocean_eltako.const import DOMAIN
from custom_components.enocean_eltako.documentation import VERSION, collect
from custom_components.enocean_eltako.installation import (
    STORAGE_KEY,
    STORAGE_VERSION,
    _InstallationStore,
    async_get_installation,
    couple_from_rows,
    get_installation,
)
from custom_components.enocean_eltako.installation_checks import (
    cabinet_links,
    run_checks,
    supply_loads,
)
from custom_components.enocean_eltako.installation_data import (
    _set_address,
    absorb,
    address_count,
    apply_device,
    blank_module,
    channel_values,
    check_bus,
    check_cabinet,
    check_module,
    couple,
    empty,
    held_while_read,
    manual_values,
    normalize,
    parse_place,
    remove_module,
    set_taught,
    supply_values,
    sync_manual,
    sync_supplies,
)
from custom_components.enocean_eltako.protocol.models import Protocol

from .fake_gateway import FakeGateway
from .test_devices import BASE, _subentry, gateway  # noqa: F401

pytestmark = pytest.mark.usefixtures("socket_enabled")

GW = {"entry_id": "gw1", "title": "FAM-USB Keller", "wired": False, "bus_group": None}


def _device(key, name, model="", **fields):
    blank = {"group": "", "location": "", "bus_address": "", "feedback_id": "", "bus_power": ""}
    return {"key": key, "name": name, "model": model, **blank, **fields}


# notes version 7 as the concept describes them: two supplies with address ranges, an FSR14-4x
# whose channels share "part of", an F3Z14D written down by hand, a place as free text
LEGACY = {
    **GW,
    "devices": [
        _device(
            "05-10-A2-B3",
            "Licht Diele",
            "FSR14-4x",
            group="Licht EG 1",
            bus_address="1",
            feedback_id="00000081",
            location="Keller-Verteiler · Reihe 1 · 3",
        ),
        _device("05-10-A2-B5", "Licht Küche", "FSR14-4x", group="Licht EG 1", bus_address="2"),
        _device("05-10-A2-B6", "Licht Bad", "FSR14-4x", group="Licht EG 1", bus_address="3"),
        _device("05-10-A2-C2", "Rollladen Bad", "FSB14", bus_address="9", location="Flur EG"),
        _device("05-10-A2-B4", "Dimmer Flur", "FUD14", bus_power="0,3"),
        _device("05-22-22-22", "Fensterkontakt", ""),  # radio, not on the bus
    ],
    "supplies": [
        {"id": "s1", "name": "FSNT14-12V", "watts": "12", "first": "1", "last": "8"},
        {
            "id": "s2",
            "name": "FSNT14-12V",
            "watts": "12",
            "first": "9",
            "last": "",
            "location": "Keller-Verteiler, Reihe 1, Platz 6",
            "fuse": "F12",
        },
    ],
    "manual": [
        {"id": "m1", "name": "Taster Flur", "address": "00-12-34-56", "bus_address": ""},
        {
            "id": "m3",
            "name": "F3Z14D",
            "function": "Stromzähler Haus",
            "bus_address": "12",
            "feedback_id": "00008C0C",
            "bus_power": "",
        },
    ],
}


def _by_type(data, type_):
    return [m for m in data["modules"] if m["type"] == type_]


def test_the_catalog_knows_width_addresses_power_and_role() -> None:
    fsr = bus_type(" fsr14-4X ")
    assert (fsr.te, fsr.addresses, fsr.power, fsr.role) == (1, 4, 0.7, "actuator")
    fam = bus_type("FAM14")
    assert (fam.te, fam.addresses, fam.supply, fam.role) == (2, 0, 12.0, "master")
    assert bus_type("F3Z14D").addresses == 3 and bus_power("F3Z14D") == 0.1
    assert bus_type("FSU14").addresses == 8 and bus_type("FMSR14").addresses == 5
    assert bus_type("FTS14TG").te == 2.5 and bus_type("FUD14/800W").te == 2
    assert bus_type("DS14").role == "accessory" and bus_type("DS14").te == 0.5
    assert bus_type("FSNT14-12V/12W").role == "supply"
    assert bus_type("FSR14") is None and bus_type(None) is None
    from custom_components.enocean_eltako.bus_devices import ROLES

    assert all(t.role in ROLES for t in BUS_TYPES.values())
    assert len(BUS_TYPES) == 52
    from custom_components.enocean_eltako.bus_devices import is_bus_model

    assert is_bus_model("FSR14M-2x") and is_bus_model("BGW14") and not is_bus_model("GBA14")


def test_notes_of_version_7_become_buses_modules_and_channels() -> None:
    data = empty()
    added = absorb(data, copy.deepcopy(LEGACY))
    assert added == 6  # FSR14-4x, FSB14, FUD14, two supplies, F3Z14D (the master is extra)
    (bus,) = data["buses"]
    assert bus["access"] == [{"entry_id": "gw1", "via": "radio"}] and bus["bus_group"] is None

    (fsr,) = _by_type(data, "FSR14-4x")
    assert fsr["name"] == "Licht EG 1" and fsr["first_address"] == 1
    assert [(c["n"], c["device_key"]) for c in fsr["channels"]] == [
        (1, "05-10-A2-B3"),
        (2, "05-10-A2-B5"),
        (3, "05-10-A2-B6"),
    ]
    assert fsr["channels"][0]["feedback_id"] == "00000081"
    # the place "cabinet · row · slot" is a cabinet, a row of 12 TE and a slot
    (cabinet,) = data["cabinets"]
    assert cabinet["name"] == "Keller-Verteiler"
    assert [(r["name"], r["te"]) for r in cabinet["rows"]] == [("Reihe 1", 12)]
    assert fsr["row"] == cabinet["rows"][0]["id"] and fsr["slot"] == 3.0

    (fsb,) = _by_type(data, "FSB14")
    assert fsb["first_address"] == 9 and fsb["row"] is None
    assert fsb["legacy_location"] == "Flur EG"  # no complete place: kept as text
    (fud,) = _by_type(data, "FUD14")
    assert fud["first_address"] is None and fud["power"] == "0,3"

    s1, s2 = [m for m in data["modules"] if m["role"] == "supply"]
    assert (s1["supply_id"], s1["legacy_range"], s1["supply_watts"]) == ("s1", "1-8", "12")
    assert (s2["legacy_range"], s2["fuse"]) == ("9-126", "F12")
    assert s2["row"] == cabinet["rows"][0]["id"] and s2["slot"] == 6.0  # with commas as well

    (meter,) = _by_type(data, "F3Z14D")
    assert meter["first_address"] == 12 and address_count(meter) == 3
    assert meter["channels"][0]["manual_id"] == "m3"
    assert meter["channels"][0]["function"] == "Stromzähler Haus"

    # no FAM14 written down: a placeholder master without a place
    master = next(m for m in data["modules"] if m["id"] == bus["master"])
    assert master["type"] == "FAM14" and master["placeholder"] and master["row"] is None

    # what is taken stays: the same notes again add nothing
    before = copy.deepcopy(data)
    assert absorb(data, copy.deepcopy(LEGACY)) == 0
    assert data == before


def test_a_part_of_text_makes_modules_no_bigger_than_the_type() -> None:
    data = empty()
    devices = [
        _device(f"k{i}", f"Kanal {i}", "FSR14-2x", group="Außen", bus_address=str(i))
        for i in (1, 2, 3, 4, 5)
    ]
    absorb(data, {**GW, "devices": devices, "supplies": [], "manual": []})
    modules = _by_type(data, "FSR14-2x")
    assert [(m["first_address"], [c["device_key"] for c in m["channels"]]) for m in modules] == [
        (1, ["k1", "k2"]),
        (3, ["k3", "k4"]),
        (5, ["k5"]),
    ]


def test_bus_gateways_of_one_bus_group_share_a_bus() -> None:
    data = empty()
    wired = {"wired": True, "bus_group": "abcd1234", "supplies": [], "manual": []}
    absorb(
        data, {**wired, "entry_id": "a", "title": "FGW14", "devices": [_device("x", "X", "FUD14")]}
    )
    absorb(
        data, {**wired, "entry_id": "b", "title": "FAM14", "devices": [_device("y", "Y", "FUD14")]}
    )
    (bus,) = data["buses"]
    assert bus["access"] == [{"entry_id": "a", "via": "wired"}, {"entry_id": "b", "via": "wired"}]
    assert bus["bus_group"] == "abcd1234"


def test_a_place_is_read_from_text() -> None:
    assert parse_place("Schrank 2 · Reihe 1 · 4") == ("Schrank 2", "Reihe 1", 4.0)
    assert parse_place("Schrank 2, Reihe 1, Platz 4,5") == ("Schrank 2", "Reihe 1", 4.5)
    assert parse_place("Flur EG") == ("Flur EG", "", None)
    assert parse_place("A · B · links") == ("A", "B", None)


def _placed():
    data = empty()
    absorb(data, copy.deepcopy(LEGACY))
    return data, data["cabinets"][0]["rows"][0]["id"], data["buses"][0]["id"]


def test_an_edit_is_checked_against_the_rail_and_the_addresses() -> None:
    data, row, bus = _placed()
    good = {"bus": bus, "type": "FUD14", "row": row, "slot": 1, "first_address": 20}
    module, reason = check_module(data, good)
    assert reason == "" and module["slot"] == 1.0 and module["id"]
    for change, wanted in (
        ({"slot": 1.3}, "invalid_slot"),  # half a TE is the grid
        ({"slot": 12.5}, "row_full"),
        ({"slot": 3}, "overlap"),  # the FSR14-4x sits there
        ({"slot": 4, "spacer_before": True}, "overlap"),  # its spacer takes half a TE to the left
        ({"first_address": 127}, "invalid_address"),
        ({"type": "FSR14-4x", "first_address": 124}, "address_range"),  # 124..127
        ({"bus": "nope"}, "unknown_bus"),
        ({"power": "viel"}, "invalid_power"),
        ({"te": 0.3}, "invalid_te"),
        ({"channels": [{"n": 1, "entry_id": "gw1", "device_key": "05-10-A2-B3"}]}, "device_in_use"),
        ({"channels": [{"n": 99}]}, "invalid_channel"),
    ):
        assert check_module(data, {**good, **change}) == (None, wanted), change
    # a duplicate address is kept: the checks name it
    assert check_module(data, {**good, "first_address": 1})[1] == ""
    # a cabinet's row cannot get narrower than what sits in it, a bus wants a valid base ID
    cabinet = copy.deepcopy(data["cabinets"][0])
    cabinet["rows"][0]["te"] = 4
    assert check_cabinet(data, cabinet) == (None, "row_full")
    assert check_bus(data, {"id": bus, "base_id": "nonsense"}) == (None, "invalid_base_id")
    assert check_bus(data, {"id": bus, "master": "nope"}) == (None, "unknown_master")


def test_the_notes_keep_a_copy_of_the_bus_fields() -> None:
    data, _row, _bus = _placed()
    fsr = _by_type(data, "FSR14-4x")[0]
    fsr["power"] = "0,8"
    values = channel_values(data)
    assert values[("gw1", "05-10-A2-B3")] == {
        "bus_address": "1",
        "feedback_id": "00000081",
        "bus_power": "0,8",  # the module's power on its first channel only
        "location": "Keller-Verteiler · Reihe 1 · 3",  # the module's place
    }
    assert values[("gw1", "05-10-A2-B6")] == {
        "bus_address": "3",
        "feedback_id": "",
        "bus_power": "",
        "location": "Keller-Verteiler · Reihe 1 · 3",
    }
    assert manual_values(data)[("gw1", "m3")]["bus_address"] == "12"
    s2 = supply_values(data)[("gw1", "s2")]
    assert (s2["first"], s2["last"], s2["location"]) == (
        "9",
        "126",
        "Keller-Verteiler · Reihe 1 · 6",
    )


def test_what_older_views_write_is_taken_over() -> None:
    data, _row, _bus = _placed()
    fsr = _by_type(data, "FSR14-4x")[0]
    # the address of the third channel moves the module: its addresses are consecutive
    device = _device("05-10-A2-B6", "Licht Bad", "FSR14-4x")
    assert apply_device(data, GW, device, {"bus_address": "7"})
    assert fsr["first_address"] == 5
    assert apply_device(data, GW, device, {"feedback_id": "00000083", "bus_power": "0,9"})
    assert fsr["channels"][2]["feedback_id"] == "00000083" and fsr["power"] == "0,9"
    assert not apply_device(data, GW, device, {"feedback_id": "00000083"})  # nothing new
    # a device not yet on the bus gets a module of its own once it has a bus field
    other = _device("05-99-00-01", "Neu", "FTN14")
    assert not apply_device(data, GW, other, {"bus_address": ""})
    assert apply_device(data, GW, other, {"bus_address": "30"})
    assert _by_type(data, "FTN14")[0]["first_address"] == 30

    # supplies: changed, removed, added
    supplies = [
        {"id": "s1", "name": "FSNT14-12V/12W", "watts": "12", "first": "1", "last": "10"},
        {"id": "s3", "name": "SNT12", "watts": "12", "first": "11", "last": "126"},
    ]
    assert sync_supplies(data, GW, supplies)
    found = {m["supply_id"]: m for m in data["modules"] if m["supply_id"]}
    assert set(found) == {"s1", "s3"} and found["s1"]["legacy_range"] == "1-10"
    assert found["s1"]["type"] == "FSNT14-12V/12W"

    # entries by hand: the bus address moves, another is taken, one without an address goes
    manual = [
        {"id": "m3", "name": "F3Z14D", "function": "Zähler", "bus_address": "40"},
        {"id": "m4", "name": "FSU14", "bus_address": "50"},
    ]
    assert sync_manual(data, GW, manual)
    assert _by_type(data, "F3Z14D")[0]["first_address"] == 40
    assert _by_type(data, "F3Z14D")[0]["channels"][0]["function"] == "Zähler"
    assert _by_type(data, "FSU14")[0]["first_address"] == 50
    assert sync_manual(data, GW, [{"id": "m3", "name": "F3Z14D", "bus_address": ""}])
    assert not _by_type(data, "F3Z14D") and not _by_type(data, "FSU14")


def test_normalize_keeps_what_fits() -> None:
    data, row, bus = _placed()
    dirty = copy.deepcopy(data)
    dirty["modules"][0]["row"] = "gone"
    dirty["modules"][0]["first_address"] = 999
    dirty["modules"].append({"no": "id"})
    dirty["buses"][0]["master"] = "gone"
    clean = normalize(dirty)
    assert clean["modules"][0]["row"] is None and clean["modules"][0]["first_address"] is None
    assert len(clean["modules"]) == len(data["modules"]) and clean["buses"][0]["master"] is None
    assert normalize(None) == empty() and normalize(normalize(data)) == normalize(data)


def test_the_checks_name_what_is_wrong() -> None:
    data, row, bus = _placed()
    fsr = _by_type(data, "FSR14-4x")[0]
    module, _ = check_module(
        data,
        {
            "bus": bus,
            "type": "FSR14-2x",
            "first_address": 3,  # its channel 1 has the address of the FSR14-4x's channel 3
            "channels": [
                {"n": 1, "name": "Außenlicht", "feedback_id": "00000081"},
                {"n": 2, "unused": True},
            ],
        },
    )
    data["modules"].append(module)
    devices = {
        ("gw1", "05-10-A2-B3"): {"name": "Licht Diele", "model": "FSR14-4x", "bus": True},
        ("gw1", "05-10-A2-B5"): {"name": "Licht Küche", "model": "FSR14-4x", "bus": True},
        ("gw1", "05-77-00-01"): {"name": "Neuer Aktor", "model": "FSR14-2x", "bus": True},
        ("gw1", "05-22-22-22"): {"name": "Fensterkontakt", "model": "", "bus": False},
    }
    result = run_checks(data, devices, {"gw1"})
    assert result["unassigned"] == [{"entry_id": "gw1", "device_key": "05-77-00-01"}]
    found = {i["code"]: i for i in result["buses"][bus]["items"]}
    assert found["address_twice"]["args"] == {"address": 3}
    assert found["address_twice"]["targets"] == [
        {"type": "channel", "id": f"{fsr['id']}:3"},
        {"type": "channel", "id": f"{module['id']}:1"},
    ]
    assert found["feedback_twice"]["args"] == {"feedback_id": "00000081"}
    assert found["no_address"]["level"] == "warning"  # the FUD14
    # the third FSR14-4x channel, the FSB14 and the FUD14 are no longer in Home Assistant
    assert {"type": "channel", "id": f"{fsr['id']}:3"} in found["ha_missing"]["targets"]
    assert found["ha_missing"]["args"] == {"count": 3}
    assert found["documented_only"]["args"] == {"count": 1}  # the unused channel does not count
    assert found["gaps"]["args"] == {"ranges": ["4-8", "10-11"], "highest": 12}
    assert found["master_placeholder"]["level"] == "info"
    assert found["unassigned"]["args"] == {"count": 1}
    assert found["no_place"]["level"] == "warning"
    assert "no_master" not in found and "two_masters" not in found
    assert result["buses"][bus]["duplicates"] == [3]


def test_supplies_feed_by_address_range_or_by_place() -> None:
    data, row, bus = _placed()
    loads = supply_loads(data, data["buses"][0])
    assert loads["mode"] == "range"  # supply s1 has no place
    s1, s2 = loads["supplies"]
    assert (s1["range"], s2["range"]) == ("1-8", "9-126")
    assert s1["load"] == 0.7  # the FSR14-4x, once
    assert s2["load"] == 0.52  # FSB14 at 9 and F3Z14D at 12
    assert s2["without_value"] == []
    # every supply placed (and the master): sections between separator bridges
    master = next(m for m in data["modules"] if m["id"] == data["buses"][0]["master"])
    s1_module = next(m for m in data["modules"] if m["supply_id"] == "s1")
    master.update(row=row, slot=1.0, placeholder=False)  # FAM14, 2 TE: slots 1 and 2
    s1_module.update(row=row, slot=4.0)
    fsr = _by_type(data, "FSR14-4x")[0]
    fsr["separator_after"] = True  # TB14 right of the FSR14-4x at 3
    loads = supply_loads(data, data["buses"][0])
    assert loads["mode"] == "place"
    first, second = loads["supplies"]
    assert first["modules"] == [master["id"]] and first["load"] == 1.5  # FAM14 0.8 + FSR14-4x
    assert second["modules"] == [
        s1_module["id"],
        next(m["id"] for m in data["modules"] if m["supply_id"] == "s2"),
    ]
    assert second["capacity"] == 24 and second["load"] == 0
    # the unplaced modules with an address are fed by none
    assert len(loads["unfed"]) == 2  # FSB14 and F3Z14D
    # overloaded
    fsr["power"] = "13"
    assert supply_loads(data, data["buses"][0])["supplies"][0]["state"] == "over"
    found = {i["code"] for i in run_checks(data, {}, set())["buses"][bus]["items"]}
    assert "supply_over" in found


# ---- with Home Assistant -------------------------------------------------------------------


BUS_DEVICES = [
    _subentry("switch", "05-10-A2-B3", "Licht Diele", model_name="FSR14-4x"),
    _subentry("switch", "05-10-A2-B5", "Licht Küche", model_name="FSR14-4x"),
    _subentry("meter", "05-00-00-12", "Waschmaschine"),
]


async def test_notes_of_version_7_are_taken_over_when_the_gateway_loads(
    hass: HomeAssistant,
    hass_storage,
) -> None:
    server = await FakeGateway(Protocol.ESP2).start()
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="FAM-USB Keller",
        unique_id=BASE,
        data={
            "model": "fam_usb",
            "device": {"type": "tcp", "host": "127.0.0.1", "port": server.port},
            "base_id": BASE,
        },
        options={"message_delay": 0},
        subentries_data=BUS_DEVICES,
    )
    entry.add_to_hass(hass)
    hass_storage[f"enocean_eltako.notes.{entry.entry_id}"] = {
        "version": 7,
        "key": f"enocean_eltako.notes.{entry.entry_id}",
        "data": {
            "gateway": "",
            "devices": {
                "05-10-A2-B3": {"bus_address": "1", "group": "Licht EG", "location": "UV · R1 · 3"},
                "05-10-A2-B5": {"bus_address": "2", "group": "Licht EG", "feedback_id": "82"},
            },
            "supplies": [
                {"id": "s1", "name": "FSNT14-12V", "watts": "12", "first": "1", "last": "8"}
            ],
            "manual": [{"id": "m3", "name": "F3Z14D", "bus_address": "12", "function": "Zähler"}],
        },
    }
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    notes = entry.runtime_data.hub.notes[entry.entry_id]
    assert notes.migrated
    installation = get_installation(hass)
    data = installation.data
    (fsr,) = _by_type(data, "FSR14-4x")
    assert [c["device_key"] for c in fsr["channels"]] == ["05-10-A2-B3", "05-10-A2-B5"]
    assert fsr["slot"] == 3.0 and data["cabinets"][0]["name"] == "UV"
    assert _by_type(data, "F3Z14D")[0]["first_address"] == 12
    # the notes keep their values (a readable copy)
    assert notes.device("05-10-A2-B5")["feedback_id"] == "82" and len(notes.supplies) == 1
    await notes.async_flush()
    await installation.async_flush()
    assert hass_storage[f"enocean_eltako.notes.{entry.entry_id}"]["version"] == 9
    assert hass_storage[f"enocean_eltako.notes.{entry.entry_id}"]["data"][
        "migrated_to_installation"
    ]
    assert hass_storage[STORAGE_KEY]["version"] == 7
    assert hass_storage[STORAGE_KEY]["data"]["modules"] == data["modules"]

    # once taken over, a reload takes nothing again
    modules = copy.deepcopy(data["modules"])
    await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    assert get_installation(hass).data["modules"] == modules
    await hass.config_entries.async_unload(entry.entry_id)
    await server.stop()


@pytest.mark.parametrize("gateway", [BUS_DEVICES], indirect=True)
async def test_the_panel_edits_the_bus_and_the_notes_follow(
    hass: HomeAssistant,
    gateway,  # noqa: F811
    hass_ws_client,
) -> None:
    entry, _server = gateway
    notes = entry.runtime_data.hub.notes[entry.entry_id]
    client = await hass_ws_client(hass)
    ids = iter(range(1, 100))

    async def call(type_, **fields):
        await client.send_json({"id": next(ids), "type": f"enocean_eltako/{type_}", **fields})
        return await client.receive_json()

    # the bus devices were taken over at the first load (two FSR14-4x without an address)
    first = (await call("installation"))["result"]
    assert set(first) == {
        "installation",
        "checks",
        "types",
        "observed",
        "fam14",
        "fam14_gateways",
        "sender_names",
    }
    (bus,) = first["installation"]["buses"]
    assert bus["access"] == [{"entry_id": entry.entry_id, "via": "radio"}]
    assert len(_by_type(first["installation"], "FSR14-4x")) == 2
    assert first["types"]["FSR14-4X"]["addresses"] == 4

    # a cabinet with a row, then one module with both channels at addresses 5 and 6
    reply = await call(
        "installation/set",
        kind="cabinet",
        item={"name": "Keller", "rows": [{"name": "Reihe 1", "te": 12}]},
    )
    assert reply["success"], reply
    row = reply["result"]["installation"]["cabinets"][0]["rows"][0]["id"]
    for module in _by_type(reply["result"]["installation"], "FSR14-4x"):
        assert (await call("installation/remove", kind="module", item_id=module["id"]))["success"]
    channels = [
        {"n": 1, "entry_id": entry.entry_id, "device_key": "05-10-A2-B3", "feedback_id": "81"},
        {"n": 2, "entry_id": entry.entry_id, "device_key": "05-10-A2-B5"},
        {"n": 3, "name": "Licht Keller", "function": "Licht"},
    ]
    module = {"bus": bus["id"], "type": "FSR14-4x", "row": row, "slot": 2, "first_address": 5}
    reply = await call("installation/set", kind="module", item={**module, "channels": channels})
    assert reply["success"], reply
    module_id = reply["result"]["id"]
    assert notes.device("05-10-A2-B3")["bus_address"] == "5"
    assert notes.device("05-10-A2-B3")["feedback_id"] == "81"
    assert notes.device("05-10-A2-B5")["bus_address"] == "6"

    # refused: overlap, a channel already taken, a bad address; nothing changes
    for item, code in (
        ({**module, "type": "FUD14", "slot": 2}, "overlap"),
        ({**module, "slot": 5, "channels": channels[:1]}, "device_in_use"),
        ({**module, "id": module_id, "first_address": 125, "channels": channels}, "address_range"),
    ):
        reply = await call("installation/set", kind="module", item=item)
        assert reply["error"]["code"] == code
    assert notes.device("05-10-A2-B5")["bus_address"] == "6"

    # an older view writes an address: the module moves and the other channel follows
    reply = await call(
        "set_fields",
        entry_id=entry.entry_id,
        items=[
            {
                "device": entry.runtime_data.devices and _key(entry, "05-10-A2-B5"),
                "values": {"bus_address": "8"},
            }
        ],
    )
    assert reply["result"]["saved"] == 1
    assert (
        next(m for m in get_installation(hass).data["modules"] if m["id"] == module_id)[
            "first_address"
        ]
        == 7
    )
    assert notes.device("05-10-A2-B3")["bus_address"] == "7"

    # the older bus view's supplies are modules; a change in the store goes back to the notes
    supplies = [{"id": "s1", "name": "FSNT14-12V", "watts": "12", "first": "1", "last": "40"}]
    assert (await call("set_supplies", entry_id=entry.entry_id, supplies=supplies))["success"]
    supply = next(m for m in get_installation(hass).data["modules"] if m["supply_id"] == "s1")
    assert supply["legacy_range"] == "1-40"
    reply = await call(
        "installation/set",
        kind="module",
        item={**supply, "legacy_range": "1-20", "row": row, "slot": 1},
    )
    assert reply["success"], reply
    assert (notes.supplies[0]["last"], notes.supplies[0]["location"]) == (
        "20",
        "Keller · Reihe 1 · 1",
    )

    # an entry by hand with a bus address is a channel; its name comes back from the panel
    manual = [{"id": "m1", "name": "F3Z14D", "function": "Zähler", "bus_address": "40"}]
    assert (await call("set_manual", entry_id=entry.entry_id, entries=manual))["success"]
    (meter,) = _by_type(get_installation(hass).data, "F3Z14D")
    assert meter["first_address"] == 40 and meter["channels"][0]["manual_id"] == "m1"
    meter["channels"][0]["name"] = "Stromzähler Haus"
    assert (await call("installation/set", kind="module", item=meter))["success"]
    assert notes.manual[0]["name"] == "Stromzähler Haus"
    assert (await call("installation/remove", kind="module", item_id=meter["id"]))["success"]
    assert notes.manual == []  # the documented device was removed

    # removing a module clears the copy in the notes
    assert (await call("installation/remove", kind="module", item_id=module_id))["success"]
    assert notes.device("05-10-A2-B3")["bus_address"] == ""
    assert (await call("installation/remove", kind="module", item_id="nope"))["error"][
        "code"
    ] == "not_found"

    # a bus: renamed with its master's base ID; one with modules is not removed
    reply = await call(
        "installation/set", kind="bus", item={**bus, "name": "Hausbus", "base_id": "ff-9a-1c-80"}
    )
    assert reply["result"]["installation"]["buses"][0]["base_id"] == "FF-9A-1C-80"
    assert (await call("installation/remove", kind="bus", item_id=bus["id"]))["error"][
        "code"
    ] == "not_empty"
    reply = await call("installation/set", kind="bus", item={"name": "Garage"})
    other = reply["result"]["id"]
    assert len(reply["result"]["installation"]["buses"]) == 2
    assert (await call("installation/remove", kind="bus", item_id=other))["success"]
    # a cabinet removed: its modules keep no place
    cabinet = get_installation(hass).data["cabinets"][0]["id"]
    assert (await call("installation/remove", kind="cabinet", item_id=cabinet))["success"]
    assert (
        next(m for m in get_installation(hass).data["modules"] if m["supply_id"] == "s1")["row"]
        is None
    )
    assert (await call("installation/set", kind="nonsense", item={}))["success"] is False


def _key(entry, unique_id: str) -> str:
    return next(s.subentry_id for s in entry.subentries.values() if s.unique_id == unique_id)


@pytest.mark.parametrize("gateway", [BUS_DEVICES], indirect=True)
async def test_the_export_of_version_3_brings_the_bus_back(
    hass: HomeAssistant,
    gateway,  # noqa: F811
    hass_ws_client,
) -> None:
    entry, _server = gateway
    notes = entry.runtime_data.hub.notes[entry.entry_id]
    installation = get_installation(hass)
    bus = installation.data["buses"][0]["id"]
    installation.set_cabinet({"name": "Keller", "rows": [{"name": "Reihe 1"}]})
    for module in _by_type(installation.data, "FSR14-4x"):
        installation.remove_module(module["id"])
    module, reason = installation.set_module(
        {
            "bus": bus,
            "type": "FSR14-4x",
            "first_address": 1,
            "row": installation.data["cabinets"][0]["rows"][0]["id"],
            "slot": 3,
            "channels": [{"n": 1, "entry_id": entry.entry_id, "device_key": "05-10-A2-B3"}],
        }
    )
    assert reason == ""
    export = copy.deepcopy(collect(hass))
    assert export["version"] == VERSION == 3
    assert export["installation"] == installation.data
    assert export["installation_checks"]["buses"][bus]["used"] == 1

    client = await hass_ws_client(hass)
    ids = iter(range(1, 20))

    async def call(doc, **fields):
        await client.send_json(
            {"id": next(ids), "type": "enocean_eltako/import_documentation", "doc": doc, **fields}
        )
        return await client.receive_json()

    # a new start: nothing documented; the export takes it all back, mapped to this gateway
    saved = copy.deepcopy(installation.data)
    installation.remove_module(module["id"])
    assert notes.device("05-10-A2-B3")["bus_address"] == ""
    moved = copy.deepcopy(export)
    moved["gateways"][0]["entry_id"] = "old-entry"
    for m in moved["installation"]["modules"]:
        for c in m["channels"]:
            c["entry_id"] = "old-entry"
    reply = await call(moved, overwrite=True)
    assert reply["success"] and reply["result"]["modules"] >= 1
    assert installation.data["modules"] == saved["modules"]
    assert notes.device("05-10-A2-B3")["bus_address"] == "1"
    # without overwrite an installation that is documented stays
    other = copy.deepcopy(export)
    other["installation"]["modules"][0]["name"] = "aus der Datei"
    assert (await call(other))["result"]["modules"] == 0
    assert all(m["name"] != "aus der Datei" for m in installation.data["modules"])


@pytest.mark.parametrize("gateway", [BUS_DEVICES], indirect=True)
async def test_an_export_of_version_2_runs_through_the_same_migration(
    hass: HomeAssistant,
    gateway,  # noqa: F811
    hass_ws_client,
) -> None:
    entry, _server = gateway
    installation = get_installation(hass)
    for module in _by_type(installation.data, "FSR14-4x"):
        installation.remove_module(module["id"])
    doc = {
        "version": 2,
        "gateways": [
            {
                "base_id": entry.data["base_id"],
                "devices": [
                    {"note_key": "05-10-A2-B3", "bus_address": "1", "group": "Licht EG"},
                    {"note_key": "05-10-A2-B5", "bus_address": "2", "group": "Licht EG"},
                ],
                "supplies": [{"id": "s9", "name": "FSNT14-12V", "watts": "12", "first": "1"}],
                "manual": [{"id": "x", "name": "F3Z14D", "bus_address": "12"}],
            }
        ],
    }
    client = await hass_ws_client(hass)
    await client.send_json({"id": 1, "type": "enocean_eltako/import_documentation", "doc": doc})
    reply = await client.receive_json()
    assert reply["success"] and reply["result"]["modules"] == 3  # FSR14-4x, supply, F3Z14D
    (fsr,) = _by_type(installation.data, "FSR14-4x")
    assert [c["device_key"] for c in fsr["channels"]] == ["05-10-A2-B3", "05-10-A2-B5"]
    assert (
        next(m for m in installation.data["modules"] if m["supply_id"])["legacy_range"] == "1-126"
    )
    assert _by_type(installation.data, "F3Z14D")[0]["first_address"] == 12


def _rail():
    """A cabinet with two rows: FAM14 (2 TE), FSNT14 and FUD14 side by side, row 2 with FSB14."""
    data = empty()
    absorb(data, {**GW, "devices": [_device("x", "X", "FUD14")], "supplies": [], "manual": []})
    bus = data["buses"][0]["id"]
    data["cabinets"] = [
        {
            "id": "c1",
            "name": "UV",
            "area_id": None,
            "note": "",
            "rows": [
                {"id": "r1", "name": "R1", "te": 12, "next": {"kind": "", "length_m": None}},
                {"id": "r2", "name": "R2", "te": 12, "next": {"kind": "", "length_m": None}},
            ],
        }
    ]
    master = next(m for m in data["modules"] if m["id"] == data["buses"][0]["master"])
    master.update(row="r1", slot=1.0, placeholder=False)
    fud = _by_type(data, "FUD14")[0]
    fud.update(row="r1", slot=4.0, first_address=1, power="7")  # 7 W: the section is warm
    supply, _ = check_module(data, {"bus": bus, "type": "FSNT14-12V/12W", "row": "r1", "slot": 3})
    data["modules"].append(supply)
    fsb, _ = check_module(
        data, {"bus": bus, "type": "FSB14", "row": "r2", "slot": 1, "first_address": 5}
    )
    data["modules"].append(fsb)
    return data, bus, master, supply, fud, fsb


def test_a_dimmer_left_of_a_supply_wants_air_at_any_load() -> None:
    data, bus, _master, supply, fud, _fsb = _rail()
    fud.update(slot=3.0, power="0.5")  # FAM14 (1-2), FUD14 (3), FSNT14 (4): a cool section
    supply["slot"] = 4.0

    def found() -> dict[str, dict]:
        return {i["code"]: i for i in run_checks(data, {}, set())["buses"][bus]["items"]}

    assert found()["supply_air_dimmer"]["targets"] == [
        {"type": "module", "id": supply["id"]},
        {"type": "module", "id": fud["id"]},
    ]
    assert "supply_air_left" not in found()
    supply["slot"] = 4.5
    assert "supply_air_dimmer" not in found()
    supply["slot"] = 4.0
    fud["power"] = "7"  # a warm section: the general warning covers it, once
    assert "supply_air_left" in found() and "supply_air_dimmer" not in found()


def test_the_rail_checks_air_terminator_and_row_links() -> None:
    data, bus, master, supply, fud, fsb = _rail()
    found = {i["code"]: i for i in run_checks(data, {}, set())["buses"][bus]["items"]}
    # FAM14 (1-2), FSNT14 (3), FUD14 (4) side by side, the FSNT14's section over 6 W
    assert "supply_air_left" in found and "supply_air_fam14" in found
    assert found["fud14_spacer"]["targets"] == [{"type": "module", "id": fud["id"]}]
    assert found["terminator_missing"]["targets"] == [{"type": "module", "id": fsb["id"]}]
    assert found["row_link_missing"]["targets"] == [{"type": "row", "id": "r1"}]
    # a long bridge left of the FUD14, a BBV14 to row 2, the resistor at the last device
    fud["spacer_before"] = True
    fud["slot"] = 4.5
    data["cabinets"][0]["rows"][0]["next"]["kind"] = "bbv14"
    fud["terminator"] = True
    codes = {i["code"] for i in run_checks(data, {}, set())["buses"][bus]["items"]}
    assert "fud14_spacer" not in codes and "row_link_missing" not in codes
    assert "terminator_not_last" in codes  # the FSB14 in row 2 is the end of the bus
    fsb["terminator"] = True
    assert "terminator_twice" in {
        i["code"] for i in run_checks(data, {}, set())["buses"][bus]["items"]
    }


def test_a_missing_resistor_at_the_start_of_the_bus_is_named() -> None:
    data, bus, master, *_ = _rail()
    codes = {i["code"] for i in run_checks(data, {}, set())["buses"][bus]["items"]}
    assert "start_terminator_missing" not in codes  # fitted unless said otherwise
    master["start_open"] = True
    found = {i["code"]: i for i in run_checks(data, {}, set())["buses"][bus]["items"]}
    assert found["start_terminator_missing"]["targets"] == [{"type": "module", "id": master["id"]}]


async def test_a_store_of_version_5_has_the_resistor_at_the_start(hass: HomeAssistant) -> None:
    """Version 6: the master says when the resistor at the start of the bus is not fitted."""
    store = _InstallationStore(hass, STORAGE_VERSION, "enocean_eltako.installation_test")
    migrated = await store._async_migrate_func(5, 1, {"modules": [{"id": "a"}]})
    assert migrated["modules"][0]["start_open"] is False
    kept = normalize({"modules": [{"id": "a", "start_open": True}]})
    assert kept["modules"][0]["start_open"] is True


def test_the_bus_passes_from_cabinet_to_cabinet() -> None:
    data, bus, _master, _supply, _fud, fsb = _rail()
    assert run_checks(data, {}, set())["buses"][bus]["links"] == []  # one cabinet
    data["cabinets"].append(
        {
            "id": "c2",
            "name": "Garage",
            "area_id": None,
            "note": "",
            "rows": [{"id": "r3", "name": "R3", "te": 12, "next": {"kind": "", "length_m": None}}],
        }
    )
    # a bus coupler alone shows that the bus arrives there, also one "not on the bus";
    # another device that is not on the bus does not
    other, _ = check_module(
        data, {"bus": bus, "type": "LS", "role": "foreign", "row": "r3", "slot": 5}
    )
    data["modules"].append(other)
    assert cabinet_links(data, data["modules"]) == []
    coupler, _ = check_module(
        data, {"bus": bus, "type": "FBA14", "role": "foreign", "row": "r3", "slot": 7}
    )
    data["modules"].append(coupler)
    assert [(x["to_cabinet"], x["to_row"]) for x in cabinet_links(data, data["modules"])] == [
        ("c2", "r3")
    ]
    data["modules"].remove(coupler)
    fsb.update(row="r3")
    link = {"from_cabinet": "c1", "from_row": "r1", "to_cabinet": "c2", "to_row": "r3"}
    assert run_checks(data, {}, set())["buses"][bus]["links"] == [
        {**link, "kind": "", "length_m": None}
    ]
    # the coupler sits in a row of its own below the last bus device: the bus leaves there
    first, below = data["cabinets"][0]["rows"]
    first["next"] = {"kind": "bbv14", "length_m": None}
    below["next"] = {"kind": "fba14", "length_m": 14.0}
    assert cabinet_links(data, data["modules"]) == [
        {**link, "from_row": "r2", "kind": "fba14", "length_m": 14.0}
    ]


def _two_cabinets():
    """The rail of _rail() and a garage, each with an FBA14."""
    data, bus, master, supply, fud, fsb = _rail()
    data["cabinets"].append(
        {
            "id": "c2",
            "name": "Garage",
            "area_id": None,
            "note": "",
            "rows": [{"id": "r3", "name": "R3", "te": 12, "next": {"kind": "", "length_m": None}}],
        }
    )
    couplers = []
    for module_id, row, slot in (("a", "r2", 8), ("b", "r3", 1)):
        module, reason = check_module(
            data, {"id": module_id, "bus": bus, "type": "FBA14", "row": row, "slot": slot}
        )
        assert module is not None, reason
        data["modules"].append(module)
        couplers.append(module)
    return data, bus, fsb, couplers


def test_two_bus_couplers_name_each_other() -> None:
    data, bus, _fsb, (a, b) = _two_cabinets()
    codes = {i["code"] for i in run_checks(data, {}, set())["buses"][bus]["items"]}
    assert "coupler_unpaired" in codes
    saved, reason = check_module(data, {**a, "peer": "b", "peer_length_m": "15"})
    assert reason == "" and saved is not None
    data["modules"][data["modules"].index(a)] = saved
    couple(data, saved)
    assert (b["peer"], b["peer_length_m"]) == ("a", 15.0)
    found = run_checks(data, {}, set())["buses"][bus]
    assert "coupler_unpaired" not in {i["code"] for i in found["items"]}
    assert found["links"] == [
        {
            "from_cabinet": "c1",
            "from_row": "r2",
            "to_cabinet": "c2",
            "to_row": "r3",
            "kind": "fba14",
            "length_m": 15.0,
            "coupler": "a",
        }
    ]
    assert check_module(data, {**saved, "peer": saved["id"]})[1] == "invalid_peer"
    assert check_module(data, {**saved, "peer": data["modules"][0]["id"]})[1] == "invalid_peer"
    assert check_module(data, {**saved, "peer_length_m": "-1"})[1] == "invalid_length"
    # a third coupler takes over: the former other end is free again
    c, _ = check_module(
        data, {"id": "c", "bus": bus, "type": "FBA14", "row": "r3", "slot": 4, "peer": "a"}
    )
    data["modules"].append(c)
    couple(data, c)
    assert saved["peer"] == "c" and b["peer"] is None
    remove_module(data, "c")
    assert saved["peer"] is None


def test_a_bus_cable_names_the_row_it_leads_to() -> None:
    """Version 7: without couplers the row says where its bus cable ends."""
    data, _bus, _fsb, _couplers = _two_cabinets()
    data["cabinets"][1]["rows"].append({"id": "r4", "name": "R4", "te": 12})
    data["cabinets"][0]["rows"][1]["next"] = {"kind": "cable", "length_m": 9, "to": "r4"}
    kept = normalize(data)
    assert kept["cabinets"][0]["rows"][1]["next"] == {"kind": "cable", "length_m": 9.0, "to": "r4"}
    (link,) = cabinet_links(kept, kept["modules"])
    assert (link["from_row"], link["to_row"], link["kind"]) == ("r2", "r4", "cable")
    # a row that is gone, and a BBV14, which only goes to the row below, name none
    data["cabinets"][0]["rows"][1]["next"]["to"] = "gone"
    assert "to" not in normalize(data)["cabinets"][0]["rows"][1]["next"]
    data["cabinets"][0]["rows"][1]["next"] = {"kind": "bbv14", "to": "r4"}
    assert "to" not in normalize(data)["cabinets"][0]["rows"][1]["next"]


async def test_a_store_of_version_6_keeps_its_cables(hass: HomeAssistant) -> None:
    store = _InstallationStore(hass, STORAGE_VERSION, "enocean_eltako.installation_test")
    row = {"id": "r1", "name": "R1", "next": {"kind": "cable", "length_m": 3}}
    migrated = await store._async_migrate_func(
        6, 1, {"cabinets": [{"id": "c1", "name": "UV", "rows": [row]}]}
    )
    assert migrated["cabinets"][0]["rows"][0]["next"] == {"kind": "cable", "length_m": 3.0}


def test_version_1_rows_that_continue_with_a_coupler_become_a_coupling() -> None:
    data, _bus, _fsb, (a, b) = _two_cabinets()
    data["cabinets"][0]["rows"][1]["next"] = {"kind": "fba14", "length_m": 15.0}
    for module in data["modules"]:
        del module["peer"], module["peer_length_m"]  # as version 1 stored it
    new = couple_from_rows(normalize(data))
    ends = {m["id"]: (m["peer"], m["peer_length_m"]) for m in new["modules"] if m["id"] in "ab"}
    assert ends == {"a": ("b", 15.0), "b": ("a", 15.0)}
    assert new["cabinets"][0]["rows"][1]["next"]["kind"] == ""
    # two couplers in the garage: which one is meant is not clear, the note stays
    extra = {**b, "id": "x", "slot": 5.0}
    data["modules"].append(extra)
    kept = couple_from_rows(normalize(data))
    assert all(m["peer"] is None for m in kept["modules"])
    assert kept["cabinets"][0]["rows"][1]["next"]["kind"] == "fba14"


async def test_a_stored_installation_of_version_1_is_migrated(
    hass: HomeAssistant, hass_storage
) -> None:
    data, _bus, _fsb, _couplers = _two_cabinets()
    data["cabinets"][0]["rows"][1]["next"] = {"kind": "fba14", "length_m": 15.0}
    for module in data["modules"]:
        del module["peer"], module["peer_length_m"]
    hass_storage[STORAGE_KEY] = {"version": 1, "minor_version": 1, "key": STORAGE_KEY, "data": data}
    installation = await async_get_installation(hass)
    assert {m["id"]: m["peer"] for m in installation.data["modules"] if m["id"] in "ab"} == {
        "a": "b",
        "b": "a",
    }
    assert installation.data["cabinets"][0]["rows"][1]["next"]["kind"] == ""


async def test_a_stored_installation_of_version_2_gets_the_taught_in_senders(
    hass: HomeAssistant, hass_storage
) -> None:
    data, _bus, _fsb, _couplers = _two_cabinets()
    for module in data["modules"]:
        for field in ("taught", "taught_complete", "taught_date"):
            module.pop(field, None)
    hass_storage[STORAGE_KEY] = {"version": 2, "minor_version": 1, "key": STORAGE_KEY, "data": data}
    installation = await async_get_installation(hass)
    assert all(m["taught"] == [] and not m["taught_date"] for m in installation.data["modules"])
    assert installation.data["retired"] == []  # version 4


def test_supply_sections_by_place_are_named_and_fall_back_to_ranges() -> None:
    data, bus, master, supply, fud, fsb = _rail()
    loads = supply_loads(data, data["buses"][0])
    assert loads["mode"] == "place"
    # cut at the cabinet end only: one section; the FSNT14 right beside the FAM14 is the one that
    # came with it, so the section has 12 W, not 24
    (section,) = loads["supplies"]
    assert section["section"] == "A" and section["capacity"] == 12
    assert section["modules"] == [supply["id"]]
    assert section["master_supply"] == [{"module": master["id"], "watts": 0.0, "from": "fsnt14"}]
    # written down for the FAM14 (integrated supply, a FAM14 up to week 07/22), it counts too
    master["supply_watts"] = "12"
    (section,) = supply_loads(data, data["buses"][0])["supplies"]
    assert section["capacity"] == 24 and section["master_supply"][0]["from"] == "entered"
    # an FSNT14 not beside it: the FAM14's integrated 12 W and the FSNT14's 12 W
    master["supply_watts"], supply["slot"], fud["slot"] = "", 4.0, 3.0
    (section,) = supply_loads(data, data["buses"][0])["supplies"]
    assert section["capacity"] == 24 and section["master_supply"][0]["from"] == "integrated"
    supply["slot"], fud["slot"] = 3.0, 4.0
    assert set(section["members"]) == {master["id"], fud["id"], fsb["id"]}
    # a separator bridge right of the FSNT14: the FUD14 and the FSB14 hang on the FSNT14
    master["separator_after"] = True
    first, second = supply_loads(data, data["buses"][0])["supplies"]
    assert (first["section"], first["modules"], first["capacity"]) == ("A", [master["id"]], 12)
    assert second["modules"] == [supply["id"]] and second["load"] == 7.42
    # a supply without a place: the address ranges decide again
    supply["row"], supply["slot"] = None, None
    assert supply_loads(data, data["buses"][0])["mode"] == "range"


def test_modules_are_arranged_with_the_arrows() -> None:
    from custom_components.enocean_eltako.installation_data import move_module

    data, bus, master, supply, fud, fsb = _rail()
    assert move_module(data, supply["id"], 1) == ""  # swapped with the FUD14 on its right
    assert (fud["slot"], supply["slot"]) == (3.0, 4.0)
    assert move_module(data, supply["id"], 1) == ""  # last in the row: half a TE to the right
    assert supply["slot"] == 4.5
    assert move_module(data, master["id"], -1) == "row_full"  # nothing left of slot 1
    assert master["slot"] == 1.0
    fsb["slot"] = 12.0
    assert move_module(data, fsb["id"], 1) == "row_full" and fsb["slot"] == 12.0
    assert move_module(data, "nope", 1) == "not_found"


@pytest.mark.parametrize("gateway", [BUS_DEVICES], indirect=True)
async def test_the_panel_moves_a_module(hass: HomeAssistant, gateway, hass_ws_client) -> None:  # noqa: F811
    installation = get_installation(hass)
    installation.set_cabinet({"name": "UV", "rows": [{"name": "R1", "te": 4}]})
    row = installation.data["cabinets"][0]["rows"][0]["id"]
    a, b = _by_type(installation.data, "FSR14-4x")
    installation.set_module({**a, "row": row, "slot": 1})
    installation.set_module({**b, "row": row, "slot": 2})
    client = await hass_ws_client(hass)
    await client.send_json(
        {"id": 1, "type": "enocean_eltako/installation/move", "module_id": a["id"], "direction": 1}
    )
    reply = await client.receive_json()
    assert reply["success"]
    slots = {m["id"]: m["slot"] for m in reply["result"]["installation"]["modules"] if m["row"]}
    assert slots == {a["id"]: 2.0, b["id"]: 1.0}
    await client.send_json(
        {"id": 2, "type": "enocean_eltako/installation/move", "module_id": b["id"], "direction": -1}
    )
    assert (await client.receive_json())["error"]["code"] == "row_full"


@pytest.mark.parametrize("gateway", [BUS_DEVICES], indirect=True)
async def test_the_panel_orders_the_cabinets(hass: HomeAssistant, gateway, hass_ws_client) -> None:  # noqa: F811
    installation = get_installation(hass)
    installation.set_cabinet({"name": "Garage", "rows": [{"name": "R1", "te": 12}]})
    installation.set_cabinet({"name": "Technikraum", "rows": [{"name": "R1", "te": 12}]})
    second = installation.data["cabinets"][1]["id"]
    client = await hass_ws_client(hass)
    move = {"type": "enocean_eltako/installation/move_cabinet", "cabinet_id": second}
    await client.send_json({"id": 1, **move, "direction": -1})
    reply = await client.receive_json()
    assert reply["success"]
    names = [c["name"] for c in reply["result"]["installation"]["cabinets"]]
    assert names == ["Technikraum", "Garage"]
    await client.send_json({"id": 2, **move, "direction": -1})
    assert (await client.receive_json())["error"]["code"] == "at_end"
    await client.send_json({"id": 3, **move, "cabinet_id": "nope", "direction": 1})
    assert (await client.receive_json())["error"]["code"] == "not_found"


def test_what_was_heard_is_compared_with_the_documentation() -> None:
    data, bus, master, supply, fud, fsb = _rail()  # FUD14 at address 1, FSB14 at 5
    fsb["channels"] = [
        {"n": 1, "entry_id": None, "device_key": None, "manual_id": None, "name": "Rollladen"}
        | {"function": "", "feedback_id": "", "unused": False}
    ]
    seen = {
        "seconds": 60,
        "base_id": "FF-9A-1C-80",
        "candidates": [],
        "answers": {"1": {"sender": "FF-9A-1C-81"}, "7": {"sender": "FF-9A-1C-87"}},
    }
    items = run_checks(data, {}, set(), {bus: seen})["buses"][bus]["items"]
    found = {i["code"]: i for i in items}
    assert found["heard_undocumented"]["targets"] == [{"type": "heard", "id": "7"}]
    assert found["heard_undocumented"]["args"]["assumed"] is True
    # the FSB14's channel did not answer within 60 s
    assert found["documented_silent"]["targets"] == [{"type": "channel", "id": f"{fsb['id']}:1"}]
    assert "base_id_candidate" not in found
    # a short session says nothing about silence; without a base ID a candidate is named
    short = {**seen, "seconds": 0, "base_id": None, "candidates": [["FF-9A-1C-80", 2]]}
    codes = {i["code"]: i for i in run_checks(data, {}, set(), {bus: short})["buses"][bus]["items"]}
    assert "documented_silent" not in codes
    assert codes["base_id_candidate"]["args"]["base_id"] == "FF-9A-1C-80"


@pytest.mark.parametrize("gateway", [BUS_DEVICES], indirect=True)
async def test_the_bus_is_read_by_listening_only(
    hass: HomeAssistant,
    gateway,  # noqa: F811
    hass_ws_client,
) -> None:
    entry, _server = gateway
    notes = entry.runtime_data.hub.notes[entry.entry_id]
    installation = get_installation(hass)
    bus = installation.data["buses"][0]["id"]
    installation.set_bus({**installation.data["buses"][0], "base_id": "FF-9A-1C-80"})
    # confirmation telegrams the FAM14 sent by radio earlier: addresses 1 and 2
    notes.remember_last("FF-9A-1C-81", entry.entry_id, 0xF6, b"\x70", 0x30, -60, 100.0)
    notes.remember_last("FF-9A-1C-82", entry.entry_id, 0xF6, b"\x50", 0x30, -61, 101.0)
    sent_before = len(entry.runtime_data.queue)
    client = await hass_ws_client(hass)
    await client.send_json(
        {"id": 1, "type": "enocean_eltako/installation/listen", "bus_id": bus, "seconds": 0}
    )
    assert (await client.receive_json())["success"] is False  # no opt-in: refused
    await client.send_json(
        {
            "id": 2,
            "type": "enocean_eltako/installation/listen",
            "bus_id": bus,
            "seconds": 0,
            "opt_in": True,
        }
    )
    assert (await client.receive_json())["success"]
    done = await client.receive_json()
    assert done["event"]["type"] == "done"
    seen = done["event"]["observed"][bus]
    assert sorted(seen["answers"]) == ["1", "2"]
    assert seen["answers"]["1"]["kind"] == "on" and seen["answers"]["2"]["kind"] == "off"
    codes = {i["code"] for i in done["event"]["checks"]["buses"][bus]["items"]}
    assert "heard_undocumented" in codes  # the FSR14-4x modules have no address yet
    assert len(entry.runtime_data.queue) == sent_before  # nothing was sent
    await client.send_json(
        {
            "id": 3,
            "type": "enocean_eltako/installation/listen",
            "bus_id": "nope",
            "seconds": 0,
            "opt_in": True,
        }
    )
    assert (await client.receive_json())["error"]["code"] == "not_found"


@pytest.mark.parametrize("gateway", [BUS_DEVICES], indirect=True)
async def test_listening_hears_live_telegrams_and_can_be_stopped(
    hass: HomeAssistant,
    gateway,  # noqa: F811
    hass_ws_client,
) -> None:
    from .test_devices import _push, _settle

    entry, server = gateway
    installation = get_installation(hass)
    bus = installation.data["buses"][0]
    installation.set_bus({**bus, "base_id": "FF-9A-1C-80"})
    listeners = len(entry.runtime_data.hub.dispatcher._listeners.get(None, ()))
    client = await hass_ws_client(hass)
    msg = {"type": "enocean_eltako/installation/listen", "bus_id": bus["id"], "opt_in": True}
    await client.send_json({"id": 1, **msg, "seconds": 1})
    assert (await client.receive_json())["success"]
    _push(server, 0x05, b"\x70", 0xFF9A1C83, 0x30)  # the FAM14 radios address 3: on
    await _settle(hass)
    progress = await client.receive_json()
    assert progress["event"]["type"] == "progress" and progress["event"]["left"] == 0
    done = await client.receive_json()
    assert done["event"]["observed"][bus["id"]]["answers"]["3"]["kind"] == "on"
    assert len(entry.runtime_data.hub.dispatcher._listeners.get(None, ())) == listeners
    # a long session stopped by the panel: its listener goes
    await client.send_json({"id": 2, **msg, "seconds": 120})
    assert (await client.receive_json())["success"]
    assert len(entry.runtime_data.hub.dispatcher._listeners.get(None, ())) == listeners + 1
    await client.send_json({"id": 3, "type": "unsubscribe_events", "subscription": 2})
    assert (await client.receive_json())["success"]
    await _settle(hass)
    assert len(entry.runtime_data.hub.dispatcher._listeners.get(None, ())) == listeners


def test_a_loaded_power_supply_wants_air_as_the_fam14_manual_says() -> None:
    data, bus, master, supply, fud, fsb = _rail()

    def codes():
        return {i["code"]: i for i in run_checks(data, {}, set())["buses"][bus]["items"]}

    load = supply_loads(data, data["buses"][0])["supplies"][0]["load"]
    assert load > 6  # FAM14 0.8 + FUD14 7 + FSB14 0.42
    found = codes()
    # above 4 W: half a TE on the FSNT14's left side; above 6 W: half a TE to the FAM14
    assert found["supply_air_left"]["targets"] == [
        {"type": "module", "id": supply["id"]},
        {"type": "module", "id": master["id"]},
    ]
    assert found["supply_air_left"]["args"] == {"load": load, "watts": 4.0}
    assert found["supply_air_fam14"]["args"]["watts"] == 6.0
    # a DS14 between FAM14 and FSNT14: half a TE of air, both rules met
    supply["spacer_before"], supply["slot"] = True, 3.5
    fud["slot"] = 4.5
    assert "supply_air_left" not in codes() and "supply_air_fam14" not in codes()
    # between 4 and 6 W only the left side counts
    supply["spacer_before"], supply["slot"], fud["slot"] = False, 3.0, 4.0
    fud["power"] = "4"
    assert "supply_air_left" in codes() and "supply_air_fam14" not in codes()
    fud["power"] = "2"  # below 4 W: no air needed
    assert "supply_air_left" not in codes()
    # the FSNT14 first in its row has no neighbour on its left
    fud["power"] = "7"
    master["row"], master["slot"] = "r2", 3.0
    assert "supply_air_left" not in codes() and "supply_air_fam14" not in codes()


@pytest.mark.parametrize("gateway", [BUS_DEVICES], indirect=True)
async def test_the_place_is_the_same_in_the_devices_tab_and_the_bus_tab(
    hass: HomeAssistant,
    gateway,  # noqa: F811
    hass_ws_client,
) -> None:
    entry, _server = gateway
    notes = entry.runtime_data.hub.notes[entry.entry_id]
    installation = get_installation(hass)
    installation.set_cabinet({"name": "UV", "rows": [{"name": "R1", "te": 12}]})
    row = installation.data["cabinets"][0]["rows"][0]["id"]
    module = _by_type(installation.data, "FSR14-4x")[0]
    key = module["channels"][0]["device_key"]
    client = await hass_ws_client(hass)

    async def fields(msg_id: int, location: str) -> None:
        await client.send_json(
            {
                "id": msg_id,
                "type": "enocean_eltako/set_fields",
                "entry_id": entry.entry_id,
                "items": [{"device": _key(entry, key), "values": {"location": location}}],
            }
        )
        assert (await client.receive_json())["result"]["saved"] == 1

    # the devices tab writes the place: the module goes there
    await fields(1, "UV · R1 · 4")
    placed = next(m for m in installation.data["modules"] if m["id"] == module["id"])
    assert (placed["row"], placed["slot"]) == (row, 4.0)
    # the bus tab moves the module: the devices tab follows
    installation.set_module({**placed, "slot": 6})
    assert notes.device(key)["location"] == "UV · R1 · 6"
    # cleared in the devices tab (✕): the module has no place any more
    await fields(2, "")
    placed = next(m for m in installation.data["modules"] if m["id"] == module["id"])
    assert placed["row"] is None and notes.device(key)["location"] == ""
    # a free text that is no place of a cabinet stays as text on both sides
    await fields(3, "Flur EG")
    placed = next(m for m in installation.data["modules"] if m["id"] == module["id"])
    assert placed["row"] is None and placed["legacy_location"] == "Flur EG"
    assert notes.device(key)["location"] == "Flur EG"
    # once at load (notes version 9): the notes take the module's place
    installation.set_module({**placed, "row": row, "slot": 2})
    notes.set_fields(key, {"location": "anderswo"})
    notes.places_synced = False
    assert installation.sync_places(entry, notes) == 1
    assert notes.device(key)["location"] == "UV · R1 · 2" and notes.places_synced
    assert installation.sync_places(entry, notes) == 0


def test_bus_ranges_need_a_master_a_base_id_and_a_radio_access() -> None:
    """Only a bus with its master and base ID written down names a range; wired access has none."""
    from custom_components.enocean_eltako.installation import Installation

    def bus(**values):
        return {
            "id": "b",
            "name": "FAM14",
            "master": "m1",
            "base_id": "FF-C2-4A-80",
            "access": [{"entry_id": "e1", "via": "radio"}],
            **values,
        }

    installation = object.__new__(Installation)
    installation.data = {"buses": [bus()]}
    (found,) = installation.bus_ranges("e1")
    assert found == {
        "bus": "b",
        "name": "FAM14",
        "base": "FF-C2-4A-80",
        "first": "FF-C2-4A-81",
        "last": "FF-C2-4A-FE",
    }
    for changed in (
        {"master": None},
        {"base_id": ""},
        {"access": [{"entry_id": "e1", "via": "wired"}]},
        {"access": [{"entry_id": "other", "via": "radio"}]},
    ):
        installation.data = {"buses": [bus(**changed)]}
        assert installation.bus_ranges("e1") == [], changed


def test_a_position_that_is_no_number_is_no_position() -> None:
    from custom_components.enocean_eltako.installation_data import _half

    assert _half("2.5") == 2.5 and _half(3) == 3
    for bad in ("nan", "inf", "-inf", float("nan"), "x", None, 1.3):
        assert _half(bad) is None


def test_a_long_place_text_is_cut_for_the_notes_copy(monkeypatch: pytest.MonkeyPatch) -> None:
    """The place (cabinet + row + slot) can be longer than the notes' field: the copy must still
    follow, not stay stale because set_fields refuses the whole change."""
    from types import SimpleNamespace

    from custom_components.enocean_eltako import installation
    from custom_components.enocean_eltako.notes import FIELDS

    long_place = "K" * 150
    blank = {"bus_address": "", "feedback_id": "", "bus_power": "", "location": ""}
    monkeypatch.setattr(
        installation,
        "channel_values",
        lambda d: {} if d is None else {("gw1", "k1"): {**blank, "location": long_place}},
    )
    monkeypatch.setattr(installation, "manual_values", lambda d: {})
    monkeypatch.setattr(installation, "supply_values", lambda d: {})
    written: list[dict] = []
    notes = SimpleNamespace(
        device=lambda key: dict(blank),
        set_fields=lambda key, v: written.append(v) or True,
        manual=[],
    )
    fake = SimpleNamespace(data={}, _notes=lambda entry_id: notes)
    installation.Installation._mirror(fake, None, delete_manual=True)
    assert written and written[0]["location"] == "K" * FIELDS["location"]


def _found(address, channels, model, *matches):
    return {"address": address, "channels": channels, "model": model, "matches": list(matches)}


def _match(n, key, **fields):
    return {"n": n, "entry_id": "gw1", "device_key": key, **fields}


def _bus_data(*modules):
    return normalize(
        {
            "buses": [{"id": "b1", "access": []}],
            "modules": [{"bus": "b1", **m} for m in modules],
        }
    )


def test_what_was_read_is_documented_with_the_devices_at_its_addresses() -> None:
    from custom_components.enocean_eltako.installation_data import document_inventory

    data = _bus_data({"id": "m1", "type": "FSB14", "first_address": 9})
    result = document_inventory(
        data,
        "b1",
        [
            _found(1, 4, "FSR14-4x", _match(1, "a", location="Keller"), _match(3, "c")),
            _found(9, 2, "FSB14"),  # documented already
            _found(126, 2, "FSB14"),  # beyond the last address: cannot be documented
            _found(20, 1, ""),
        ],
    )
    assert result == {
        "added": 2,
        "completed": 0,
        "documented": 1,
        "skipped": [{"address": 126, "reason": "invalid"}],
    }
    four = next(m for m in data["modules"] if m["first_address"] == 1)
    assert four["type"] == "FSR14-4x"
    assert [(c["n"], c["device_key"]) for c in four["channels"]] == [
        (1, "a"),
        (2, None),
        (3, "c"),
        (4, None),
    ]
    assert four["legacy_location"] == "Keller"  # the one place written down
    assert next(m for m in data["modules"] if m["first_address"] == 20)["type"] == ""


def test_modules_that_hold_the_devices_get_the_address_and_are_joined() -> None:
    from custom_components.enocean_eltako.installation_data import document_inventory

    def channel(n, key, **fields):
        return {"n": n, "entry_id": "gw1", "device_key": key, **fields}

    data = _bus_data(
        {"id": "m1", "channels": [channel(1, "b", feedback_id="00000002")]},
        {"id": "m2", "note": "keep me", "channels": [channel(1, "a", name="Diele")]},
    )
    found = [_found(1, 4, "FSR14-4x", _match(1, "a"), _match(2, "b"))]
    assert document_inventory(data, "b1", found)["completed"] == 1
    (module,) = data["modules"]
    assert (module["id"], module["note"], module["first_address"]) == ("m2", "keep me", 1)
    assert module["channels"][0]["name"] == "Diele"
    assert module["channels"][1]["feedback_id"] == "00000002"


def _linked(mid, *keys, **fields):
    channels = [{"n": i, "entry_id": "gw1", "device_key": k} for i, k in enumerate(keys, 1)]
    return {"id": mid, "channels": channels, **fields}


@pytest.mark.parametrize(
    ("reason", "modules", "places"),
    [
        ("entries", [_linked("m1", "a", note="x"), _linked("m2", "b", note="y")], {}),
        ("entries", [_linked("m1", "a", type="FSB14"), _linked("m2", "b", type="FUD14")], {}),
        (
            "places",
            [
                _linked("m1", "a", legacy_location="EG links"),
                _linked("m2", "b", legacy_location="OG"),
            ],
            {},
        ),
        ("places", [_linked("m1", "a", legacy_location="EG links")], {"b": "OG"}),
        ("places", [], {"a": "EG", "b": "OG"}),  # no module yet
        # a channel only written down, which renumbering would lose
        (
            "channels",
            [{"id": "m1", "channels": [*_linked("", "a")["channels"], {"n": 2, "name": "x"}]}],
            {},
        ),
        ("channels", [_linked("m1", "a", "z")], {}),  # a device that is not at these addresses
        ("address", [_linked("m1", "a", first_address=60)], {}),
    ],
)
def test_nothing_written_down_is_lost(reason, modules, places) -> None:
    from custom_components.enocean_eltako.installation_data import document_inventory

    data = _bus_data(*modules)
    before = repr(data)
    matches = [_match(n, key, location=places.get(key, "")) for n, key in ((1, "a"), (2, "b"))]
    result = document_inventory(data, "b1", [_found(1, 4, "FSR14-4x", *matches)])
    # without a module nothing is at stake: added without a place, the notes keep theirs
    if not modules:
        assert result["added"] == 1 and data["modules"][0]["legacy_location"] == ""
        return
    assert result["skipped"] == [{"address": 1, "reason": reason}]
    assert repr(data) == before


def test_one_place_reaches_the_joined_module() -> None:
    from custom_components.enocean_eltako.installation_data import document_inventory

    data = _bus_data(_linked("m1", "a", note="x"), _linked("m2", "b", legacy_location="Keller"))
    found = [_found(1, 2, "FSR14-2x", _match(1, "a"), _match(2, "b"))]
    assert document_inventory(data, "b1", found)["completed"] == 1
    assert [(m["id"], m["legacy_location"]) for m in data["modules"]] == [("m1", "Keller")]


def test_an_address_is_taken_once_and_a_device_on_another_bus_stops_everything() -> None:
    from custom_components.enocean_eltako.installation_data import document_inventory

    data = _bus_data()
    read = [_found(40, 1, "FTS14KS")]  # a type that takes no address of its own
    assert document_inventory(data, "b1", read)["added"] == 1
    assert document_inventory(data, "b1", read)["documented"] == 1
    assert len(data["modules"]) == 1

    data = normalize(
        {
            "buses": [{"id": "radio"}, {"id": "b1"}],
            "modules": [{"bus": "radio", **_linked("m1", "a")}],
        }
    )
    before = repr(data)
    found = [_found(5, 1, "FUD14", _match(1, "a")), _found(6, 1, "FUD14", _match(1, "x"))]
    assert document_inventory(data, "b1", found)["other_bus"] == "radio"
    assert repr(data) == before


@pytest.mark.parametrize(
    ("entry_id", "wired", "held"),
    [
        ("here_radio", False, True),
        ("here_wired", True, True),
        ("both_buses", False, True),
        ("undocumented_radio", False, True),
        ("undocumented_wired", True, False),
        ("elsewhere_radio", False, False),
        ("elsewhere_wired", True, False),
    ],
)
def test_only_the_gateways_of_the_read_bus_hold_their_commands_back(
    entry_id: str, wired: bool, held: bool
) -> None:
    def bus(bus_id: str, *entries: str) -> dict:
        return {"id": bus_id, "access": [{"entry_id": e, "via": "radio"} for e in entries]}

    data = {
        "buses": [
            bus("read", "here_radio", "here_wired", "both_buses"),
            bus("other", "both_buses", "elsewhere_radio", "elsewhere_wired"),
        ]
    }
    assert held_while_read(data, "read", entry_id, wired) is held


def test_taught_in_senders_go_with_the_address_they_were_read_at() -> None:
    module = blank_module("b", type="FSR14-4x", first_address=1)
    read = {
        "senders": [{"id": "00-00-00-11", "key": 5, "function": 3, "channels": 1}],
        "senders_complete": True,
    }
    assert set_taught(module, read, "2026-12-21")
    assert module["taught"] == read["senders"]
    _set_address(module, 1, "1")
    assert module["taught"]
    _set_address(module, 1, "20")
    assert (module["first_address"], module["taught"], module["taught_date"]) == (20, [], "")


async def test_a_missing_bridge_is_stored_and_a_store_of_version_4_has_none(
    hass: HomeAssistant,
) -> None:
    """Version 5: a module says that no bridge leads to the next one."""
    old = {"modules": [{"id": "a", "separator_after": True}, {"id": "b"}]}
    store = _InstallationStore(hass, STORAGE_VERSION, "enocean_eltako.installation_test")
    migrated = await store._async_migrate_func(4, 1, old)
    assert STORAGE_VERSION == 7
    assert [m["open_after"] for m in migrated["modules"]] == [False, False]
    assert migrated["modules"][0]["separator_after"] is True
    kept = normalize(
        {
            "modules": [
                {"id": "a", "open_after": True},
                {"id": "b", "open_after": 1, "separator_after": True},
            ]
        }
    )["modules"]
    assert kept[0]["open_after"] is True
    assert kept[1]["open_after"] is False  # a separator bridge is a bridge
