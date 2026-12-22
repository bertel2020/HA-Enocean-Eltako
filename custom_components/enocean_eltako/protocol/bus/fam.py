"""Read the Eltako series 14 bus through the FAM14: base ID, device list and, when asked, the
senders taught into the actuators. Also the telegrams and the bus lock that writing needs.

Eltako does not publish this protocol. The facts used here were observed in the public source of
grimmpp/eltako14bus (no code taken over) and are NOT confirmed with hardware by this project.

All frames are ESP2 frames: requests are TCT, answers RMT. The eight bytes after ORG are the
payload, the byte after them the bus address (in a memory answer: the row).

- ORG FF: address FF locks the bus (the FAM14 stops polling), 00 unlocks it. The FAM14 answers
  with a discovery answer that carries its FAM flag.
- ORG F0: discovery of one address. Answer (address 0): device address, number of addresses it
  takes, memory rows, flag byte (00 = FAM; 0E = takes twice the reported addresses), model (4
  bytes: two for the type, two for the version).
- ORG F1: one memory row of 8 bytes. The FAM14 is address 255 here; its base ID is the first
  four bytes of row 1. The last row of a device is the "memory rows" of its discovery
  answer. A taught-in sender is one row: ID (4 bytes), key, function, channel mask, value; an
  empty row is all zero. The answer names no address, only the row.
- ORG F2: selects the device at an address for writing. Payload all zero.
- ORG F4: writes one memory row of the selected device: the payload is the eight bytes of the row,
  the byte after them the row; no address. F2 and F4 as recorded from PCT14.
- ORG F8: nothing there.

Reading never writes to a memory.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass, field, replace

from .. import esp2

_LOGGER = logging.getLogger(__name__)

FAM_ADDRESS = 255
LAST_ADDRESS = 126
BASE_ID_ROW = 1
FAM_MISSES = 3  # rows of the FAM14 in a row without an answer before giving up on the rest

LOCK_ATTEMPTS = 20  # not counting those during which the FAM14 is seen scanning the bus
UNLOCK_ATTEMPTS = 5
ATTEMPTS = 3
TIMEOUT = 1.0  # seconds per attempt
LOCK_PAUSE = 0.2  # the FAM14 may still be busy with a polling round
# after an unanswered attempt nothing is asked for this long: a late answer (above all "nothing
# there", which names no address) is then dropped instead of being taken for the next request
SETTLE = 0.3

# (request frame, is this the answer?, timeout) -> the answer, None on timeout
Request = Callable[
    [bytes, Callable[[esp2.Esp2Frame], bool], float], Awaitable["esp2.Esp2Frame | None"]
]
Progress = Callable[[int, int], None]  # address asked, devices found so far
# number of the device read now (from 1), the addresses to read, the senders read so far
SenderProgress = Callable[[int, Sequence[int], Mapping[int, "tuple[Sender, ...]"]], None]

# The second byte of the model is the Eltako type code; the first one is not needed to tell the
# type. (type code, addresses or None for any) -> type name. Only technical facts: codes of the
# series 14 as PCT14 numbers them, and those eltako14bus knows. None confirmed with hardware here.
_MODELS: dict[tuple[int, int | None], str] = {
    (0x01, 1): "FSR14-1x",
    (0x01, 4): "FSR14-4x",
    (0x02, None): "FSR14-2x",
    (0x03, None): "FMS14",
    (0x04, None): "FUD14",
    (0x05, None): "FUD14/800W",
    (0x06, None): "FSB14",
    (0x07, None): "FSG14/1-10V",
    (0x09, None): "F4SR14-LED",
    (0x0A, None): "FSB14/12-24V DC",
    (0x0B, None): "FSR14M-2x",
    (0x0D, None): "FTN14",
    (0x0E, None): "FMZ14",
    (0x0F, None): "FHK14",
    (0x10, None): "FAE14LPR",
    (0x12, None): "FFR14",
    (0x13, None): "FZK14",
    (0x14, None): "FSU14",
    (0x15, None): "FMSR14",
    (0x16, None): "FAE14SSR",
    (0x17, None): "FSR14SSR",
    (0x18, None): "F4HK14",
    (0x19, None): "F2L14",
    (0x1A, None): "FWG14MS",
    (0x32, None): "FGSM14",
    (0x33, None): "FPLG14",
    (0x34, None): "FDG14",
    (0x35, None): "FPLT14",
    (0x36, None): "FDG14-Broadcast",
    (0x64, None): "DSZ14DRS-3x80A",
    (0x65, None): "DSZ14WDRS-3x5A",
    (0x66, None): "FWZ14",
    (0x67, None): "F3Z14D",
    (0x68, None): "WSZ14DRSE-32A",
    (0x69, None): "FSDG14",
    (0x6A, None): "DSZ14DRSZ",
    (0x6C, None): "WSZ14DRS-32A",
    (0x6E, None): "FGW14-MOD",
    (0x82, None): "FD2G14",
    (0x83, None): "FD2G14-BC",
    (0x96, None): "FTS14TG",
    (0x97, None): "FTS14GBZ",
    (0x98, None): "BGW14",
    (0xA0, None): "FTD14",
    (0xA1, None): "FRGBW14",
    (0xFC, None): "FTS14KS",
    (0xFE, None): "FGW14-USB",
    (0xFF, None): "FAM14",
}


# The memory row of the first taught-in sender, per type code, fixed here rather than taken
# from the header of a device (row 0). Types that are not listed are not read: their memory
# layout is not known. From public sources; FSB14 (V2.1 and V3.2) checked against PCT14, whose
# ID table entry n is row n + 7. eltako14bus also reads rows 8-11 of an FUD14 as senders (dumps
# show configuration there) and does not know the FSR14SSR.
_SENDER_ROWS: dict[int, int] = {
    0x01: 8,  # FSR14-1x, FSR14-4x
    0x02: 8,  # FSR14-2x
    0x03: 8,  # FMS14 (compared with PCT14)
    0x04: 12,  # FUD14
    0x05: 8,  # FUD14/800W
    0x06: 8,  # FSB14
    0x09: 8,  # F4SR14-LED
    0x0B: 8,  # FSR14M-2x
    0x0E: 8,  # FMZ14
    0x16: 8,  # FAE14SSR
    0x17: 8,  # FSR14SSR
}
_LAST_SENDER_ROWS: dict[int, int] = {0x0E: 54}  # FMZ14: something else follows
# (type code, memory rows) of a newer hardware version that keeps more settings before the
# senders: the FSB14 V5.2 (135 rows, ID table entry n is row n + 15), compared with PCT14.
_SENDER_ROWS_BY_SIZE: dict[tuple[int, int], int] = {(0x06, 135): 16}

# The FAM14's feedback list starts here: one bus address per byte, up to the first zero; only the
# confirmations of these addresses go out by radio. Compared with PCT14 on one FAM14.
_FEEDBACK_ROW = 32


class BusReadError(Exception):
    """The bus could not be read; code: "no_fam", "no_answer" or (writing) "other_bus"."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class Discovery:
    address: int
    addresses: int  # how many the device takes, one per channel
    memory_rows: int
    fam: bool
    model: bytes

    @property
    def model_code(self) -> str:
        return self.model.hex().upper()

    @property
    def model_name(self) -> str:
        """The Eltako type, empty when the code is not known."""
        kind = self.model[1]
        return _MODELS.get((kind, self.addresses)) or _MODELS.get((kind, None), "")

    @property
    def version(self) -> str:
        return f"{self.model[2] >> 4}.{self.model[2] & 0x0F}"

    @property
    def reads_senders(self) -> bool:
        """Whether its taught-in senders are read: only types whose memory layout is known."""
        return self.model[1] in _SENDER_ROWS


