"""Every catalog profile has test telegrams (E12) and the device docs match the catalog."""

import json
import subprocess
import sys
from pathlib import Path

import pytest

from custom_components.enocean_eltako.catalog import (
    CATALOG,
    CATEGORIES,
    EEP_TO_MODEL,
    FEATURED_OPTIONS,
    GROUP_VIRTUAL,
    GROUPS,
    categories_of,
)
from custom_components.enocean_eltako.protocol.eep import EEPRef
from custom_components.enocean_eltako.protocol.eep.codecs import decode_telegram
from custom_components.enocean_eltako.protocol.eep.teach_in import MANUFACTURER_ELTAKO, TeachIn4BS
from custom_components.enocean_eltako.protocol.telegram import RadioTelegram, Rorg
from custom_components.enocean_eltako.subentry_flow import candidates

ID = 0x05000001

# one known-good telegram per receive profile: (RORG, data, status)
SAMPLES: dict[str, tuple[int, str, int]] = {
    "M5-38-08:eltako": (Rorg.RPS, "70", 0x30),
    "A5-38-08:eltako": (Rorg.BS4, "02320009", 0),
    "G5-3F-7F:eltako": (Rorg.RPS, "70", 0x30),
    "D2-01-09:std": (0xD2, "0460E4", 0),
    "D2-01-00:std": (0xD2, "040164", 0),  # status: channel 1 at 100 %
    "D2-01-08:std": (0xD2, "040164", 0),  # same layout, PEHA FU-EBIM
    "D2-05-00:std": (0xD2, "1E7F0004", 0),  # position reply: 30 % closed
    "A5-12-01:std": (Rorg.BS4, "00100009", 0),
    "A5-12-01:eltako": (Rorg.BS4, "00100009", 0),
    "A5-12-02:eltako": (Rorg.BS4, "00303909", 0),
    "A5-12-03:eltako": (Rorg.BS4, "00000F0D", 0),
    "F6-10-00:std": (Rorg.RPS, "F0", 0x20),
    "D5-00-01:std": (Rorg.BS1, "09", 0),
    "F6-02-01:std": (Rorg.RPS, "70", 0x30),
    "A5-04-02:std": (Rorg.BS4, "007D7D08", 0),
    "A5-04-02:eltako": (Rorg.BS4, "80B14A08", 0),
    "A5-06-01:eltako": (Rorg.BS4, "3C00000F", 0),  # twilight 60 lx
    "A5-06-02:eltako": (Rorg.BS4, "64FF000F", 0),  # 2.0 V, 1020 lx
    "A5-08-01:eltako": (Rorg.BS4, "00800009", 0),
    "A5-08-01:std": (Rorg.BS4, "00800009", 0),
    "A5-09-04:std": (Rorg.BS4, "40606008", 0),
    "A5-09-05:std": (Rorg.BS4, "01F40209", 0),  # 500 x0.1 ppb
    "A5-09-0C:std": (Rorg.BS4, "01F40109", 0),
    "A5-30-01:std": (Rorg.BS4, "00C8FF08", 0),
    "A5-30-03:std": (Rorg.BS4, "00800F08", 0),
    "D2-14-40:std": (0xD2, "5A5A5A5A5A5A5A5A5A", 0),
    "D2-14-41:std": (0xD2, "5A5A5A5A5A5A5A5A5A", 0),
    "M5-10-06:eltako": (Rorg.RPS, "70", 0x30),
    "A5-10-06:eltako": (Rorg.BS4, "007F8009", 0),
    "A5-13-01:eltako": (Rorg.BS4, "80808C1A", 0),
}


def _catalog_refs() -> set[str]:
    refs = set()
    for model in CATALOG.values():
        if model.receive:
            refs.add(str(model.receive))
        refs.update(str(r) for r in model.receive_extra)
    return refs


def test_every_catalog_profile_has_a_sample() -> None:
    assert _catalog_refs() <= set(SAMPLES), _catalog_refs() - set(SAMPLES)


@pytest.mark.parametrize("ref", sorted(SAMPLES))
def test_sample_decodes(ref: str) -> None:
    rorg, data, status = SAMPLES[ref]
    telegram = RadioTelegram(rorg, bytes.fromhex(data), ID, status)
    assert decode_telegram(EEPRef.parse(ref), telegram)


