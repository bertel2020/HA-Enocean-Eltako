"""Eltako variants and the codec registry (own fixtures from the Eltako telegram docs)."""

import pytest

from custom_components.enocean_eltako.protocol.eep import EEPRef
from custom_components.enocean_eltako.protocol.eep.codecs import decode_telegram
from custom_components.enocean_eltako.protocol.eep.eltako import shutter, switching
from custom_components.enocean_eltako.protocol.eep.teach_in import (
    decode_teach_in_4bs,
    encode_teach_in_4bs,
)
from custom_components.enocean_eltako.protocol.telegram import RadioTelegram, Rorg

ID = 0x0510A2B3


def tg(rorg: int, data: str, status: int = 0) -> RadioTelegram:
    return RadioTelegram(rorg, bytes.fromhex(data), ID, status)


def test_teach_in_telegrams() -> None:
    assert encode_teach_in_4bs("A5-38-08").hex().upper() == "E0400D80"
    assert encode_teach_in_4bs("A5-3F-7F").hex().upper() == "FFF80D80"
    teach = decode_teach_in_4bs(bytes.fromhex("20080D85"))
    assert teach.eep == "A5-08-01" and teach.manufacturer == 0x00D
    assert decode_teach_in_4bs(bytes.fromhex("0000FF08")) is None  # data telegram


@pytest.mark.parametrize(
    ("data", "on", "channel"),
    [("70", True, 1), ("50", False, 1), ("30", True, 2), ("10", False, 2)],
)
def test_m5_38_08(data: str, on: bool, channel: int) -> None:
    values = decode_telegram(EEPRef("M5-38-08", "eltako"), tg(Rorg.RPS, data, 0x30))
    assert values == {"on": on, "channel": channel}


def test_switch_and_dim_commands() -> None:
    assert switching.encode_switch(True).hex() == "01000009"
    assert switching.encode_switch(False, lock=True).hex() == "0100000c"
    assert switching.encode_dim(55, speed=1).hex() == "02370109"
    status = decode_telegram(EEPRef("A5-38-08", "eltako"), tg(Rorg.BS4, "02320009"))
    assert status == {"on": True, "brightness": 50}


def test_shutter_status_and_command() -> None:
    ref = EEPRef("G5-3F-7F", "eltako")
    assert decode_telegram(ref, tg(Rorg.RPS, "70", 0x30)) == {"state": "open"}
    assert decode_telegram(ref, tg(Rorg.RPS, "02", 0x30)) == {"state": "closing"}
    assert decode_telegram(ref, tg(Rorg.BS4, "00960 20A".replace(" ", ""))) == {
        "driven_time": 15.0,
        "direction": "down",
    }
    assert shutter.encode_command(shutter.UP, 25).hex() == "00190108"
    # whole seconds unless the 100 ms form is chosen (not every firmware knows it)
    assert shutter.encode_command(shutter.DOWN, 2.5).hex() == "00030208"
    assert shutter.encode_command(shutter.DOWN, 0.2).hex() == "00010208"  # at least 1 s
    assert shutter.encode_command(shutter.UP, 300).hex() == "00ff0108"  # at most 255 s
    assert shutter.encode_command(shutter.DOWN, 2.5, tenths=True).hex() == "0019020a"
    assert shutter.encode_command(shutter.UP, 25, tenths=True).hex() == "00190108"
    assert shutter.encode_command(shutter.STOP).hex() == "00000008"


def test_eltako_fbh_drops_temperature_and_occupancy() -> None:
    values = decode_telegram(EEPRef("A5-08-01", "eltako"), tg(Rorg.BS4, "00800009"))
    assert set(values) == {"SVC", "ILL", "PIRS"}
    assert values["PIRS"] == 0
    std = decode_telegram(EEPRef("A5-08-01", "std"), tg(Rorg.BS4, "00800009"))
    assert "TMP" in std


def test_eltako_fbh_illuminance_reaches_2048_lx() -> None:
    """The Eltako sensors measure up to 2000 lx: DB2 = 0xFF is 2048 lx, not the official 510."""
    ref = EEPRef("A5-08-01", "eltako")
    assert decode_telegram(ref, tg(Rorg.BS4, "00FF0009"))["ILL"] == pytest.approx(2048.0)
    assert decode_telegram(ref, tg(Rorg.BS4, "00800009"))["ILL"] == pytest.approx(1029.0, abs=1)
    assert decode_telegram(ref, tg(Rorg.BS4, "00000009"))["ILL"] == 0
    # the standard profile (Thermokon SR-MDS) keeps its official 0...510 lx
    std = decode_telegram(EEPRef("A5-08-01", "std"), tg(Rorg.BS4, "00FF0009"))
    assert std["ILL"] == pytest.approx(510.0)