@dataclass(frozen=True)
class Sender:
    """A sender taught into an actuator: one row of its memory."""

    row: int
    id: int
    key: int  # which button of a wall switch
    function: int  # what the actuator does with it, numbered as PCT14 does
    # bit 0 = channel 1, 0 = not said; a one channel dimmer may hold its ramp speed here
    channels: int


@dataclass(frozen=True)
class Inventory:
    base_id: int
    fam: Discovery | None
    devices: tuple[Discovery, ...]
    silent: int  # addresses that gave no answer at all, not even "nothing there"
    # by device address; a device whose senders were not read (not asked for, unknown layout)
    # is not in it
    senders: Mapping[int, tuple[Sender, ...]] = field(default_factory=dict)
    incomplete: frozenset[int] = frozenset()  # addresses that stopped answering rows
    # by device address: row -> the bytes of every row read that is not empty, also the rows
    # before the first sender row (for diagnostics: the layouts are not confirmed)
    memory: Mapping[int, Mapping[int, bytes]] = field(default_factory=dict)
    # the FAM14's own rows that are not empty, read with the senders (its feedback list, and for
    # diagnostics)
    fam_memory: Mapping[int, bytes] = field(default_factory=dict)
    fam_complete: bool = True  # False: rows of the FAM14 were not answered
    # the addresses whose confirmations the FAM14 sends by radio; None: not known
    feedback_list: tuple[int, ...] | None = None


