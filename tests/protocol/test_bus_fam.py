"""Reading the bus through the FAM14 against a simulated bus (no hardware capture)."""

from __future__ import annotations

import asyncio

import pytest

from custom_components.enocean_eltako.protocol import esp2
from custom_components.enocean_eltako.protocol.bus import fam

from ..fake_bus import BASE_ID, FakeBus


@pytest.fixture(autouse=True)
def _no_waiting(monkeypatch) -> None:
    monkeypatch.setattr(fam, "LOCK_PAUSE", 0)
    monkeypatch.setattr(fam, "SETTLE", 0)


def test_requests_are_laid_out_as_bus_frames() -> None:
    # A5 5A, TCT header AB, ORG, 8 payload bytes, address, checksum
    assert fam.lock_request().hex() == "a55aabff0000000000000000ffa9"
    assert fam.unlock_request().hex() == "a55aabff000000000000000000aa"
    assert fam.memory_request(255, 1).hex() == "a55aabf10000000000000001ff9c"
    assert fam.discovery_request(5).hex() == "a55aabf0000000000000000005a0"


async def test_reads_base_id_and_devices_and_unlocks() -> None:
    bus = FakeBus()
    progress: list[tuple[int, int]] = []
    inventory = await fam.read_bus(bus.request, progress=lambda *a: progress.append(a))
    assert inventory.base_id == BASE_ID
    assert inventory.fam is not None and inventory.fam.model_name == "FAM14"
    assert [(d.address, d.addresses, d.model_name) for d in inventory.devices] == [
        (1, 4, "FSR14-4x"),
        (7, 2, "FSB14"),
    ]
    assert inventory.devices[0].version == "2.5"
    assert inventory.silent == 0
    assert not bus.locked
    asked = [f.status for f in bus.requests if f.org == esp2.BUS_DISCOVERY]
    assert 2 not in asked and 8 not in asked  # channels of a device are not asked again
    assert asked[-1] == 126 and progress[-1] == (126, 2)
    # nothing but lock, discovery and memory read goes out
    assert {f.org for f in bus.requests} == {esp2.BUS_LOCK, esp2.BUS_DISCOVERY, esp2.BUS_MEMORY}


async def test_silent_addresses_are_counted() -> None:
    bus = FakeBus()
    bus.silent = {20, 21}
    assert (await fam.read_bus(bus.request)).silent == 2


def test_model_names_and_odd_flags() -> None:
    def discovery(addresses: int, flag: int, model: str) -> fam.Discovery:
        payload = bytes((9, addresses, 127, flag)) + bytes.fromhex(model)
        frame = esp2.Esp2Frame(
            esp2.HSeq.RMT, esp2.BUS_DISCOVERY, payload[:4], int.from_bytes(payload[4:], "big")
        )
        found = fam.parse_discovery(frame)
        assert found is not None
        return found

    assert discovery(1, 0x08, "04010000").model_name == "FSR14-1x"
    assert discovery(8, 0x0E, "04340000").addresses == 16
    assert discovery(2, 0x08, "040F0000").model_name == "FHK14"
    assert discovery(2, 0x08, "04180000").model_name == "F4HK14"
    assert discovery(1, 0x08, "04690000").model_name == "FSDG14"
    unknown = discovery(1, 0x08, "99990000")
    assert unknown.model_name == "" and unknown.model_code == "99990000"


async def test_without_a_fam14_nothing_is_read() -> None:
    bus = FakeBus()
    bus.fam = False
    with pytest.raises(fam.BusReadError) as err:
        await fam.read_bus(bus.request)
    assert err.value.code == "no_fam"
    assert {f.org for f in bus.requests} == {esp2.BUS_LOCK}


async def test_cancelling_unlocks_the_bus() -> None:
    bus = FakeBus()
    reached = asyncio.Event()

    async def request(raw, match, timeout):
        if bus.locked and raw == fam.discovery_request(20):
            reached.set()
            await asyncio.sleep(60)
        return await bus.request(raw, match, timeout)

    task = asyncio.create_task(fam.read_bus(request))
    await reached.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert not bus.locked


async def test_a_lost_connection_is_passed_on() -> None:
    async def request(raw, match, timeout):
        raise ConnectionError("gone")

    with pytest.raises(ConnectionError):
        await fam.read_bus(request)


