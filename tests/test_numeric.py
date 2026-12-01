"""Numbers read from the state of another entity."""

import pytest

from custom_components.enocean_eltako.numeric import finite_float
from custom_components.enocean_eltako.thermostat import _float


@pytest.mark.parametrize("text", ["21.5", "-3", " 7 ", 4, 2.5])
def test_a_plain_number_is_read(text) -> None:
    assert finite_float(text) is not None


@pytest.mark.parametrize("text", ["nan", "NaN", "inf", "-inf", "infinity", "", "abc", None, [1]])
def test_no_number_or_no_finite_one_is_none(text) -> None:
    assert finite_float(text) is None


def test_the_thermostat_takes_nan_for_no_reading() -> None:
    """A "nan" room temperature compares false to everything: the relay would keep its state."""
    assert _float("nan") is None
    assert _float("unavailable") is None
    assert _float("20.5") == 20.5
