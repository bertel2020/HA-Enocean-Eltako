"""Send queue per gateway (E9): priorities, minimum spacing, coalescing, confirmation.

Nothing writes to a gateway directly; everything goes through submit().
"""

from __future__ import annotations

import asyncio
import contextlib
import heapq
import itertools
import logging
import time
from collections.abc import Awaitable, Callable, Hashable
from dataclasses import dataclass, field
from enum import IntEnum, StrEnum

from .telegram import RadioTelegram, Rorg

_LOGGER = logging.getLogger(__name__)

DEFAULT_DELAY = 0.01  # seconds between two telegrams
DEFAULT_CONFIRM_TIMEOUT = 1.0
# the FAM14 polls the series 14 actuators one by one: up to 10 s with many actuators on the bus
# (Eltako, "Inhalte der Eltako-Funktelegramme"), so a bus actuator gets this long to answer
BUS_CONFIRM_TIMEOUT = 12.0
MAX_RETRIES = 2
# a send that hangs fails instead of stalling the queue. The gateway bounds its own write; this
# is the net below it and must outlast the command a send can wait behind (base ID, repeater)
SEND_TIMEOUT = 30.0
# a command held back longer than this (while the bus was read) is dropped instead of sent: a
# shutter or a light that moves minutes later surprises
MAX_HELD = 30.0


class Priority(IntEnum):
    SAFETY = 0  # central command with priority
    USER = 1  # operation from the UI or a switch
    AUTOMATION = 2  # automations and scenes
    BACKGROUND = 3  # status queries, teach-in


class SendResult(StrEnum):
    SENT = "sent"  # written, no confirmation expected
    CONFIRMED = "confirmed"  # actuator answered
    UNCONFIRMED = "unconfirmed"  # no answer after all retries
    REPLACED = "replaced"  # a newer command for the same channel took its place
    FAILED = "failed"  # gateway not connected or write error
    CANCELLED = "cancelled"  # queue stopped
    EXPIRED = "expired"  # held back too long, not sent


@dataclass
class QueueStats:
    sent: int = 0
    confirmed: int = 0
    retries: int = 0
    unconfirmed: int = 0
    replaced: int = 0
    failed: int = 0
    expired: int = 0
    max_wait: float = 0.0
    total_wait: float = 0.0

    def as_dict(self) -> dict[str, float | int]:
        return {
            "sent": self.sent,
            "confirmed": self.confirmed,
            "retries": self.retries,
            "unconfirmed": self.unconfirmed,
            "replaced": self.replaced,
            "failed": self.failed,
            "expired": self.expired,
            "max_wait_ms": round(self.max_wait * 1000, 1),
            "avg_wait_ms": round(self.total_wait * 1000 / max(self.sent, 1), 1),
        }


@dataclass(eq=False)
class _Job:
    telegram: RadioTelegram
    priority: Priority
    key: Hashable | None
    expect: Callable[[RadioTelegram], bool] | None
    timeout: float
    future: asyncio.Future[SendResult]
    retries: int = MAX_RETRIES
    queued_at: float = field(default_factory=time.monotonic)
    since: float | None = None  # its age counts from here: it belongs to an earlier command
    keep: bool = False  # never dropped for its age
    on_sent: Callable[[], None] | None = None  # at the first write
    attempts: int = 0
    done: bool = False

    def finish(self, result: SendResult) -> None:
        self.done = True
        if not self.future.done():
            self.future.set_result(result)