async def test_the_lock_waits_while_the_fam14_scans_the_bus() -> None:
    bus = FakeBus()
    scanning = fam.LOCK_ATTEMPTS * 2  # longer than the attempts alone would last
    asked = 0

    async def request(raw, match, timeout):
        nonlocal asked
        if raw == fam.lock_request() and asked < scanning:
            asked += 1
            # the FAM14's own discovery request, seen on the line while it does not answer yet
            (frame,) = esp2.Esp2Decoder().feed(fam.discovery_request(asked))
            assert not match(frame)
            return None
        return await bus.request(raw, match, timeout)

    assert (await fam.read_bus(request)).base_id == BASE_ID


async def test_an_unconfirmed_unlock_is_reported() -> None:
    bus = FakeBus()
    failed: list[bool] = []

    async def request(raw, match, timeout):
        if raw == fam.unlock_request():
            raise ConnectionError("cable gone")
        return await bus.request(raw, match, timeout)

    await fam.read_bus(request, on_unlock_failed=lambda: failed.append(True))
    assert failed == [True] and bus.locked


async def test_a_second_cancel_does_not_stop_the_unlock() -> None:
    bus = FakeBus()
    reading, unlocking, go = asyncio.Event(), asyncio.Event(), asyncio.Event()

    async def request(raw, match, timeout):
        if raw == fam.discovery_request(20):
            reading.set()
            await asyncio.sleep(60)
        if raw == fam.unlock_request():
            unlocking.set()
            await go.wait()
        return await bus.request(raw, match, timeout)

    task = asyncio.create_task(fam.read_bus(request))
    await reading.wait()
    task.cancel()
    await unlocking.wait()
    task.cancel()
    await asyncio.sleep(0)
    go.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert not bus.locked


async def test_nothing_is_asked_right_after_an_unanswered_attempt(monkeypatch) -> None:
    pauses: list[float] = []
    real_sleep = asyncio.sleep

    async def sleep(seconds: float) -> None:
        pauses.append(seconds)
        await real_sleep(0)

    monkeypatch.setattr(fam, "SETTLE", 0.3)
    monkeypatch.setattr(fam.asyncio, "sleep", sleep)
    bus = FakeBus()
    bus.silent = {20}
    await fam.read_bus(bus.request)
    assert pauses.count(0.3) == fam.ATTEMPTS


def _entry(sender: int, key: int, function: int, channels: int) -> bytes:
    return sender.to_bytes(4, "big") + bytes((key, function, channels, 0))


async def test_taught_in_senders_are_read_only_when_asked_for() -> None:
    bus = FakeBus()
    bus.memory[1, 8] = _entry(0xFFB74481, 0, 51, 1)
    bus.memory[1, 127] = _entry(0x00112233, 5, 3, 6)  # the last row counts too
    bus.memory[7, 7] = _entry(0x0000173B, 0, 0, 0)  # FSB14: before its senders, not one
    bus.memory[7, 9] = _entry(0xFFB744DD, 0, 31, 1)  # PCT14 entry 2 (V2.1 in the field)
    bus.memory[7, 16] = _entry(0x00112233, 5, 2, 3)

    assert (await fam.read_bus(bus.request)).senders == {}
    assert all(f.org != esp2.BUS_MEMORY or f.status == 255 for f in bus.requests)

    inventory = await fam.read_bus(bus.request, with_senders=True)
    assert inventory.senders == {
        1: (fam.Sender(8, 0xFFB74481, 0, 51, 1), fam.Sender(127, 0x00112233, 5, 3, 6)),
        7: (fam.Sender(9, 0xFFB744DD, 0, 31, 1), fam.Sender(16, 0x00112233, 5, 2, 3)),
    }
    assert not inventory.incomplete
    assert not bus.locked