def test_device_docs_up_to_date() -> None:
    root = Path(__file__).resolve().parents[1]
    result = subprocess.run(
        [sys.executable, "scripts/gen_device_docs.py", "--check"],
        cwd=root,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stdout


COMPONENT = Path(__file__).resolve().parents[1] / "custom_components/enocean_eltako"


@pytest.mark.parametrize("name", ["strings.json", "translations/en.json", "translations/de.json"])
def test_flow_texts_cover_the_catalog(name: str) -> None:
    """Every kind, category menu entry and EEP choice has a label in every language."""
    data = json.loads((COMPONENT / name).read_text(encoding="utf-8"))
    assert set(data["selector"]["device_model"]["options"]) == set(CATALOG)
    assert set(data["selector"]["eep"]["options"]) == set(FEATURED_OPTIONS)
    steps = data["config_subentries"]["device"]["step"]
    for group in GROUPS:
        expected = {f"{group}_{c}" for c in categories_of(group)}
        assert set(steps[group]["menu_options"]) == expected | {"user"}  # + back
        assert set(steps[group]["menu_option_descriptions"]) == expected
    kinds = {f"model_{m}" for m in CATALOG}
    assert set(steps["kind"]["menu_options"]) == kinds | set(GROUPS) | {"user"}  # + back


def test_catalog_entries_have_a_place_in_the_menus() -> None:
    for model in CATALOG.values():
        assert model.group in (*GROUPS, GROUP_VIRTUAL) and model.category in CATEGORIES, model.id
        assert model.base is None or model.base in CATALOG, model.id
    assert all(m in CATALOG for m in EEP_TO_MODEL.values())


def test_candidates_from_a_heard_telegram() -> None:
    assert candidates(Rorg.BS1, None) == ["contact", "enocean_contact"]
    # Eltako teach-in: Eltako entries first; other manufacturers: theirs first
    eltako = TeachIn4BS(0x12, 0x01, MANUFACTURER_ELTAKO)
    assert candidates(Rorg.BS4, eltako) == ["meter", "psc"]
    assert candidates(Rorg.BS4, TeachIn4BS(0x12, 0x01, 0x046)) == ["psc", "meter"]
    assert candidates(Rorg.BS4, TeachIn4BS(0x38, 0x08, MANUFACTURER_ELTAKO)) == ["dimmer"]


def test_psc_can_be_commanded_by_a_rocker() -> None:
    """A PSC taught in as a wall switch is switched by a rocker press, alone."""
    model = CATALOG["psc"]
    assert [s.id for s in model.senders] == ["controller", "rocker"]
    assert model.any_sender


def test_psc_rocker_default_buttons() -> None:
    """The plug is switched on by AI (0x10) and off by A0 (0x30); Eltako actuators keep A0 / AI."""
    assert CATALOG["psc"].rocker_buttons == ("a1", "a0")
    assert CATALOG["switch"].rocker_buttons == ("a0", "a1")


def test_generic_meter_reading_is_one_sensor_per_unit() -> None:
    """A5-12-01 sends kWh or W in the same field (by DT): one sensor each, never mixed."""
    from homeassistant.components.sensor import SensorDeviceClass, SensorStateClass

    from custom_components.enocean_eltako.protocol.eep.model import decode
    from custom_components.enocean_eltako.protocol.eep.std.profiles import PROFILES
    from custom_components.enocean_eltako.sensor import generic_descriptions

    by_key = {d.key: d for d in generic_descriptions("A5-12-01")}
    energy, power = by_key["eep_mr"], by_key["eep_mr_w"]
    assert energy.native_unit_of_measurement == "kWh"
    assert energy.device_class is SensorDeviceClass.ENERGY
    assert energy.state_class is SensorStateClass.TOTAL_INCREASING
    assert power.native_unit_of_measurement == "W"
    assert power.device_class is SensorDeviceClass.POWER
    cumulative = decode(PROFILES["A5-12-01"], bytes.fromhex("0003E809"))  # DT 0: 100.0 kWh
    current = decode(PROFILES["A5-12-01"], bytes.fromhex("00006A0C"))  # DT 1: 106.0 W
    assert energy.value_fn(cumulative) == pytest.approx(100.0)
    assert energy.value_fn(current) is None
    assert power.value_fn(current) == pytest.approx(106.0)
    assert power.value_fn(cumulative) is None


def test_generic_sensor_keys_are_unique() -> None:
    """Shortcuts that differ only in case (D2-34-10 temperature / Temperature) must not share
    a key: the second sensor would get the same unique ID."""
    from custom_components.enocean_eltako.catalog import generic_entries
    from custom_components.enocean_eltako.protocol.eep.std.profiles import PROFILES

    for eep in PROFILES:
        keys = [key for key, _field, _cond in generic_entries(eep)]
        assert len(keys) == len(set(keys)), eep
    keys = [key for key, _f, _c in generic_entries("D2-34-10")]
    assert "eep_temperature" in keys and "eep_temperature_2" in keys


_INTEGRATION = (
    __import__("pathlib").Path(__file__).parent.parent / "custom_components" / "enocean_eltako"
)


def test_every_sender_id_sensor_has_a_name_and_an_icon() -> None:
    """A virtual device's sender ID sensor takes its name from sender_id_<profile>: a profile
    without an entry gets a nameless sensor that looks like the device's main entity."""
    strings = json.loads((_INTEGRATION / "strings.json").read_text(encoding="utf-8"))
    icons = json.loads((_INTEGRATION / "icons.json").read_text(encoding="utf-8"))
    names = strings["entity"]["sensor"]
    glyphs = icons["entity"]["sensor"]
    for model in CATALOG.values():
        for profile in model.senders:
            key = f"sender_id_{profile.id}"
            assert key in names, key
            assert key in glyphs, key
