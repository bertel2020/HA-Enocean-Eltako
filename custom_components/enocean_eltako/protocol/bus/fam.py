"""Read the Eltako series 14 bus through the FAM14: base ID and device list. Read only.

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
  four bytes of row 1.
- ORG F8: nothing there.

Nothing here writes to a memory: the write commands of the bus are not implemented.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from .. import esp2

_LOGGER = logging.getLogger(__name__)

FAM_ADDRESS = 255
LAST_ADDRESS = 126
BASE_ID_ROW = 1

LOCK_ATTEMPTS = 20
ATTEMPTS = 3
TIMEOUT = 0.5  # seconds per attempt
LOCK_PAUSE = 0.2  # the FAM14 may still be busy with a polling round

# (request frame, is this the answer?, timeout) -> the answer, None on timeout
Request = Callable[
    [bytes, Callable[[esp2.Esp2Frame], bool], float], Awaitable["esp2.Esp2Frame | None"]
]
Progress = Callable[[int, int], None]  # address asked, devices found so far

# (type bytes of the model, addresses or None for any) -> Eltako type name
_MODELS: dict[tuple[str, int | None], str] = {
    ("0401", 1): "FSR14-1x",
    ("0401", 4): "FSR14-4x",
    ("0402", None): "FSR14-2x",
    ("040B", None): "FSR14M-2x",
    ("0409", None): "F4SR14-LED",
    ("0404", None): "FUD14",
    ("0405", None): "FUD14/800W",
    ("0406", None): "FSB14",
    ("0506", None): "FSB14",
    ("0407", None): "FSG14/1-10V",
    ("040E", None): "FMZ14",
    ("0416", None): "FAE14SSR",
    ("0418", 2): "FHK14",
    ("0418", 4): "F4HK14",
    ("041A", None): "FWG14MS",
    ("0434", None): "FDG14",
    ("0482", None): "FD2G14",
    ("0466", None): "FWZ14",
    ("0467", None): "F3Z14D",
    ("04A0", None): "FTD14",
    ("04FE", None): "FGW14-USB",
    ("0515", None): "FMSR14",
    ("0714", None): "FSU14",
    ("07FF", None): "FAM14",
    ("08FF", None): "FAM14",
}


class BusReadError(Exception):
    """The bus could not be read; code: "no_fam" or "no_answer"."""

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
        kind = self.model_code[:4]
        return _MODELS.get((kind, self.addresses)) or _MODELS.get((kind, None), "")

    @property
    def version(self) -> str:
        return f"{self.model[2] >> 4}.{self.model[2] & 0x0F}"


@dataclass(frozen=True)
class Inventory:
    base_id: int
    fam: Discovery | None
    devices: tuple[Discovery, ...]
    silent: int  # addresses that gave no answer at all, not even "nothing there"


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


async def _ask(
    request: Request, frame: bytes, match: Callable[[esp2.Esp2Frame], bool]
) -> esp2.Esp2Frame | None:
    for _ in range(ATTEMPTS):
        if (answer := await request(frame, match, TIMEOUT)) is not None:
            return answer
    return None


async def _lock(request: Request) -> None:
    for _ in range(LOCK_ATTEMPTS):
        if await request(lock_request(), _is_fam, TIMEOUT) is not None:
            return
        await asyncio.sleep(LOCK_PAUSE)
    raise BusReadError("no_fam")


async def _unlock(request: Request) -> None:
    """Never raises: it runs after a failure too."""
    try:
        for _ in range(LOCK_ATTEMPTS):
            if await request(unlock_request(), _is_fam, TIMEOUT) is not None:
                return
            await asyncio.sleep(LOCK_PAUSE)
    except (OSError, TimeoutError) as err:
        _LOGGER.warning("Bus could not be unlocked (%s); restart the FAM14 if needed", err)
        return
    _LOGGER.warning("The FAM14 did not confirm the unlock; restart it if the LEDs stay green")


async def _discover(request: Request, address: int) -> tuple[Discovery | None, bool]:
    """(the device at an address, whether anything answered)."""

    def match(frame: esp2.Esp2Frame) -> bool:
        if _nothing_there(frame):
            return True
        found = parse_discovery(frame)
        return found is not None and found.address == address

    answer = await _ask(request, discovery_request(address), match)
    if answer is None:
        return None, False
    return parse_discovery(answer), True


async def read_bus(request: Request, *, progress: Progress | None = None) -> Inventory:
    """Lock the bus, read the base ID and the device list, and unlock it again (also on errors
    and on cancellation). No radio command is executed while the bus is locked."""
    try:
        await _lock(request)

        def base_row(frame: esp2.Esp2Frame) -> bool:
            return (
                frame.hseq == esp2.HSeq.RMT
                and frame.org == esp2.BUS_MEMORY
                and frame.status == BASE_ID_ROW
            )

        row = await _ask(request, memory_request(FAM_ADDRESS, BASE_ID_ROW), base_row)
        if row is None:
            raise BusReadError("no_answer")
        fam, _ = await _discover(request, FAM_ADDRESS)

        devices: list[Discovery] = []
        silent = 0
        address = 1
        while address <= LAST_ADDRESS:
            if progress is not None:
                progress(address, len(devices))
            found, answered = await _discover(request, address)
            silent += not answered
            if found is not None and not found.fam:
                devices.append(found)
                address += max(found.addresses, 1)
            else:
                address += 1
        return Inventory(int.from_bytes(_payload(row)[:4], "big"), fam, tuple(devices), silent)
    finally:
        # also after a failed lock: the FAM14 may have locked and its answer got lost
        await _unlock(request)
