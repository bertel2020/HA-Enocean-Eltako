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