def _request(org: int, address: int, payload: bytes = bytes(8)) -> bytes:
    return esp2.Esp2Frame(
        hseq=esp2.HSeq.TCT,
        org=org,
        data=payload[:4],
        sender=int.from_bytes(payload[4:8], "big"),
        status=address,
    ).encode()


def lock_request() -> bytes:
    return _request(esp2.BUS_LOCK, 0xFF)


def unlock_request() -> bytes:
    return _request(esp2.BUS_LOCK, 0x00)


def discovery_request(address: int) -> bytes:
    return _request(esp2.BUS_DISCOVERY, address)


def memory_request(address: int, row: int) -> bytes:
    return _request(esp2.BUS_MEMORY, address, bytes(7) + bytes([row]))


def select_request(address: int) -> bytes:
    return _request(esp2.BUS_SELECT, address)


def write_request(row: int, data: bytes) -> bytes:
    """Write one memory row of the device selected before."""
    if len(data) != 8:
        raise ValueError("a memory row is 8 bytes")
    return _request(esp2.BUS_WRITE, row, data)


def _payload(frame: esp2.Esp2Frame) -> bytes:
    return frame.data + frame.sender.to_bytes(4, "big")


def parse_discovery(frame: esp2.Esp2Frame) -> Discovery | None:
    if frame.hseq != esp2.HSeq.RMT or frame.org != esp2.BUS_DISCOVERY or frame.status != 0:
        return None
    payload = _payload(frame)
    address, addresses, rows, flag = payload[:4]
    if flag == 0x0E:  # seen on the FDG14: twice as large on the bus as it says
        addresses *= 2
    return Discovery(address, addresses, rows, flag == 0x00, payload[4:8])


def _nothing_there(frame: esp2.Esp2Frame) -> bool:
    return frame.hseq == esp2.HSeq.RMT and frame.org == esp2.BUS_EMPTY


def _is_fam(frame: esp2.Esp2Frame) -> bool:
    found = parse_discovery(frame)
    return found is not None and found.fam


async def ask(
    request: Request, frame: bytes, match: Callable[[esp2.Esp2Frame], bool]
) -> esp2.Esp2Frame | None:
    for _ in range(ATTEMPTS):
        if (answer := await request(frame, match, TIMEOUT)) is not None:
            return answer
        await asyncio.sleep(SETTLE)
    return None


async def _lock(request: Request) -> None:
    """Lock the bus. After a restart the FAM14 first scans the bus (its own discovery requests,
    rising addresses) and answers late: as long as that scan moves on, no attempt is counted."""
    scanned = 0
    advanced = False

    def match(frame: esp2.Esp2Frame) -> bool:
        nonlocal scanned, advanced
        is_scan = frame.hseq == esp2.HSeq.TCT and frame.org == esp2.BUS_DISCOVERY
        if is_scan and frame.status > scanned:
            scanned, advanced = frame.status, True
        return _is_fam(frame)

    attempts = 0
    while attempts < LOCK_ATTEMPTS:
        advanced = False
        if await request(lock_request(), match, TIMEOUT) is not None:
            return
        attempts += not advanced
        await asyncio.sleep(LOCK_PAUSE)
    raise BusReadError("no_fam")


async def relock(request: Request) -> bool:
    """Send the lock request again inside a locked block; True when the FAM14 answered. The lock
    can be lost unnoticed: another program unlocks, the FAM14 restarts, the gateway reconnects."""
    return await ask(request, lock_request(), _is_fam) is not None


