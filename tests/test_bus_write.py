"""Writing to the bus: the telegrams, the bus lock and the simulated FAM14."""

from __future__ import annotations

import pytest

from custom_components.enocean_eltako.protocol import esp2
from custom_components.enocean_eltako.protocol.bus import fam
from custom_components.enocean_eltako.protocol.bus.fam import (
    bus_locked,
    select_request,
    write_request,
)
from custom_components.enocean_eltako.protocol.bus.write import layout_for, plan_rows

from .fake_bus import FakeBus

ENTRY = bytes.fromhex("FEDCBA98060C0300")


def test_select_and_write_look_like_pct14() -> None:
    assert select_request(21)[2:13].hex() == "abf2000000000000000015"
    assert write_request(37, ENTRY)[2:13].hex() == "abf4fedcba98060c030025"


@pytest.mark.parametrize("data", [ENTRY[:7], ENTRY + b"\x00"])
def test_a_row_to_write_is_eight_bytes(data: bytes) -> None:
    with pytest.raises(ValueError):
        write_request(37, data)


async def _answer(bus: FakeBus, raw: bytes) -> esp2.Esp2Frame | None:
    return await bus.request(raw, lambda frame: True, 1.0)


async def test_bus_is_locked_and_unlocked_around_the_block() -> None:
    bus = FakeBus()
    async with bus_locked(bus.request):
        assert bus.locked
    assert not bus.locked


async def test_bus_is_unlocked_after_an_error() -> None:
    bus = FakeBus()
    with pytest.raises(RuntimeError):
        async with bus_locked(bus.request):
            raise RuntimeError
    assert not bus.locked


