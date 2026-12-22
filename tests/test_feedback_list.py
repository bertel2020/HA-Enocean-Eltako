"""The FAM14's feedback list: the bus addresses whose confirmations it sends by radio."""

from custom_components.enocean_eltako.protocol import esp2
from custom_components.enocean_eltako.protocol.bus import fam
from custom_components.enocean_eltako.protocol.bus.fam import feedback_list, read_bus

from .fake_bus import FakeBus

# rows 32-39 of a FAM14, the list compared entry by entry with what PCT14 shows for it
ROWS = {
    row: bytes.fromhex(value)
    for row, value in enumerate(
        (
            "0103040506070809",
            "0A0B0C0D0E0F1011",
            "1213141516171819",
            "1A1B1C1D1E1F2022",
            "24262728292A2D2E",
            "2F30313233343536",
            "3738393A3B3C3D40",
            "4546004546000000",  # after the end: left over, not part of the list
        ),
        32,
    )
}
PCT14 = (1, *range(3, 33), 34, 36, *range(38, 43), *range(45, 62), 64, 69, 70)


def test_the_list_reads_as_pct14_shows_it() -> None:
    assert len(PCT14) == 58
    assert feedback_list(ROWS, 127, complete=True) == PCT14


def test_an_empty_row_that_was_read_ends_the_list() -> None:
    assert feedback_list({}, 127, complete=True) == ()
    assert feedback_list({32: ROWS[32]}, 127, complete=True) == (1, 3, 4, 5, 6, 7, 8, 9)


def test_unknown_when_it_cannot_be_told() -> None:
    assert feedback_list({32: ROWS[32]}, 127, complete=False) is None  # a row not answered
    assert feedback_list({}, 8, complete=True) is None  # the list rows were never read
    assert feedback_list({32: bytes((1, 200, 0, 0, 0, 0, 0, 0))}, 127, complete=True) is None


def _bus(*listed: int) -> FakeBus:
    """A bus with channels at 1-4 and 7-8 whose FAM14 holds this list."""
    bus = FakeBus()
    bus.fam_rows = 127
    data = bytes(listed) + bytes(8 - len(listed) % 8)
    for n in range(0, len(data), 8):
        bus.memory[255, 32 + n // 8] = data[n : n + 8]
    return bus


def _rows_asked(bus: FakeBus) -> list[int]:
    return [f.sender & 0xFF for f in bus.requests if f.org == esp2.BUS_MEMORY and f.status == 255]


async def test_the_quick_reading_reads_the_list_and_no_further_rows() -> None:
    bus = _bus(1, 2, 3, 4, 7, 8, 9, 10)  # ends right at the end of a row
    inventory = await read_bus(bus.request)
    assert inventory.feedback_list == (1, 2, 3, 4, 7, 8, 9, 10)
    assert _rows_asked(bus) == [1, 32, 33]  # row 1: the base ID
    assert not bus.locked


async def test_the_long_reading_has_the_list_too() -> None:
    inventory = await read_bus(_bus(1, 7).request, with_senders=True)
    assert inventory.feedback_list == (1, 7)


async def test_a_row_that_stays_unanswered_makes_the_list_unknown(monkeypatch) -> None:
    monkeypatch.setattr(fam, "TIMEOUT", 0.01)
    monkeypatch.setattr(fam, "SETTLE", 0)
    bus = _bus(1, 2, 3, 4, 7, 8, 9, 10)
    bus.dead_rows = {(255, 33)}
    assert (await read_bus(bus.request)).feedback_list is None
    assert not bus.locked


async def test_a_list_that_fits_no_device_is_not_believed() -> None:
    assert (await read_bus(_bus(90, 91).request)).feedback_list is None
    assert (await read_bus(_bus().request)).feedback_list == ()


def test_an_address_listed_twice_is_not_a_list() -> None:
    assert feedback_list({32: bytes((1, 1, 0, 0, 0, 0, 0, 0))}, 127, complete=True) is None
