"""Write new senders into the ID tables of actuators, through the FAM14.

A row of the ID table is: sender ID (4 bytes), key, function, channel mask, 0. Only types and
versions whose layout and function bytes were seen in entries written by PCT14 are listed.

Only rows of eight zero bytes are written: nothing is changed or deleted, and the FAM14 itself is
never written. Whatever is in doubt is not written.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass

from .. import esp2
from .fam import (
    BASE_ID_ROW,
    FAM_ADDRESS,
    LAST_ADDRESS,
    SETTLE,
    TIMEOUT,
    BusReadError,
    Request,
    ask,
    bus_locked,
    discover,
    memory_request,
    relock,
    select_request,
    write_request,
)

_LOGGER = logging.getLogger(__name__)

# (address, row, the eight bytes), called right before the row is sent
OnWrite = Callable[[int, int, bytes], None]

ROW_SIZE = 8
_EMPTY = bytes(ROW_SIZE)


@dataclass(frozen=True)
class Function:
    """What an actuator does with a sender."""

    id: str  # "rocker" | "rocker_bottom" | "central" | "window" | "controller" | "dim"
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


_ROCKER = Function("rocker", 2, (5, 6))  # direction button, the top switches on / up
_ROCKER_BOTTOM = Function("rocker_bottom", 3, (5, 6))  # the same, the bottom switches on / up
_CENTRAL = Function("central", 12, (5, 6), all_channels=True)
_WINDOW = Function("window", 25, (0,))
_CONTROLLER = Function("controller", 31, (0,))
_DIM = Function("dim", 32, (0,))

_FSR = (_ROCKER, _ROCKER_BOTTOM)
_FSB = (_ROCKER, _ROCKER_BOTTOM, _CENTRAL, _WINDOW, _CONTROLLER)

# (type code, version byte) -> layout; the channels are also the addresses the device takes
_LAYOUTS: dict[tuple[int, int], Layout] = {
    (0x06, 0x21): Layout(8, 9, 127, 2, _FSB),  # FSB14 V2.1
    (0x06, 0x32): Layout(8, 9, 127, 2, _FSB),  # FSB14 V3.2
    (0x06, 0x52): Layout(16, 17, 135, 2, _FSB),  # FSB14 V5.2
    (0x01, 0x11): Layout(8, 12, 127, 4, _FSR),  # FSR14-4x
    (0x01, 0x61): Layout(8, 12, 127, 4, _FSR),
    (0x02, 0x11): Layout(8, 12, 127, 2, _FSR),  # FSR14-2x
    (0x02, 0x21): Layout(8, 12, 127, 2, _FSR),
    (0x02, 0x33): Layout(8, 12, 127, 2, _FSR),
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


@dataclass(frozen=True)
class Job:
    """Teach a sender into one actuator."""

    address: int  # its first address
    model: bytes  # as the reading says; must still be there
    function: str  # Function.id
    key: int
    channels: int  # bit mask


@dataclass(frozen=True)
class JobResult:
    address: int
    status: str  # "done" | "other_device" | "unreadable" | "write_failed" | "not_run"
    # as Plan.channels, but "written" instead of "write"; "write_failed" for the channel whose row
    # could not be written, "not_run" for what was not tried
    channels: Mapping[int, str]
    written: tuple[tuple[int, bytes], ...]  # the rows that read back as sent
    # the rows of the ID table that are not empty, as they are now; None: not read, or not known
    rows: Mapping[int, bytes] | None


@dataclass(frozen=True)
class _Prepared:
    job: Job
    layout: Layout
    function: Function
    masks: tuple[int, ...]  # the keys of Plan.channels

    def not_written(self, status: str) -> JobResult:
        return JobResult(self.job.address, status, dict.fromkeys(self.masks, "not_run"), (), None)


def _prepare(job: Job, sender: int) -> _Prepared:
    """Raise ValueError for a job that must never reach the bus."""
    if not 1 <= job.address <= LAST_ADDRESS:  # 255 is the FAM14: never written
        raise ValueError("not the address of an actuator")
    layout = _LAYOUTS.get((job.model[1], job.model[2])) if len(job.model) == 4 else None
    if layout is None:
        raise ValueError("this device cannot be written to")
    function = next((f for f in layout.functions if f.id == job.function), None)
    if function is None:
        raise ValueError("this device has no such function")
    plan = plan_rows(layout, {}, sender, function, job.key, job.channels)
    return _Prepared(job, layout, function, tuple(plan.channels))


async def _read_row(request: Request, address: int, row: int) -> bytes | None:
    """The eight bytes of a memory row, None without an answer."""

    def match(frame: esp2.Esp2Frame) -> bool:
        return frame.hseq == esp2.HSeq.RMT and frame.org == esp2.BUS_MEMORY and frame.status == row

    answer = await ask(request, memory_request(address, row), match)
    return None if answer is None else answer.data + answer.sender.to_bytes(4, "big")


async def _select(request: Request, address: int) -> bool:
    def match(frame: esp2.Esp2Frame) -> bool:
        return (
            frame.hseq == esp2.HSeq.RMT and frame.org == esp2.BUS_SELECT and frame.status == address
        )

    return await ask(request, select_request(address), match) is not None


async def _write_row(request: Request, row: int, data: bytes) -> bool:
    """Send one row to the selected device, once: a repetition would not directly follow the
    select. True when the answer repeats the row and the data."""

    def match(frame: esp2.Esp2Frame) -> bool:
        return (
            frame.hseq == esp2.HSeq.RMT
            and frame.org == esp2.BUS_WRITE
            and frame.status == row
            and frame.data + frame.sender.to_bytes(4, "big") == data
        )

    return await request(write_request(row, data), match, TIMEOUT) is not None


async def _run(
    request: Request, prepared: _Prepared, sender: int, on_write: OnWrite | None
) -> JobResult:
    job, layout = prepared.job, prepared.layout
    found, answered = await discover(request, job.address)
    if not answered:
        return prepared.not_written("unreadable")
    if (
        found is None
        or found.fam
        or found.model != job.model
        or layout_for(found.model, found.addresses) is not layout
        or found.memory_rows != layout.memory_rows
    ):
        return prepared.not_written("other_device")

    # every row before planning: plan_rows takes a row it does not get for a free one
    rows: dict[int, bytes] = {}
    for row in range(layout.scan_from, layout.memory_rows + 1):
        if (value := await _read_row(request, job.address, row)) is None:
            return prepared.not_written("unreadable")
        if value != _EMPTY:
            rows[row] = value

    plan = plan_rows(layout, rows, sender, prepared.function, job.key, job.channels)
    channels = dict(plan.channels)
    masks = [mask for mask, state in channels.items() if state == "write"]
    channels.update(dict.fromkeys(masks, "not_run"))
    written: list[tuple[int, bytes]] = []
    known = True  # whether `rows` still is what the device holds
    status = "done"
    for mask, (row, data) in zip(masks, plan.writes, strict=True):
        try:
            ok = False
            now: bytes | None = _EMPTY
            # the lock may be gone since it was taken: ask for it again, then look once more,
            # another program may have taken the row meanwhile
            if await relock(request):
                now = await _read_row(request, job.address, row)
                if now == _EMPTY and await _select(request, job.address):
                    if on_write is not None:
                        on_write(job.address, row, data)
                    acknowledged = await _write_row(request, row, data)
                    if not acknowledged:  # the write may still be under way
                        await asyncio.sleep(SETTLE)
                    now = await _read_row(request, job.address, row)
                    if now == data:
                        written.append((row, data))
                    elif acknowledged:
                        _LOGGER.warning(
                            "Bus write acknowledged, but address %s, row %s does not read back "
                            "as %s; the row may have gone into another device",
                            job.address,
                            row,
                            data.hex(),
                        )
                    elif now == _EMPTY:
                        now = None  # it may still arrive: not known
                    ok = acknowledged and now == data
        except Exception:  # noqa: BLE001  # keep what is known; cancellation passes
            _LOGGER.warning("Writing to address %s, row %s failed", job.address, row, exc_info=True)
            ok, now = False, None
        if now is None:
            known = False
        elif now != _EMPTY:
            rows[row] = now
        channels[mask] = "written" if ok else "write_failed"
        if not ok:
            status = "write_failed"
            break
    return JobResult(job.address, status, channels, tuple(written), rows if known else None)


async def write_senders(
    request: Request,
    base_id: int,
    sender: int,
    jobs: Sequence[Job],
    *,
    progress: Callable[[int, int], None] | None = None,
    should_stop: Callable[[], bool] = lambda: False,
    on_unlock_failed: Callable[[], None] | None = None,
    on_write: OnWrite | None = None,
) -> list[JobResult]:
    """Teach `sender` into the actuators of the jobs, under the bus lock; one result per job.

    Raises ValueError before anything is sent for a job that cannot be written, BusReadError
    ("no_fam", "no_answer", "other_bus": the FAM14 has another base ID than `base_id`) before
    anything is written. progress(number of the job from 1, address) and should_stop() are called
    between jobs. on_write(address, row, data) is called right before each row is sent, so it is
    known also when the action is cancelled. After a failed write or a lost connection the
    remaining jobs are not run."""
    prepared = [_prepare(job, sender) for job in jobs]
    results: list[JobResult] = []
    async with bus_locked(request, on_unlock_failed):
        if (own := await _read_row(request, FAM_ADDRESS, BASE_ID_ROW)) is None:
            raise BusReadError("no_answer")
        if int.from_bytes(own[:4], "big") != base_id:
            raise BusReadError("other_bus")
        for index, item in enumerate(prepared, 1):
            if should_stop():
                break
            if progress is not None:
                progress(index, item.job.address)
            try:
                result = await _run(request, item, sender, on_write)
            except Exception:  # noqa: BLE001  # before any write; earlier results must get out
                _LOGGER.warning("Reading address %s failed", item.job.address, exc_info=True)
                results.append(item.not_written("unreadable"))
                break
            results.append(result)
            if result.status == "write_failed":
                break
    return results + [item.not_written("not_run") for item in prepared[len(results) :]]