def test_eltako_solar_sensor_adds_the_supply_voltage() -> None:
    values = decode_telegram(EEPRef("A5-04-02", "eltako"), tg(Rorg.BS4, "80B14A08"))
    assert values["supply_voltage"] == pytest.approx(3.2)  # DB3 x 0.025 V
    assert values["HUM"] == pytest.approx(70.8, abs=0.1) and values["TMP"] == pytest.approx(
        3.7, abs=0.1
    )
    assert "LRNB" not in values
    # no voltage in DB3: none reported; a teach-in telegram is not data
    assert (
        decode_telegram(EEPRef("A5-04-02", "eltako"), tg(Rorg.BS4, "00B14A08"))["supply_voltage"]
        is None
    )
    assert decode_telegram(EEPRef("A5-04-02", "eltako"), tg(Rorg.BS4, "80B14A00")) is None
    std = decode_telegram(EEPRef("A5-04-02", "std"), tg(Rorg.BS4, "80B14A08"))
    assert "supply_voltage" not in std


def test_eltako_solar_sensor_real_capture() -> None:
    # FAFT60 capture: 0x7F x 0.025 V = 3.175 V (0.02 V/step would give 2.5 V, below its range)
    values = decode_telegram(EEPRef("A5-04-02", "eltako"), tg(Rorg.BS4, "7FB3490F"))
    assert values["supply_voltage"] == pytest.approx(3.175)
    assert values["HUM"] == pytest.approx(71.6) and values["TMP"] == pytest.approx(3.36)


def test_room_controller() -> None:
    values = decode_telegram(EEPRef("A5-10-06", "eltako"), tg(Rorg.BS4, "137F8009"))
    assert values["night_setback"] == 3
    assert values["setpoint"] == pytest.approx(19.9, abs=0.1)
    assert values["temperature"] == pytest.approx(19.9, abs=0.2)


def test_meter_drops_serial_number_telegrams() -> None:
    ref = EEPRef("A5-12-01", "eltako")
    assert decode_telegram(ref, tg(Rorg.BS4, "1234568F")) is None
    assert decode_telegram(ref, tg(Rorg.BS4, "00100009"))["MR"] == pytest.approx(409.6)


def test_weather_station_two_telegrams() -> None:
    ref = EEPRef("A5-13-01", "eltako")
    first = decode_telegram(ref, tg(Rorg.BS4, "80808C1A"))
    assert first["RAN"] == 1 and "TMP" in first and "WND" in first
    second = decode_telegram(ref, tg(Rorg.BS4, "10203028"))
    assert set(second) >= {"SNW", "SNS", "SNE"}


def test_std_skips_teach_in_and_contact() -> None:
    assert decode_telegram(EEPRef("A5-04-02", "std"), tg(Rorg.BS4, "10100080")) is None
    contact = EEPRef("D5-00-01", "std")
    assert decode_telegram(contact, tg(Rorg.BS1, "09"))["CO"] == 1
    assert decode_telegram(contact, tg(Rorg.BS1, "08"))["CO"] == 0
    assert decode_telegram(contact, tg(Rorg.BS4, "00000009")) is None  # wrong RORG


def test_eltako_brightness_layouts() -> None:
    """FAH65S/FIH65S (A5-06-01) and FHD65SB (A5-06-02), per Eltako's radio telegram list."""
    fah = EEPRef("A5-06-01", "eltako")
    assert decode_telegram(fah, tg(Rorg.BS4, "3C00000F")) == {"illuminance": 60.0}
    assert decode_telegram(fah, tg(Rorg.BS4, "64FF000F")) == {"illuminance": 30000}
    assert decode_telegram(fah, tg(Rorg.BS4, "64FF0007")) is None  # teach-in telegram
    fhd = EEPRef("A5-06-02", "eltako")
    assert decode_telegram(fhd, tg(Rorg.BS4, "FFFF000F")) == {
        "supply_voltage": 5.1,
        "illuminance": 1020.0,
    }


def test_teach_in_bit_named_lrnbit_is_no_reading() -> None:
    """A5-04-04 calls the teach-in bit LrnBit: a teach-in telegram carries no humidity."""
    ref = EEPRef("A5-04-04", "std")
    assert decode_telegram(ref, tg(Rorg.BS4, "10200D80")) is None
    values = decode_telegram(ref, tg(Rorg.BS4, "10200D88"))
    assert values is not None and "humidity" in values