async def test_failed_unlock_is_reported(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(fam, "LOCK_PAUSE", 0)
    bus = FakeBus()
    failed: list[bool] = []
    async with bus_locked(bus.request, lambda: failed.append(True)):
        bus.fam = False
    assert failed == [True]


async def test_fake_bus_writes_to_the_selected_device() -> None:
    bus = FakeBus()
    async with bus_locked(bus.request):
        answer = await _answer(bus, select_request(7))
        assert answer is not None
        assert answer.encode()[2:4].hex() == "8bf2"
        assert answer.status == 7
        assert answer.data + answer.sender.to_bytes(4, "big") == bytes(8)
        assert bus.selected == 7
        answer = await _answer(bus, write_request(37, ENTRY))
        assert answer is not None
        assert (answer.org, answer.status) == (esp2.BUS_WRITE, 37)
        assert answer.data + answer.sender.to_bytes(4, "big") == ENTRY
    assert bus.memory == {(7, 37): ENTRY}
    assert bus.writes == [(7, 37, ENTRY)]
    assert bus.selected is None  # the selection does not outlive the lock


async def test_fake_bus_selects_only_what_is_there() -> None:
    bus = FakeBus()
    async with bus_locked(bus.request):
        assert await _answer(bus, select_request(20)) is None
        assert bus.selected is None
        assert await _answer(bus, select_request(255)) is not None
        assert bus.selected == 255


async def test_fake_bus_can_ignore_writes() -> None:
    bus = FakeBus()
    bus.ignore_writes = True
    async with bus_locked(bus.request):
        await _answer(bus, select_request(7))
        assert await _answer(bus, write_request(37, ENTRY)) is not None
    assert not bus.memory
    assert bus.writes == [(7, 37, ENTRY)]


async def test_fake_bus_writes_only_when_locked_and_selected() -> None:
    bus = FakeBus()
    await _answer(bus, select_request(7))
    assert await _answer(bus, write_request(37, ENTRY)) is None  # not locked
    async with bus_locked(bus.request):
        assert await _answer(bus, write_request(37, ENTRY)) is None  # nothing selected
    assert not bus.memory
    assert not bus.writes


FSB = layout_for(bytes.fromhex("04062100"), 2)
FN = {f.id: f for f in FSB.functions}
FUD = layout_for(bytes.fromhex("04041100"), 1)
DIM = {f.id: f for f in FUD.functions}


def test_one_row_per_channel_from_function_group_two() -> None:
    plan = plan_rows(FSB, {}, 0xFEDCBA98, FN["rocker"], 6, 0b11)
    assert plan.writes == (
        (9, bytes.fromhex("FEDCBA9806020100")),
        (10, bytes.fromhex("FEDCBA9806020200")),
    )


def test_central_takes_one_row_for_both_channels() -> None:
    plan = plan_rows(FSB, {}, 0xFEDCBA98, FN["central"], 6, 0b01)
    assert plan.writes == ((9, bytes.fromhex("FEDCBA98060C0300")),)
    assert plan.channels == {0b11: "write"}


def test_what_is_there_is_not_written_again() -> None:
    rows = {9: bytes.fromhex("FEDCBA9806020100")}
    plan = plan_rows(FSB, rows, 0xFEDCBA98, FN["rocker"], 6, 0b11)
    assert plan.channels == {0b01: "present", 0b10: "write"}
    assert plan.writes == ((10, bytes.fromhex("FEDCBA9806020200")),)


def test_the_same_button_with_another_function_is_a_conflict_but_another_button_is_not() -> None:
    rows = {9: bytes.fromhex("FEDCBA98060C0300")}
    assert plan_rows(FSB, rows, 0xFEDCBA98, FN["rocker"], 6, 0b01).channels == {0b01: "conflict"}
    assert plan_rows(FSB, rows, 0xFEDCBA98, FN["rocker"], 5, 0b01).channels == {0b01: "write"}


def test_central_is_a_conflict_when_one_channel_has_another_function() -> None:
    rows = {9: bytes.fromhex("FEDCBA9806020200")}
    plan = plan_rows(FSB, rows, 0xFEDCBA98, FN["central"], 6, 0b01)
    assert plan.writes == () and plan.channels == {0b11: "conflict"}


def test_function_group_one_counts_as_taught_in_but_is_never_written() -> None:
    rows = {8: bytes.fromhex("FEDCBA9806020100")}
    plan = plan_rows(FSB, rows, 0xFEDCBA98, FN["rocker"], 6, 0b11)
    assert plan.channels == {0b01: "present", 0b10: "write"}
    assert plan.writes == ((9, bytes.fromhex("FEDCBA9806020200")),)


def test_only_a_row_of_eight_zero_bytes_is_free() -> None:
    rows = {9: bytes.fromhex("0000000000000001"), 10: bytes(8)}
    plan = plan_rows(FSB, rows, 0xFEDCBA98, FN["rocker"], 6, 0b01)
    assert [row for row, _ in plan.writes] == [10]


def test_a_full_table_overwrites_nothing() -> None:
    rows = {r: bytes.fromhex("0101010106020100") for r in range(9, 128)}
    plan = plan_rows(FSB, rows, 0xFEDCBA98, FN["rocker"], 6, 0b01)
    assert plan.writes == () and plan.channels == {0b01: "full"}


def test_the_last_row_is_used_and_what_does_not_fit_is_full() -> None:
    rows = {r: bytes.fromhex("0101010106020100") for r in range(9, 127)}
    plan = plan_rows(FSB, rows, 0xFEDCBA98, FN["rocker"], 6, 0b11)
    assert plan.writes == ((127, bytes.fromhex("FEDCBA9806020100")),)
    assert plan.channels == {0b01: "write", 0b10: "full"}


def test_a_dimmer_writes_no_channel_and_ignores_the_byte_when_comparing() -> None:
    plan = plan_rows(FUD, {}, 0xFEDCBA98, DIM["dim"], 0, 0b1)
    assert plan.writes == ((12, bytes.fromhex("FEDCBA9800200000")),)
    rows = {12: bytes.fromhex("FEDCBA9805025000")}  # its ramp speed in the channel byte
    assert plan_rows(FUD, rows, 0xFEDCBA98, DIM["rocker"], 5, 0b1).channels == {0b1: "present"}
    assert plan_rows(FUD, rows, 0xFEDCBA98, DIM["dim"], 0, 0b1).channels == {0b1: "write"}


@pytest.mark.parametrize(
    ("sender", "function", "key", "channels"),
    [
        (0xFEDCBA98, FN["rocker"], 0, 0b01),  # no such button
        (0xFEDCBA98, FN["window"], 5, 0b01),
        (0xFEDCBA98, FN["rocker"], 5, 0),  # no channel
        (0xFEDCBA98, FN["rocker"], 5, 0b100),  # a channel it does not have
        (0xFEDCBA98, FN["central"], 5, 0b100),
        (0xFEDCBA98, DIM["dim"], 0, 0b01),  # a function of another device
        (0, FN["rocker"], 5, 0b01),  # no sender
    ],
)
def test_what_cannot_be_written_is_refused(sender, function, key, channels) -> None:
    with pytest.raises(ValueError):
        plan_rows(FSB, {}, sender, function, key, channels)


@pytest.mark.parametrize(
    ("kind", "version", "addresses", "memory_rows", "scan_from", "write_from", "functions"),
    [
        (0x06, 0x21, 2, 127, 8, 9, "FSB"),
        (0x06, 0x32, 2, 127, 8, 9, "FSB"),
        (0x06, 0x52, 2, 135, 16, 17, "FSB"),
        (0x01, 0x11, 4, 127, 8, 12, "ROCKER"),
        (0x01, 0x61, 4, 127, 8, 12, "ROCKER"),
        (0x02, 0x11, 2, 127, 8, 12, "ROCKER"),
        (0x02, 0x21, 2, 127, 8, 12, "ROCKER"),
        (0x02, 0x33, 2, 127, 8, 12, "ROCKER"),
        (0x04, 0x11, 1, 127, 12, 12, "FUD"),
        (0x03, 0x11, 2, 127, 8, 12, "ROCKER"),
    ],
)
def test_the_supported_actuators(
    kind, version, addresses, memory_rows, scan_from, write_from, functions
) -> None:
    rocker = ("rocker", 2, (5, 6), False)
    expected = {
        "FSB": [
            rocker,
            ("central", 12, (5, 6), True),
            ("window", 25, (0,), False),
            ("controller", 31, (0,), False),
        ],
        "ROCKER": [rocker],
        "FUD": [rocker, ("dim", 32, (0,), False)],
    }[functions]
    layout = layout_for(bytes((0x04, kind, version, 0x00)), addresses)
    assert layout is not None
    assert (layout.memory_rows, layout.scan_from, layout.write_from, layout.channels) == (
        memory_rows,
        scan_from,
        write_from,
        addresses,
    )
    assert [(f.id, f.number, f.keys, f.all_channels) for f in layout.functions] == expected


def test_only_verified_types_and_versions() -> None:
    assert layout_for(bytes.fromhex("04065200"), 2).write_from == 17
    assert layout_for(bytes.fromhex("04064100"), 2) is None
    assert layout_for(bytes.fromhex("04012500"), 4) is None
    assert layout_for(bytes.fromhex("04062100"), 4) is None  # not this number of addresses
