"""Helpers of the connection health check."""

from custom_components.enocean_eltako.health import _names_path


def test_a_port_is_matched_exactly_not_as_a_part_of_another() -> None:
    assert _names_path({"device": {"path": "/dev/ttyUSB1"}}, "/dev/ttyUSB1")
    assert _names_path({"ports": ["/dev/ttyACM0", "/dev/ttyUSB1"]}, "/dev/ttyUSB1")
    assert not _names_path({"device": {"path": "/dev/ttyUSB10"}}, "/dev/ttyUSB1")
    assert not _names_path({"usb": "/dev/ttyUSB1-old", "n": 1}, "/dev/ttyUSB1")