async def unlock(request: Request) -> bool:
    """Unlock the bus; True when the FAM14 confirmed it. Only cancellation is raised."""
    try:
        for _ in range(UNLOCK_ATTEMPTS):
            if await request(unlock_request(), _is_fam, TIMEOUT) is not None:
                return True
            await asyncio.sleep(LOCK_PAUSE)
    except Exception as err:  # noqa: BLE001  # the caller must hear of it
        _LOGGER.warning("Bus could not be unlocked (%s); restart the FAM14 if needed", err)
        return False
    _LOGGER.warning("The FAM14 did not confirm the unlock; restart it if the LEDs stay green")
    return False


async def discover(request: Request, address: int) -> tuple[Discovery | None, bool]:
    """(the device at an address, whether anything answered)."""

    def match(frame: esp2.Esp2Frame) -> bool:
        if _nothing_there(frame):
            return True
        found = parse_discovery(frame)
        return found is not None and found.address == address

    answer = await ask(request, discovery_request(address), match)
    if answer is None:
        return None, False
    return parse_discovery(answer), True


@asynccontextmanager
async def bus_locked(
    request: Request, on_unlock_failed: Callable[[], None] | None = None
) -> AsyncIterator[None]:
    """Lock the bus for the block and unlock it again, also on errors and on cancellation.
    No radio command is executed while the bus is locked."""
    try:
        await _lock(request)
        yield
    finally:
        # also after a failed lock: the FAM14 may have locked and its answer got lost
        unlocking = asyncio.ensure_future(unlock(request))
        try:
            await asyncio.shield(unlocking)
        except asyncio.CancelledError:  # cancelled again: the unlock still goes out
            await unlocking
            raise
        finally:
            if unlocking.done() and not unlocking.cancelled() and not unlocking.result():
                if on_unlock_failed is not None:
                    on_unlock_failed()


def feedback_list(
    memory: Mapping[int, bytes], memory_rows: int, *, complete: bool
) -> tuple[int, ...] | None:
    """The addresses in a FAM14's feedback list, from its memory rows that are not empty
    (complete: every row was answered); None when it cannot be told."""
    listed: list[int] = []
    for row in range(_FEEDBACK_ROW, memory_rows + 1):
        if (value := memory.get(row)) is None:
            if not complete:
                return None
            value = bytes(8)
        for address in value:
            if not address:
                return tuple(listed)
            if address > LAST_ADDRESS:
                return None
            if address in listed:
                return None
            listed.append(address)
    return None


async def _read_feedback_rows(request: Request, rows: int) -> tuple[dict[int, bytes], bool]:
    """(the rows of the feedback list that are not empty, up to the one that ends it, whether
    every row asked for was answered)."""
    memory: dict[int, bytes] = {}
    for row in range(_FEEDBACK_ROW, rows + 1):

        def match(frame: esp2.Esp2Frame, row: int = row) -> bool:
            return (
                frame.hseq == esp2.HSeq.RMT and frame.org == esp2.BUS_MEMORY and frame.status == row
            )

        answer = await ask(request, memory_request(FAM_ADDRESS, row), match)
        if answer is None:
            return memory, False
        value = bytes(_payload(answer))
        if any(value):
            memory[row] = value
        if 0 in value:
            break
    return memory, True


def _believed(listed: tuple[int, ...] | None, devices: list[Discovery]) -> tuple[int, ...] | None:
    """A list none of whose addresses has a device is another memory layout, not a list."""
    if not listed:
        return listed
    found = {d.address + n for d in devices for n in range(max(d.addresses, 1))}
    return listed if found.intersection(listed) else None


async def _read_senders(
    request: Request, device: Discovery, first: int
) -> tuple[tuple[Sender, ...], dict[int, bytes], bool]:
    """(the senders in a device's memory, its rows that are not empty, whether every row was
    read). Senders count from row `first`; the rows before it are only kept as they are."""
    memory: dict[int, bytes] = {}
    senders: list[Sender] = []
    last = min(device.memory_rows, _LAST_SENDER_ROWS.get(device.model[1], device.memory_rows))
    row = 0
    while row <= last:

        def match(frame: esp2.Esp2Frame, row: int = row) -> bool:
            return (
                frame.hseq == esp2.HSeq.RMT and frame.org == esp2.BUS_MEMORY and frame.status == row
            )

        answer = await ask(request, memory_request(device.address, row), match)
        if answer is None:
            if row < first:  # only kept for diagnostics: go on with the sender rows
                row = first
                continue
            # not every further row is waited for: the bus stays locked meanwhile
            return tuple(senders), memory, False
        value = _payload(answer)
        if any(value):
            memory[row] = bytes(value)
        if row >= first and (sender := int.from_bytes(value[:4], "big")):
            senders.append(Sender(row, sender, value[4], value[5], value[6]))
        row += 1
    return tuple(senders), memory, True