class SendQueue:
    """Serialises sends to one gateway."""

    def __init__(
        self,
        send: Callable[[RadioTelegram], Awaitable[None]],
        *,
        is_connected: Callable[[], bool] = lambda: True,
        delay: float = DEFAULT_DELAY,
        on_sent: Callable[[RadioTelegram], None] | None = None,
    ) -> None:
        self._send = send
        self._is_connected = is_connected
        self.delay = delay
        self._on_sent = on_sent
        self._heap: list[tuple[int, int, _Job]] = []
        self._seq = itertools.count()
        self._by_key: dict[Hashable, _Job] = {}
        self._waiting: list[tuple[_Job, asyncio.TimerHandle]] = []
        self._wakeup = asyncio.Event()
        self._running = asyncio.Event()
        self._running.set()
        self._task: asyncio.Task[None] | None = None
        self._current: _Job | None = None  # the job being written
        self._stopped = False
        self.stats = QueueStats()

    def __len__(self) -> int:
        return sum(1 for *_, job in self._heap if not job.done)

    def start(self) -> asyncio.Task[None]:
        """Run the worker as a task of its own (tests, scripts)."""
        self._task = asyncio.get_running_loop().create_task(self.run())
        return self._task

    async def stop(self) -> None:
        """Cancel every job; works whether the worker runs via start() or run()."""
        self._stopped = True
        if self._task is not None:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
            self._task = None
        for *_, job in self._heap:
            job.finish(SendResult.CANCELLED)
        for job, handle in self._waiting:
            handle.cancel()
            job.finish(SendResult.CANCELLED)
        self._heap.clear()
        self._waiting.clear()
        self._by_key.clear()

    def pause(self) -> None:
        """Hold back sends (e.g. while the FAM14 bus memory is read)."""
        self._running.clear()

    def resume(self, max_held: float = MAX_HELD) -> None:
        """Send again. Commands older than max_held are dropped: not the release of a rocker
        (harmless alone, and its press must not stay held) and nothing submitted with keep."""
        now = time.monotonic()
        for *_, job in self._heap:
            telegram = job.telegram
            release = telegram.rorg == Rorg.RPS and telegram.data == bytes(1)
            age = now - (job.queued_at if job.since is None else job.since)
            if job.done or job.keep or release or age <= max_held:
                continue
            if job.key is not None and self._by_key.get(job.key) is job:
                del self._by_key[job.key]
            if job.attempts:  # it was sent already, only its repeat is dropped
                self.stats.unconfirmed += 1
                job.finish(SendResult.UNCONFIRMED)
            else:
                self.stats.expired += 1
                job.finish(SendResult.EXPIRED)
        self._running.set()

    def submit(
        self,
        telegram: RadioTelegram,
        priority: Priority = Priority.USER,
        *,
        key: Hashable | None = None,
        expect: Callable[[RadioTelegram], bool] | None = None,
        timeout: float = DEFAULT_CONFIRM_TIMEOUT,
        retries: int = MAX_RETRIES,
        since: float | None = None,
        keep: bool = False,
        on_sent: Callable[[], None] | None = None,
    ) -> asyncio.Future[SendResult]:
        """Queue a telegram.

        key: commands with the same key (e.g. device + channel) replace a still waiting one.
        expect: predicate for the actuator's answer; without an answer within timeout the
        telegram is sent again, up to retries times (0 for a command that must not be repeated).
        since (time.monotonic) and keep: see resume(); since ties a command to an earlier one,
        so that both are dropped or neither.
        """
        future: asyncio.Future[SendResult] = asyncio.get_running_loop().create_future()
        if not self._is_connected():
            self.stats.failed += 1
            future.set_result(SendResult.FAILED)
            return future
        job = _Job(
            telegram,
            priority,
            key,
            expect,
            timeout,
            future,
            retries,
            since=since,
            keep=keep,
            on_sent=on_sent,
        )
        if key is not None:
            if (old := self._by_key.get(key)) is not None and not old.done:
                old.finish(SendResult.REPLACED)
                self.stats.replaced += 1
                # a replaced command that was already sent no longer waits for its answer: the
                # answer would count as the confirmation of a command it never belonged to
                for waiting, handle in [w for w in self._waiting if w[0] is old]:
                    handle.cancel()
                    self._waiting.remove((waiting, handle))
            self._by_key[key] = job
        self._push(job)
        return future

    def on_telegram(self, telegram: RadioTelegram) -> None:
        """Feed received telegrams; resolves confirmations."""
        for item in list(self._waiting):
            job, handle = item
            if job.expect is not None and job.expect(telegram):
                handle.cancel()
                self._waiting.remove(item)
                self.stats.confirmed += 1
                job.finish(SendResult.CONFIRMED)

    def _push(self, job: _Job) -> None:
        heapq.heappush(self._heap, (job.priority, next(self._seq), job))
        self._wakeup.set()

    async def run(self) -> None:
        """Worker loop; runs until cancelled."""
        try:
            await self._work()
        finally:  # cancelled while writing: nobody waits for that job in vain
            if self._current is not None:
                self._current.finish(SendResult.CANCELLED)
                self._current = None

    async def _work(self) -> None:
        while True:
            await self._running.wait()
            if not self._heap:
                self._wakeup.clear()
                await self._wakeup.wait()
                continue
            *_, job = heapq.heappop(self._heap)
            if job.done:
                continue
            if job.key is not None and self._by_key.get(job.key) is job and job.expect is None:
                del self._by_key[job.key]
            self._current = job
            await self._transmit(job)
            self._current = None
            await asyncio.sleep(self.delay)

    async def _transmit(self, job: _Job) -> None:
        wait = time.monotonic() - job.queued_at
        try:
            async with asyncio.timeout(SEND_TIMEOUT):
                await self._send(job.telegram)
        except Exception as err:  # noqa: BLE001  # one bad write must not stop the worker
            # OSError (TimeoutError included), ValueError, a transport's own exception type
            _LOGGER.warning("Sending %s failed: %s", job.telegram, err)
            self.stats.failed += 1
            job.finish(SendResult.FAILED)
            return
        if job.attempts == 0:
            self.stats.sent += 1
            self.stats.total_wait += wait
            self.stats.max_wait = max(self.stats.max_wait, wait)
            if job.on_sent:
                job.on_sent()
        job.attempts += 1
        if self._on_sent:
            self._on_sent(job.telegram)
        if job.expect is None:
            job.finish(SendResult.SENT)
            return
        if self._stopped:  # stopped while writing: no confirmation, no retry
            job.finish(SendResult.CANCELLED)
            return
        handle = asyncio.get_running_loop().call_later(job.timeout, self._timed_out, job)
        self._waiting.append((job, handle))

    def _timed_out(self, job: _Job) -> None:
        self._waiting = [(j, h) for j, h in self._waiting if j is not job]
        if job.done:
            return
        if job.attempts <= job.retries:
            self.stats.retries += 1
            self._push(job)
            return
        self.stats.unconfirmed += 1
        if job.key is not None and self._by_key.get(job.key) is job:
            del self._by_key[job.key]
        job.finish(SendResult.UNCONFIRMED)
