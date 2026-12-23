"""Writing to the bus: the telegrams, the bus lock and the simulated FAM14."""

from __future__ import annotations

import asyncio
import logging

import pytest

from custom_components.enocean_eltako.protocol import esp2
from custom_components.enocean_eltako.protocol.bus import fam, write
from custom_components.enocean_eltako.protocol.bus.fam import (
    BusReadError,
    bus_locked,
    select_request,
    write_request,
)
from custom_components.enocean_eltako.protocol.bus.write import (
    Job,
    layout_for,
    plan_rows,
    write_senders,
)

from .fake_bus import BASE_ID, FakeBus, reply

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


def test_bottom_on_is_function_three_and_a_conflict_with_top_on() -> None:
    plan = plan_rows(FSB, {}, 0xFEDCBA98, FN["rocker_bottom"], 5, 0b01)
    assert plan.writes == ((9, bytes.fromhex("FEDCBA9805030100")),)
    rows = {9: bytes.fromhex("FEDCBA9805020100")}
    assert plan_rows(FSB, rows, 0xFEDCBA98, FN["rocker_bottom"], 5, 0b01).channels == {
        0b01: "conflict"
    }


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
        (0x03, 0x11, 2, 127, 8, 12, "FMS"),
    ],
)
def test_the_supported_actuators(
    kind, version, addresses, memory_rows, scan_from, write_from, functions
) -> None:
    rocker = ("rocker", 2, (5, 6), False)
    bottom = ("rocker_bottom", 3, (5, 6), False)  # the same button, the other end switches on
    expected = {
        "FSB": [
            rocker,
            bottom,
            ("central", 12, (5, 6), True),
            ("window", 25, (0,), False),
            ("controller", 31, (0,), False),
        ],
        "ROCKER": [rocker, bottom],
        "FMS": [rocker],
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


# writing: an FSB14 V2.1 at address 7

SENDER = 0xFEDCBA98
JOB = Job(7, bytes.fromhex("04062100"), "rocker", 6, 0b01)
BOTH = Job(7, bytes.fromhex("04062100"), "rocker", 6, 0b11)
FIRST = bytes.fromhex("FEDCBA9806020100")
SECOND = bytes.fromhex("FEDCBA9806020200")


@pytest.fixture(autouse=True)
def _no_pauses(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(fam, "SETTLE", 0)
    monkeypatch.setattr(fam, "LOCK_PAUSE", 0)


def _fsb_bus() -> FakeBus:
    bus = FakeBus()
    bus.devices[7] = (2, 127, 0x08, bytes((0x04, 0x06, 0x21, 0x00)))
    return bus


def _sent(bus: FakeBus, org: int) -> list[esp2.Esp2Frame]:
    return [frame for frame in bus.requests if frame.org == org]


def _answering(bus: FakeBus, change):
    """bus.request, with change(frame, answer) -> what really comes back."""

    async def request(raw, match, timeout):
        (frame,) = esp2.Esp2Decoder().feed(raw)
        answer = change(frame, bus.answer(frame))
        return answer if answer is not None and match(answer) else None

    return request


def _row(frame: esp2.Esp2Frame) -> int | None:
    """The row of a memory read of the actuator, None for any other request."""
    return frame.sender & 0xFF if frame.org == esp2.BUS_MEMORY and frame.status == 7 else None


async def test_writes_one_row_reads_it_back_and_unlocks() -> None:
    bus = _fsb_bus()
    bus.memory[7, 8] = bytes.fromhex("0101010105020100")
    [result] = await write_senders(bus.request, BASE_ID, SENDER, [JOB])
    assert result.status == "done" and result.channels == {0b01: "written"}
    assert result.address == 7
    assert result.written == ((9, FIRST),)
    assert result.rows == {8: bytes.fromhex("0101010105020100"), 9: FIRST}
    assert bus.writes == [(7, 9, FIRST)]
    assert not bus.locked
    # the whole table first, then: look at the row, select, write at once, read back
    steps = [(f.org, f.sender & 0xFF) for f in bus.requests if f.org != esp2.BUS_LOCK]
    assert steps[2:122] == [(esp2.BUS_MEMORY, row) for row in range(8, 128)]
    assert [f.org for f in bus.requests][-6:-1] == [
        esp2.BUS_LOCK,
        esp2.BUS_MEMORY,
        esp2.BUS_SELECT,
        esp2.BUS_WRITE,
        esp2.BUS_MEMORY,
    ]
    assert [org for org, _ in steps[122:]] == [
        esp2.BUS_MEMORY,
        esp2.BUS_SELECT,
        esp2.BUS_WRITE,
        esp2.BUS_MEMORY,
    ]


async def test_every_row_is_selected_again() -> None:
    bus = _fsb_bus()
    [result] = await write_senders(bus.request, BASE_ID, SENDER, [BOTH])
    assert result.status == "done"
    assert result.channels == {0b01: "written", 0b10: "written"}
    assert bus.writes == [(7, 9, FIRST), (7, 10, SECOND)]
    orgs = [f.org for f in bus.requests]
    assert [orgs[i - 1] for i, org in enumerate(orgs) if org == esp2.BUS_WRITE] == [
        esp2.BUS_SELECT,
        esp2.BUS_SELECT,
    ]


async def test_nothing_to_write_is_done_without_a_select() -> None:
    bus = _fsb_bus()
    bus.memory[7, 9] = FIRST
    [result] = await write_senders(bus.request, BASE_ID, SENDER, [JOB])
    assert result.status == "done" and result.channels == {0b01: "present"}
    assert result.written == () and result.rows == {9: FIRST}
    assert not _sent(bus, esp2.BUS_SELECT) and not _sent(bus, esp2.BUS_WRITE)


async def test_a_write_that_does_not_stick_ends_the_action() -> None:
    bus = _fsb_bus()
    bus.ignore_writes = True
    first, second = await write_senders(bus.request, BASE_ID, SENDER, [BOTH, JOB])
    assert (first.status, second.status) == ("write_failed", "not_run")
    assert first.channels == {0b01: "write_failed", 0b10: "not_run"}
    assert first.written == () and first.rows == {}
    assert second.channels == {0b01: "not_run"} and second.rows is None
    assert len(bus.writes) == 1
    assert not bus.locked


@pytest.mark.parametrize("echo", ["none", "data", "row"])
async def test_a_write_without_the_right_answer_is_not_repeated(echo: str) -> None:
    bus = _fsb_bus()

    def change(frame, answer):
        if frame.org != esp2.BUS_WRITE:
            return answer
        if echo == "data":
            return reply(esp2.BUS_WRITE, frame.status, bytes(8))
        if echo == "row":
            return reply(esp2.BUS_WRITE, frame.status + 1, FIRST)
        return None

    first, second = await write_senders(_answering(bus, change), BASE_ID, SENDER, [BOTH, JOB])
    assert (first.status, second.status) == ("write_failed", "not_run")
    assert len(_sent(bus, esp2.BUS_WRITE)) == 1
    # the row is there all the same: reading it back tells
    assert first.written == ((9, FIRST),) and first.rows == {9: FIRST}


async def test_a_row_that_cannot_be_read_back_leaves_the_table_unknown() -> None:
    bus = _fsb_bus()

    def change(frame, answer):
        return None if bus.writes and _row(frame) == 9 else answer

    first, second = await write_senders(_answering(bus, change), BASE_ID, SENDER, [JOB, JOB])
    assert (first.status, second.status) == ("write_failed", "not_run")
    assert first.written == () and first.rows is None


@pytest.mark.parametrize("answer_to_look", ["taken", "none"])
async def test_a_row_no_longer_free_is_not_written(answer_to_look: str) -> None:
    bus = _fsb_bus()
    reads = 0

    def change(frame, answer):
        nonlocal reads
        if _row(frame) != 9:
            return answer
        reads += 1
        if reads == 1:
            return answer
        if answer_to_look == "none":
            return None
        return reply(esp2.BUS_MEMORY, 9, bytes.fromhex("0101010105020100"))

    [result] = await write_senders(_answering(bus, change), BASE_ID, SENDER, [JOB])
    assert result.status == "write_failed"
    assert not _sent(bus, esp2.BUS_SELECT) and not _sent(bus, esp2.BUS_WRITE)


@pytest.mark.parametrize("select", ["none", "other"])
async def test_nothing_is_written_without_an_answered_select(select: str) -> None:
    bus = _fsb_bus()

    def change(frame, answer):
        if frame.org != esp2.BUS_SELECT:
            return answer
        return None if select == "none" else reply(esp2.BUS_SELECT, 1, bytes(8))

    first, second = await write_senders(_answering(bus, change), BASE_ID, SENDER, [JOB, JOB])
    assert (first.status, second.status) == ("write_failed", "not_run")
    assert not _sent(bus, esp2.BUS_WRITE)
    assert first.written == () and first.rows == {}
    assert not bus.locked


@pytest.mark.parametrize(
    "device",
    [
        (2, 127, 0x08, bytes((0x04, 0x06, 0x41, 0x00))),  # another version
        (2, 127, 0x08, bytes((0x04, 0x06, 0x32, 0x00))),  # supported, but not as read
        (2, 127, 0x08, bytes((0x04, 0x02, 0x21, 0x00))),  # another type
        (4, 127, 0x08, bytes((0x04, 0x06, 0x21, 0x00))),  # another number of addresses
        (2, 135, 0x08, bytes((0x04, 0x06, 0x21, 0x00))),  # another memory size
        (2, 127, 0x00, bytes((0x04, 0x06, 0x21, 0x00))),  # says it is a FAM
        None,  # nothing there
    ],
)
async def test_another_device_at_the_address_is_skipped(device) -> None:
    bus = _fsb_bus()
    if device is None:
        del bus.devices[7]
    else:
        bus.devices[7] = device
    bus.devices[9] = (2, 127, 0x08, bytes((0x04, 0x06, 0x21, 0x00)))
    other = Job(9, JOB.model, "rocker", 6, 0b01)
    first, second = await write_senders(bus.request, BASE_ID, SENDER, [JOB, other])
    assert (first.status, second.status) == ("other_device", "done")
    assert first.channels == {0b01: "not_run"} and first.rows is None
    assert bus.writes == [(9, 9, FIRST)]


@pytest.mark.parametrize("row", [8, 9, 127])
async def test_an_unanswered_row_skips_the_device(row: int) -> None:
    bus = _fsb_bus()
    bus.dead_rows.add((7, row))
    [result] = await write_senders(bus.request, BASE_ID, SENDER, [JOB])
    assert result.status == "unreadable" and result.rows is None
    assert bus.writes == [] and not _sent(bus, esp2.BUS_SELECT)
    assert not bus.locked


async def test_a_silent_address_is_unreadable() -> None:
    bus = _fsb_bus()
    bus.silent.add(7)
    [result] = await write_senders(bus.request, BASE_ID, SENDER, [JOB])
    assert result.status == "unreadable" and bus.writes == []


@pytest.mark.parametrize(("base_id", "code"), [(BASE_ID + 128, "other_bus"), (None, "no_answer")])
async def test_the_wrong_bus_is_not_written_to(base_id: int | None, code: str) -> None:
    bus = _fsb_bus()
    if base_id is None:
        bus.dead_rows.add((255, 1))
    with pytest.raises(BusReadError) as error:
        await write_senders(bus.request, base_id or BASE_ID, SENDER, [JOB])
    assert error.value.code == code
    assert bus.writes == [] and not bus.locked


@pytest.mark.parametrize(
    "job",
    [
        Job(255, JOB.model, "rocker", 6, 0b01),  # the FAM14
        Job(0, JOB.model, "rocker", 6, 0b01),
        Job(127, JOB.model, "rocker", 6, 0b01),
        Job(7, bytes.fromhex("04064100"), "rocker", 6, 0b01),  # a version not written to
        Job(7, JOB.model, "dim", 0, 0b01),
        Job(7, JOB.model, "rocker", 0, 0b01),
        Job(7, JOB.model, "rocker", 6, 0b100),
    ],
)
async def test_a_job_that_cannot_be_written_is_refused_before_locking(job: Job) -> None:
    bus = _fsb_bus()
    with pytest.raises(ValueError):
        await write_senders(bus.request, BASE_ID, SENDER, [JOB, job])
    assert bus.requests == []


async def test_cancelled_while_reading_the_bus_is_unlocked() -> None:
    bus = _fsb_bus()

    async def request(raw, match, timeout):
        (frame,) = esp2.Esp2Decoder().feed(raw)
        if _row(frame) == 20:
            raise asyncio.CancelledError
        return await bus.request(raw, match, timeout)

    with pytest.raises(asyncio.CancelledError):
        await write_senders(request, BASE_ID, SENDER, [JOB])
    assert bus.writes == [] and not bus.locked


async def test_a_lost_connection_still_reports_what_was_written() -> None:
    bus = _fsb_bus()

    async def request(raw, match, timeout):
        (frame,) = esp2.Esp2Decoder().feed(raw)
        if bus.writes and _row(frame) == 10:
            raise ConnectionError
        return await bus.request(raw, match, timeout)

    first, second = await write_senders(request, BASE_ID, SENDER, [BOTH, JOB])
    assert (first.status, second.status) == ("write_failed", "not_run")
    assert first.channels == {0b01: "written", 0b10: "write_failed"}
    assert first.written == ((9, FIRST),) and first.rows is None


async def test_a_lost_connection_while_reading_ends_the_action() -> None:
    bus = _fsb_bus()

    async def request(raw, match, timeout):
        (frame,) = esp2.Esp2Decoder().feed(raw)
        if _row(frame) == 20:
            raise ConnectionError
        return await bus.request(raw, match, timeout)

    first, second = await write_senders(request, BASE_ID, SENDER, [JOB, JOB])
    assert (first.status, second.status) == ("unreadable", "not_run")
    assert bus.writes == []


async def test_stopping_between_two_jobs() -> None:
    bus = _fsb_bus()
    seen: list[tuple[int, int]] = []
    first, second = await write_senders(
        bus.request,
        BASE_ID,
        SENDER,
        [JOB, JOB],
        progress=lambda index, address: seen.append((index, address)),
        should_stop=lambda: bool(seen),
    )
    assert (first.status, second.status) == ("done", "not_run")
    assert second.channels == {0b01: "not_run"}
    assert seen == [(1, 7)]
    assert bus.writes == [(7, 9, FIRST)] and not bus.locked


async def test_a_failed_unlock_after_writing_is_reported() -> None:
    bus = _fsb_bus()
    failed: list[bool] = []

    def change(frame, answer):
        return None if frame.org == esp2.BUS_LOCK and frame.status == 0 else answer

    [result] = await write_senders(
        _answering(bus, change),
        BASE_ID,
        SENDER,
        [JOB],
        on_unlock_failed=lambda: failed.append(True),
    )
    assert result.status == "done" and failed == [True]


async def test_a_lock_lost_while_reading_is_taken_again_before_each_row() -> None:
    bus = _fsb_bus()

    def change(frame, answer):
        # another program unlocks: during the scan and after the first row
        if _row(frame) == 60 or (_row(frame) == 9 and bus.writes):
            bus.locked = False
        return answer

    [result] = await write_senders(_answering(bus, change), BASE_ID, SENDER, [BOTH])
    assert result.status == "done"
    assert bus.writes == [(7, 9, FIRST), (7, 10, SECOND)]
    orgs = [f.org for f in bus.requests]
    for i, org in enumerate(orgs):
        if org == esp2.BUS_WRITE:
            assert orgs[i - 3 : i] == [esp2.BUS_LOCK, esp2.BUS_MEMORY, esp2.BUS_SELECT]
            assert bus.requests[i - 3].status == 0xFF


async def test_nothing_is_written_when_the_lock_is_not_confirmed() -> None:
    bus = _fsb_bus()
    reading = False

    def change(frame, answer):
        nonlocal reading
        reading = reading or _row(frame) is not None
        if reading and frame.org == esp2.BUS_LOCK and frame.status == 0xFF:
            return None
        return answer

    first, second = await write_senders(_answering(bus, change), BASE_ID, SENDER, [JOB, JOB])
    assert (first.status, second.status) == ("write_failed", "not_run")
    assert not _sent(bus, esp2.BUS_SELECT) and not _sent(bus, esp2.BUS_WRITE)
    assert first.rows == {} and not bus.locked


async def test_every_row_is_announced_right_before_it_is_sent() -> None:
    bus = _fsb_bus()
    seen: list[tuple[int, int, bytes, int, int]] = []
    await write_senders(
        bus.request,
        BASE_ID,
        SENDER,
        [BOTH],
        on_write=lambda address, row, data: seen.append(
            (address, row, data, bus.requests[-1].org, len(bus.writes))
        ),
    )
    assert seen == [(7, 9, FIRST, esp2.BUS_SELECT, 0), (7, 10, SECOND, esp2.BUS_SELECT, 1)]


async def test_cancelled_after_a_write_the_row_was_announced() -> None:
    bus = _fsb_bus()
    seen: list[tuple[int, int, bytes]] = []

    async def request(raw, match, timeout):
        (frame,) = esp2.Esp2Decoder().feed(raw)
        if bus.writes and _row(frame) == 9:
            raise asyncio.CancelledError
        return await bus.request(raw, match, timeout)

    with pytest.raises(asyncio.CancelledError):
        await write_senders(request, BASE_ID, SENDER, [JOB], on_write=lambda *row: seen.append(row))
    assert seen == [(7, 9, FIRST)] and not bus.locked


@pytest.mark.parametrize("stored", ["late", "never"])
async def test_an_unanswered_write_is_read_back_after_a_pause(
    monkeypatch: pytest.MonkeyPatch, stored: str
) -> None:
    monkeypatch.setattr(write, "SETTLE", 0.05)
    bus = _fsb_bus()
    bus.ignore_writes = True

    def change(frame, answer):
        if frame.org != esp2.BUS_WRITE:
            return answer
        if stored == "late":
            asyncio.get_running_loop().call_later(0.01, bus.memory.update, {(7, 9): FIRST})
        return None

    [result] = await write_senders(_answering(bus, change), BASE_ID, SENDER, [JOB])
    assert result.status == "write_failed"
    if stored == "late":
        assert result.written == ((9, FIRST),) and result.rows == {9: FIRST}
    else:  # it may still arrive
        assert result.written == () and result.rows is None


async def test_an_acknowledged_row_that_reads_back_differently_is_logged(
    caplog: pytest.LogCaptureFixture,
) -> None:
    bus = _fsb_bus()
    bus.ignore_writes = True
    with caplog.at_level(logging.WARNING):
        await write_senders(bus.request, BASE_ID, SENDER, [JOB])
    assert "may have gone into another device" in caplog.text
    assert "address 7, row 9" in caplog.text and FIRST.hex() in caplog.text


@pytest.mark.parametrize(("failing", "status"), [(20, "unreadable"), (10, "write_failed")])
async def test_any_error_still_reports_what_was_written(failing: int, status: str) -> None:
    bus = _fsb_bus()

    async def request(raw, match, timeout):
        (frame,) = esp2.Esp2Decoder().feed(raw)
        if _row(frame) == failing and (failing == 20 or bus.writes):
            raise RuntimeError("transport")
        return await bus.request(raw, match, timeout)

    first, second = await write_senders(request, BASE_ID, SENDER, [BOTH, JOB])
    assert (first.status, second.status) == (status, "not_run")
    assert first.written == (((9, FIRST),) if failing == 10 else ())
    assert not bus.locked


async def test_any_error_while_unlocking_is_reported() -> None:
    bus = _fsb_bus()
    failed: list[bool] = []

    async def request(raw, match, timeout):
        (frame,) = esp2.Esp2Decoder().feed(raw)
        if frame.org == esp2.BUS_LOCK and frame.status == 0:
            raise RuntimeError("transport")
        return await bus.request(raw, match, timeout)

    [result] = await write_senders(
        request, BASE_ID, SENDER, [JOB], on_unlock_failed=lambda: failed.append(True)
    )
    assert result.status == "done" and failed == [True]


async def test_two_devices_in_one_call() -> None:
    bus = _fsb_bus()
    bus.devices[9] = (2, 135, 0x08, bytes((0x04, 0x06, 0x52, 0x00)))  # FSB14 V5.2
    other = Job(9, bytes.fromhex("04065200"), "rocker", 6, 0b10)
    first, second = await write_senders(bus.request, BASE_ID, SENDER, [JOB, other])
    assert (first.status, second.status) == ("done", "done")
    assert (first.address, second.address) == (7, 9)
    assert first.rows == {9: FIRST} and second.rows == {17: SECOND}
    assert bus.writes == [(7, 9, FIRST), (9, 17, SECOND)]
    assert [f.status for f in _sent(bus, esp2.BUS_SELECT)] == [7, 9]
