"""Sender ID pool (E3): IDs are handed out, never typed in by hand.

Radio gateways send only from base ID + 1...127 (TCM limit; the base ID itself is not
handed out). Bus groups use a freely chosen
range, default 00-00-B0-00 ... 00-00-B0-7F, entered into the actuators with PCT14.
A released ID stays blocked until its teach-out is confirmed, so it cannot be handed to a new
device while an old actuator still reacts to it. The device that had it may take it back.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from enum import StrEnum
from itertools import islice
from typing import Any

from .ids import format_id, parse_id

POOL_SIZE = 128  # bus groups
RADIO_POOL_SIZE = 127  # base ID + 1 ... + 127
BUS_POOL_START = 0x0000B000


EXTERNAL = "external"  # owner of an ID another system sends from: kept free, no teach-out


class SenderState(StrEnum):
    ASSIGNED = "assigned"
    BLOCKED = "blocked"  # released, teach-out not yet confirmed


class SenderIdError(ValueError):
    """An ID cannot be assigned; reason is a translation key."""

    def __init__(self, sender: int, reason: str) -> None:
        super().__init__(f"{format_id(sender)}: {reason}")
        self.sender = sender
        self.reason = reason


@dataclass(frozen=True, slots=True)
class Allocation:
    owner: str  # e.g. subentry ID + sender profile
    state: SenderState = SenderState.ASSIGNED


class SenderPool:
    """IDs start ... start + size - 1 of one gateway or bus group."""

    def __init__(
        self,
        start: int,
        size: int = POOL_SIZE,
        *,
        is_taken_elsewhere: Callable[[int], bool] = lambda _: False,
    ) -> None:
        self.start = start
        self.size = size
        self._taken_elsewhere = is_taken_elsewhere
        self._allocations: dict[int, Allocation] = {}

    def __contains__(self, sender: int) -> bool:
        return self.start <= sender < self.start + self.size

    def get(self, sender: int) -> Allocation | None:
        return self._allocations.get(sender)

    def allocations(self) -> list[tuple[int, Allocation]]:
        return sorted(self._allocations.items())

    def owner_ids(self, owner: str) -> list[int]:
        return sorted(s for s, a in self._allocations.items() if a.owner == owner)

    def next_free(self) -> int | None:
        for sender in range(self.start, self.start + self.size):
            if self._is_free(sender):
                return sender
        return None

    def free_ids(self, limit: int) -> list[int]:
        """The next free IDs, at most limit."""
        free = (s for s in range(self.start, self.start + self.size) if self._is_free(s))
        return list(islice(free, limit))

    def free_count(self) -> int:
        return sum(self._is_free(s) for s in range(self.start, self.start + self.size))

    def allocate(self, owner: str) -> int:
        """Assign the next free ID; raises SenderIdError('pool_exhausted')."""
        if (sender := self.next_free()) is None:
            raise SenderIdError(self.start, "pool_exhausted")
        self._allocations[sender] = Allocation(owner)
        return sender

    def assign(self, sender: int, owner: str) -> None:
        """Assign a chosen ID (e.g. kept from the old integration)."""
        if sender not in self:
            raise SenderIdError(sender, "out_of_range")
        current = self._allocations.get(sender)
        # a blocked ID goes back to the device that had it: its actuator still knows it
        if current is not None and current.state is SenderState.BLOCKED and current.owner != owner:
            raise SenderIdError(sender, "blocked")
        if (current is not None and current.owner != owner) or (
            current is None and self._taken_elsewhere(sender)
        ):
            raise SenderIdError(sender, "in_use")
        self._allocations[sender] = Allocation(owner)

    def release(self, sender: int) -> None:
        """Owner removed: block the ID until the teach-out is confirmed."""
        current = self._allocations.get(sender)
        if current is not None and current.state is SenderState.ASSIGNED:
            self._allocations[sender] = Allocation(current.owner, SenderState.BLOCKED)

    def reserve_external(self, sender: int) -> None:
        """Keep an ID free of our own senders because another system (a legacy one) uses it."""
        self.assign(sender, EXTERNAL)

    def release_external(self, sender: int) -> None:
        """Hand an ID kept for another system back; no teach-out, we never taught it anywhere."""
        current = self._allocations.get(sender)
        if current is not None and current.owner == EXTERNAL:
            del self._allocations[sender]

    def restore(self, sender: int, allocation: Allocation | None) -> None:
        """Put an ID back exactly as it was (a rolled-back change); None: it was not allocated."""
        if allocation is None:
            self._allocations.pop(sender, None)
        else:
            self._allocations[sender] = allocation

    def confirm_teach_out(self, sender: int) -> None:
        current = self._allocations.get(sender)
        if current is not None and current.state is SenderState.BLOCKED:
            del self._allocations[sender]

    def is_free(self, sender: int) -> bool:
        return self._is_free(sender)

    def _is_free(self, sender: int) -> bool:
        return sender not in self._allocations and not self._taken_elsewhere(sender)

    def as_dict(self) -> dict[str, Any]:
        return {
            "start": format_id(self.start),
            "size": self.size,
            "allocations": {
                format_id(s): {"owner": a.owner, "state": a.state.value}
                for s, a in sorted(self._allocations.items())
            },
        }

    def load(self, data: dict[str, Any]) -> None:
        """Restore allocations saved with as_dict(); IDs outside the range are dropped."""
        self._allocations = {}
        for text, item in data.get("allocations", {}).items():
            sender = parse_id(text)
            if sender in self:
                self._allocations[sender] = Allocation(item["owner"], SenderState(item["state"]))


class SenderRegistry:
    """All pools plus reserved IDs (device IDs, radio aliases): no ID twice anywhere."""

    def __init__(self) -> None:
        self._pools: dict[str, SenderPool] = {}
        self._reserved: dict[int, str] = {}
        self._ranges: list[range] = []

    def create_pool(self, key: str, start: int, size: int = POOL_SIZE) -> SenderPool:
        pool = SenderPool(start, size, is_taken_elsewhere=lambda s: self._taken(s, key))
        self._pools[key] = pool
        return pool

    def remove_pool(self, key: str) -> None:
        self._pools.pop(key, None)

    def reserve(self, sender: int, owner: str) -> Callable[[], None]:
        """Mark a foreign ID (a device's own ID, a bus alias) as unusable as sender."""
        self._reserved[sender] = owner

        def release() -> None:
            self._reserved.pop(sender, None)

        return release

    def reserve_range(self, start: int, count: int) -> Callable[[], None]:
        """Hand out none of these IDs: they are what the devices of a bus answer with. Unlike a
        single reserved ID this does not make them ours."""
        block = range(start, start + count)
        self._ranges.append(block)

        def release() -> None:
            self._ranges.remove(block)

        return release

    def status(self, sender: int) -> str | None:
        """What an ID in one of our pools is: "ours" (allocated or reserved here), "external"
        (kept for another system) or "foreign" (in a pool, allocated to nobody: someone else
        sends from it). None: not in any pool."""
        pools = [p for p in self._pools.values() if sender in p]
        if not pools:
            return None
        if sender in self._reserved:
            return "ours"
        for pool in pools:
            if (allocation := pool.get(sender)) is not None:
                return "external" if allocation.owner == EXTERNAL else "ours"
        return "foreign"

    def in_pool(self, sender: int) -> bool:
        """The ID lies in one of our pools (our own sender, not a foreign device)."""
        return any(sender in pool for pool in self._pools.values())

    def _taken(self, sender: int, pool_key: str) -> bool:
        if sender in self._reserved or any(sender in block for block in self._ranges):
            return True
        return any(
            key != pool_key and pool.get(sender) is not None for key, pool in self._pools.items()
        )