async def _read_fam_memory(request: Request, rows: int) -> tuple[dict[int, bytes], bool]:
    """(the FAM14's memory rows that are not empty, whether every row was answered)."""
    memory: dict[int, bytes] = {}
    complete = True
    missed = 0
    for row in range(min(rows, 0xFF) + 1):

        def match(frame: esp2.Esp2Frame, row: int = row) -> bool:
            return (
                frame.hseq == esp2.HSeq.RMT and frame.org == esp2.BUS_MEMORY and frame.status == row
            )

        answer = await ask(request, memory_request(FAM_ADDRESS, row), match)
        if answer is None:
            complete = False
            missed += 1
            if missed == FAM_MISSES:  # the bus stays locked meanwhile
                break
            continue
        missed = 0
        value = _payload(answer)
        if any(value):
            memory[row] = bytes(value)
    return memory, complete


async def read_bus(
    request: Request,
    *,
    progress: Progress | None = None,
    on_unlock_failed: Callable[[], None] | None = None,
    with_senders: bool = False,
    on_devices: Callable[[Inventory], None] | None = None,
    sender_progress: SenderProgress | None = None,
) -> Inventory:
    """Lock the bus, read the base ID and the device list (with_senders: also what is taught
    into the actuators and every memory row of the FAM14, which takes far longer), and unlock it
    again (also on errors and on cancellation). No radio command is executed while the bus is
    locked."""
    async with bus_locked(request, on_unlock_failed):

        def base_row(frame: esp2.Esp2Frame) -> bool:
            return (
                frame.hseq == esp2.HSeq.RMT
                and frame.org == esp2.BUS_MEMORY
                and frame.status == BASE_ID_ROW
            )

        row = await ask(request, memory_request(FAM_ADDRESS, BASE_ID_ROW), base_row)
        if row is None:
            raise BusReadError("no_answer")
        fam, _ = await discover(request, FAM_ADDRESS)

        devices: list[Discovery] = []
        silent = 0
        address = 1
        while address <= LAST_ADDRESS:
            if progress is not None:
                progress(address, len(devices))
            found, answered = await discover(request, address)
            silent += not answered
            if found is not None and not found.fam:
                devices.append(found)
                address += max(found.addresses, 1)
            else:
                address += 1
        found_all = Inventory(int.from_bytes(_payload(row)[:4], "big"), fam, tuple(devices), silent)
        if fam is not None:
            read = _read_fam_memory if with_senders else _read_feedback_rows
            own, complete = await read(request, fam.memory_rows)
            listed = feedback_list(own, fam.memory_rows, complete=complete)
            found_all = replace(found_all, feedback_list=_believed(listed, devices))
            if with_senders:
                found_all = replace(found_all, fam_memory=own, fam_complete=complete)
        if not with_senders:
            return found_all
        if on_devices is not None:
            on_devices(found_all)  # kept also when reading the senders is stopped or fails
        readable = [
            (d, _SENDER_ROWS_BY_SIZE.get((d.model[1], d.memory_rows), _SENDER_ROWS[d.model[1]]))
            for d in devices
            if d.reads_senders
        ]
        senders: dict[int, tuple[Sender, ...]] = {}
        incomplete: set[int] = set()
        memory: dict[int, dict[int, bytes]] = {}
        for index, (device, first) in enumerate(readable, 1):
            if sender_progress is not None:
                sender_progress(index, [d.address for d, _ in readable], senders)
            senders[device.address], memory[device.address], complete = await _read_senders(
                request, device, first
            )
            if not complete:
                incomplete.add(device.address)
        return replace(found_all, senders=senders, incomplete=frozenset(incomplete), memory=memory)
