"""Which actuators can be written to, and which row of their memory a new sender goes into.

A row of the ID table is: sender ID (4 bytes), key, function, channel mask, 0. Only types and
versions whose layout and function bytes were seen in entries written by PCT14 are listed. This
module only plans; it sends nothing.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass

ROW_SIZE = 8
_EMPTY = bytes(ROW_SIZE)


@dataclass(frozen=True)
class Function:
    """What an actuator does with a sender."""

    id: str  # "rocker" | "central" | "window" | "controller" | "dim"
    number: int  # as PCT14 numbers it
    keys: tuple[int, ...]  # 5 left rocker, 6 right rocker; 0 = no button
    all_channels: bool = False  # one row for all channels of the device


@dataclass(frozen=True)
class Layout:
    """Where the ID table of one type and version lies."""

    scan_from: int  # first row that may hold a sender (duplicate check)
    write_from: int  # first row of function group 2
    memory_rows: int  # the last row
    channels: int
    functions: tuple[Function, ...]


@dataclass(frozen=True)
class Plan:
    writes: tuple[tuple[int, bytes], ...]  # (row, the eight bytes)
    # by channel bit mask (all channels at once for an all_channels function):
    # "write" | "present" | "conflict" | "full"
    channels: Mapping[int, str]


_ROCKER = Function("rocker", 2, (5, 6))
_CENTRAL = Function("central", 12, (5, 6), all_channels=True)
_WINDOW = Function("window", 25, (0,))
_CONTROLLER = Function("controller", 31, (0,))
_DIM = Function("dim", 32, (0,))

_FSB = (_ROCKER, _CENTRAL, _WINDOW, _CONTROLLER)

# (type code, version byte) -> layout; the channels are also the addresses the device takes
_LAYOUTS: dict[tuple[int, int], Layout] = {
    (0x06, 0x21): Layout(8, 9, 127, 2, _FSB),  # FSB14 V2.1
    (0x06, 0x32): Layout(8, 9, 127, 2, _FSB),  # FSB14 V3.2
    (0x06, 0x52): Layout(16, 17, 135, 2, _FSB),  # FSB14 V5.2
    (0x01, 0x11): Layout(8, 12, 127, 4, (_ROCKER,)),  # FSR14-4x
    (0x01, 0x61): Layout(8, 12, 127, 4, (_ROCKER,)),
    (0x02, 0x11): Layout(8, 12, 127, 2, (_ROCKER,)),  # FSR14-2x
    (0x02, 0x21): Layout(8, 12, 127, 2, (_ROCKER,)),
    (0x02, 0x33): Layout(8, 12, 127, 2, (_ROCKER,)),
    (0x04, 0x11): Layout(12, 12, 127, 1, (_ROCKER, _DIM)),  # FUD14
    (0x03, 0x11): Layout(8, 12, 127, 2, (_ROCKER,)),  # FMS14
}


def layout_for(model: bytes, addresses: int) -> Layout | None:
    """The layout of a discovered device, None when it must not be written to. The caller also
    checks that the device reports layout.memory_rows rows."""
    layout = _LAYOUTS.get((model[1], model[2]))
    return layout if layout is not None and layout.channels == addresses else None


def plan_rows(
    layout: Layout,
    rows: Mapping[int, bytes],
    sender: int,
    function: Function,
    key: int,
    channels: int,
) -> Plan:
    """The rows to write so that `sender` works on the channels of the bit mask `channels`.
    `rows` is the device's memory; a row that is not in it is empty. Only empty rows are
    written."""
    every = (1 << layout.channels) - 1
    if not 0 < sender <= 0xFFFFFFFF:
        raise ValueError("not a sender ID")
    if function not in layout.functions:
        raise ValueError("this device has no such function")
    if key not in function.keys:
        raise ValueError("this function has no such key")
    if channels <= 0 or channels & ~every:
        raise ValueError("this device has no such channel")

    # a one channel dimmer keeps something else in the channel byte
    single = layout.channels == 1
    sender_id = sender.to_bytes(4, "big")
    taught = [
        (value[5], every if single else value[6])
        for row in range(layout.scan_from, layout.memory_rows + 1)
        if (value := rows.get(row, _EMPTY))[:4] == sender_id and value[4] == key
    ]
    free = (
        row
        for row in range(layout.write_from, layout.memory_rows + 1)
        if rows.get(row, _EMPTY) == _EMPTY
    )

    if function.all_channels:
        wanted = [every]
    else:
        wanted = [1 << n for n in range(layout.channels) if channels & (1 << n)]
    writes: list[tuple[int, bytes]] = []
    result: dict[int, str] = {}
    for mask in wanted:
        covered = 0
        other = False
        for number, on in taught:
            if number == function.number:
                covered |= on
            elif on & mask:
                other = True
        if covered & mask == mask:
            result[mask] = "present"
        elif other:
            result[mask] = "conflict"
        elif (row := next(free, None)) is None:
            result[mask] = "full"
        else:
            byte = 0 if single else mask
            writes.append((row, sender_id + bytes((key, function.number, byte, 0))))
            result[mask] = "write"
    return Plan(tuple(writes), result)
