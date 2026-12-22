"""A simulated FAM14 bus, as protocol/bus/fam.py expects it. Synthetic: not a capture."""

from __future__ import annotations

from custom_components.enocean_eltako.protocol import esp2

BASE_ID = 0xFF9A1C80


def reply(org: int, address: int, payload: bytes) -> esp2.Esp2Frame:
    return esp2.Esp2Frame(
        esp2.HSeq.RMT, org, payload[:4], int.from_bytes(payload[4:8], "big"), address
    )


class FakeBus:
    def __init__(self) -> None:
        # address -> (addresses, memory rows, flag byte, model)
        self.devices = {
            1: (4, 127, 0x08, bytes((0x04, 0x01, 0x25, 0x00))),  # FSR14-4x
            7: (2, 127, 0x08, bytes((0x04, 0x06, 0x12, 0x00))),  # FSB14
        }
        self.fam = True
        self.fam_rows = 8  # a real FAM14 says 127
        self.locked = False
        self.silent: set[int] = set()  # addresses that answer nothing at all
        # (address, row) -> the eight bytes of a device's memory; other rows are empty
        self.memory: dict[tuple[int, int], bytes] = {}
        self.dead_rows: set[tuple[int, int]] = set()
        self.requests: list[esp2.Esp2Frame] = []
        self.selected: int | None = None  # the address to write to; lost with the lock
        self.ignore_writes = False  # writes are answered but not stored
        self.writes: list[tuple[int, int, bytes]] = []  # (address, row, the eight bytes)

    def answer(self, frame: esp2.Esp2Frame) -> esp2.Esp2Frame | None:
        if frame.hseq != esp2.HSeq.TCT or frame.org < esp2.BUS_DISCOVERY:
            return None
        self.requests.append(frame)
        fam = reply(
            esp2.BUS_DISCOVERY, 0, bytes((255, 1, self.fam_rows, 0x00, 0x07, 0xFF, 0x11, 0x00))
        )
        if not self.fam:
            return None
        if frame.org == esp2.BUS_LOCK:
            self.locked = frame.status == 0xFF
            self.selected = None
            return fam
        if frame.org == esp2.BUS_SELECT:
            present = frame.status == 255 or frame.status in self.devices
            if not present or frame.status in self.silent:
                return None
            self.selected = frame.status
            return reply(esp2.BUS_SELECT, frame.status, bytes(8))
        if frame.org == esp2.BUS_WRITE:
            if not self.locked or self.selected is None:
                return None
            value = frame.data + frame.sender.to_bytes(4, "big")
            self.writes.append((self.selected, frame.status, value))
            if not self.ignore_writes:
                self.memory[self.selected, frame.status] = value
            return reply(esp2.BUS_WRITE, frame.status, value)
        if frame.org == esp2.BUS_MEMORY:
            row = frame.sender & 0xFF
            if (frame.status, row) in self.dead_rows:
                return None
            if frame.status == 255 and row == 1:
                value = BASE_ID.to_bytes(4, "big") + bytes(4)
            else:
                value = self.memory.get((frame.status, row), bytes(8))
            return reply(esp2.BUS_MEMORY, row, value)
        if frame.status in self.silent:
            return None
        if frame.status == 255:
            return fam
        if (device := self.devices.get(frame.status)) is None:
            return reply(esp2.BUS_EMPTY, 0, bytes(8))
        addresses, rows, flag, model = device
        return reply(esp2.BUS_DISCOVERY, 0, bytes((frame.status, addresses, rows, flag)) + model)

    async def request(self, raw: bytes, match, timeout: float) -> esp2.Esp2Frame | None:
        """The request function read_bus() wants."""
        (frame,) = esp2.Esp2Decoder().feed(raw)
        answer = self.answer(frame)
        return answer if answer is not None and match(answer) else None
