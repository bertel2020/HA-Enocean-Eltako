"""Table-driven EEP model (own fixtures, independent of the official containers)."""

import pytest

from custom_components.enocean_eltako.protocol.eep import EEPRef
from custom_components.enocean_eltako.protocol.eep.model import decode, encode, get_bits, unit_of
from custom_components.enocean_eltako.protocol.eep.std.profiles import PROFILES


def test_eepref_roundtrip() -> None:
    ref = EEPRef.parse("a5-08-01:eltako")
    assert ref == EEPRef("A5-08-01", "eltako")
    assert str(ref) == "A5-08-01:eltako"
    with pytest.raises(ValueError):
        EEPRef.parse("A5-08-01")


def test_get_bits_msb_first() -> None:
    data = bytes.fromhex("80000008")
    assert get_bits(data, 0, 1) == 1
    assert get_bits(data, 28, 1) == 1


def test_rocker_case_depends_on_status() -> None:
    profile = PROFILES["F6-02-01"]
    pressed = decode(profile, b"\x70", status=0x30)  # T21=1, NU=1: rocker B0 pressed
    assert pressed["R1"] == 3 and pressed["EB"] == 1
    released = decode(profile, b"\x00", status=0x20)  # T21=1, NU=0
    assert released["EB"] == 0


def test_window_handle() -> None:
    profile = PROFILES["F6-10-00"]
    assert decode(profile, b"\xf0", status=0x20)  # handle down (closed)


def test_meter_unit_follows_data_type() -> None:
    profile = PROFILES["A5-12-01"]
    cumulative = bytes.fromhex("00100009")  # DT=0, DIV=1
    current = bytes.fromhex("0003E80C")  # 1000 W, DT=1, DIV=0
    assert decode(profile, cumulative)["MR"] == pytest.approx(409.6)
    assert unit_of(profile, cumulative, "MR") == "kWh"
    assert decode(profile, current)["MR"] == 1000
    assert unit_of(profile, current, "MR") == "W"


def test_encode_dim_command_standard() -> None:
    profile = PROFILES["A5-38-08"]
    case = next(
        i for i, c in enumerate(profile.cases) if c.conditions and c.conditions[0].value == 2
    )
    data = encode(profile, {"EDIM": 50, "RMP": 0, "LRNB": 1, "SW": 1}, case_index=case)
    assert data == bytes([0x02, 0x80, 0x00, 0x09])
    assert decode(profile, data)["EDIM"] == pytest.approx(50.2, abs=0.3)


@pytest.mark.parametrize("closed", [2, 3, 18, 19, 34, 35, 50, 51, 66, 67, 82, 83, 98, 99])
def test_vld_reply_is_not_taken_for_a_shorter_command(closed: int) -> None:
    """The low nibble of POS equals the CMD of a 1-byte command: the length decides."""
    values = decode(PROFILES["D2-05-00"], bytes([closed, 0, 0, 0x04]))
    assert values["CMD"] == 4 and values["POS"] == closed
    assert decode(PROFILES["D2-05-00"], bytes([0x02]))["CMD"] == 2  # a real stop still is one


def test_vld_status_and_control_cases_are_told_apart() -> None:
    """D2-20-00 names its message type MT, D2-01-00 its extended command ECID: no command field
    called CMD, yet each telegram must pick its own case."""
    fan = PROFILES["D2-20-00"]
    assert "HT" in decode(fan, bytes([0x10, 0, 0x32, 0]))  # control message (MT = 0)
    status = decode(fan, bytes([0x11, 0, 0x32, 0]))  # status message (MT = 1)
    assert "HUM" in status and "HT" not in status
    switch = PROFILES["D2-01-00"]
    assert "MAXV" in decode(switch, bytes.fromhex("0F001E0000"))  # extended command 0
    assert "MAXV" not in decode(switch, bytes.fromhex("0F011E"))  # extended command 1


def test_a_shortcut_is_unique_within_a_case() -> None:
    """Values are keyed by shortcut: a repeated one would overwrite the field before it."""
    for eep, profile in PROFILES.items():
        for n, case in enumerate(profile.cases):
            names = [f.shortcut for f in case.fields]
            assert len(names) == len(set(names)), f"{eep} case {n}"


def test_a_split_field_is_scaled_over_both_parts() -> None:
    """A5-13-06 latitude: 4 bits in byte 0, 8 in byte 1, range 0...4095 = -90...90."""
    values = decode(PROFILES["A5-13-06"], bytes.fromhex("8FF00008"))
    assert values["LAT"] == pytest.approx(-90 + 0x8F0 * 180 / 4095)
    data = encode(PROFILES["A5-13-06"], {"LAT": values["LAT"]})
    assert decode(PROFILES["A5-13-06"], data)["LAT"] == pytest.approx(values["LAT"])


def test_a_prose_scale_follows_the_selector_field() -> None:
    """A5-20-04 FTS: feed temperature 20...80 °C (TS = 0) or set point 10...30 °C (TS = 1)."""
    profile = PROFILES["A5-20-04"]
    assert decode(profile, bytes.fromhex("007F0008"))["FTS"] == pytest.approx(20 + 127 * 60 / 255)
    assert decode(profile, bytes.fromhex("00FF0008"))["FTS"] == pytest.approx(80.0)
    assert decode(profile, bytes.fromhex("00FF000A"))["FTS"] == pytest.approx(30.0)  # TS = 1
    assert decode(profile, bytes.fromhex("00000008"))["FTS"] == pytest.approx(20.0)
    assert decode(profile, bytes.fromhex("0000000A"))["FTS"] == pytest.approx(10.0)