async def test_a_device_that_stops_answering_rows_is_marked() -> None:
    bus = FakeBus()
    bus.devices[9] = (1, 127, 0x08, bytes((0x04, 0x67, 0x10, 0x00)))  # F3Z14D: layout unknown
    bus.memory[1, 8] = _entry(0xFFB74481, 0, 51, 1)
    bus.dead_rows.add((1, 9))
    listed: list[fam.Inventory] = []
    steps: list[tuple[int, int, int]] = []

    inventory = await fam.read_bus(
        bus.request,
        with_senders=True,
        on_devices=listed.append,
        sender_progress=lambda index, readable, senders: steps.append(
            (readable[index - 1], index, len(readable))
        ),
    )
    assert [d.address for d in listed[0].devices] == [1, 7, 9] and not listed[0].senders
    assert steps == [(1, 1, 2), (7, 2, 2)]
    # the F3Z14D at 9 is left out: the panel names it as a device whose senders are not read
    assert [d.reads_senders for d in listed[0].devices] == [True, True, False]

    assert inventory.senders[1] == (fam.Sender(8, 0xFFB74481, 0, 51, 1),)
    assert inventory.incomplete == {1}
    # rows 0 to 8 answer, row 9 is asked for again and again
    assert sum(f.org == esp2.BUS_MEMORY and f.status == 1 for f in bus.requests) == 9 + fam.ATTEMPTS
    assert inventory.memory[1] == {8: _entry(0xFFB74481, 0, 51, 1)}
    assert 9 not in inventory.senders
    assert 7 in inventory.senders  # the next device is still read


async def test_a_silent_row_before_the_senders_does_not_lose_them() -> None:
    bus = FakeBus()
    bus.memory[1, 8] = _entry(0xFFB74481, 0, 51, 1)
    bus.dead_rows.add((1, 2))

    inventory = await fam.read_bus(bus.request, with_senders=True)

    assert inventory.senders[1] == (fam.Sender(8, 0xFFB74481, 0, 51, 1),)
    assert not inventory.incomplete
    # rows 0 and 1, row 2 again and again, then on from the first sender row
    rows = [f.sender & 0xFF for f in bus.requests if f.org == esp2.BUS_MEMORY and f.status == 1]
    assert rows[: 2 + fam.ATTEMPTS + 1] == [0, 1, *[2] * fam.ATTEMPTS, 8]


async def test_an_fmz14_is_read_only_up_to_its_last_sender_row() -> None:
    bus = FakeBus()
    bus.devices = {1: (1, 127, 0x08, bytes((0x04, 0x0E, 0x10, 0x00)))}
    bus.memory[1, 54] = _entry(0x00112233, 0, 51, 1)
    bus.memory[1, 55] = _entry(0x00445566, 0, 0, 0)

    inventory = await fam.read_bus(bus.request, with_senders=True)

    assert [s.row for s in inventory.senders[1]] == [54]


async def test_the_memory_of_the_fam14_is_read_with_the_senders() -> None:
    bus = FakeBus()  # its FAM14 reports 8 memory rows
    bus.memory[255, 0] = bytes((1, 2, 3, 4, 5, 6, 7, 8))
    bus.memory[255, 8] = bytes((0, 62, 0, 0, 0, 0, 0, 0))
    bus.memory[255, 9] = bytes((9,) * 8)  # beyond the rows it reports

    assert (await fam.read_bus(bus.request)).fam_memory == {}

    listed: list[fam.Inventory] = []
    inventory = await fam.read_bus(bus.request, with_senders=True, on_devices=listed.append)
    assert inventory.fam_memory == {
        0: bytes((1, 2, 3, 4, 5, 6, 7, 8)),
        1: BASE_ID.to_bytes(4, "big") + bytes(4),
        8: bytes((0, 62, 0, 0, 0, 0, 0, 0)),
    }
    assert inventory.fam_complete
    assert listed[0].fam_memory == inventory.fam_memory  # kept when reading senders is stopped


async def test_unanswered_fam14_rows_are_noted_and_do_not_stop_the_reading() -> None:
    bus = FakeBus()
    bus.memory[1, 8] = _entry(0xFFB74481, 0, 51, 1)
    bus.dead_rows.update((255, row) for row in range(3, 9))

    inventory = await fam.read_bus(bus.request, with_senders=True)

    assert not inventory.fam_complete
    assert inventory.senders[1] == (fam.Sender(8, 0xFFB74481, 0, 51, 1),)
    # given up after some rows in a row, not every row is waited for with the bus locked
    asked = {f.sender & 0xFF for f in bus.requests if f.org == esp2.BUS_MEMORY and f.status == 255}
    assert max(asked) == 2 + fam.FAM_MISSES
