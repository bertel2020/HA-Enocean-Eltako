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
