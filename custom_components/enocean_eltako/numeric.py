"""Numbers read from the state of another entity."""

from __future__ import annotations

import math


def finite_float(value: object) -> float | None:
    """The value as a number, None when it is none or not a finite one.

    "nan", "inf" and "-inf" are valid floats, but no temperature or brightness: a comparison with
    them is always false (a thermostat would keep its relay as it is for good) and round() of
    them raises.
    """
    try:
        number = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None
