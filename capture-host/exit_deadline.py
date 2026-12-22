# tepna-capture — exit_deadline.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The last bound on a stop. `capture.main()` bounds each phase of its own shutdown and abandons a task
# that ignores cancellation. But `main()` is not the end of the process:
#
#   • `asyncio.run` then cancels every task that still lives and waits for it WITH NO TIMEOUT, so the task
#     that `main()` had just abandoned holds the process again;
#   • it waits up to 300 s for the worker threads of `asyncio.to_thread`, and the interpreter waits for the
#     same threads once more at exit, with no limit.
#
# One stubborn task, or one thread inside a read that does not return, therefore keeps the daemon alive
# until systemd's own stop limit (90 s) kills it, and the journal then names no cause. This module gives that
# last stretch a limit of its own: it names what is stuck and ends the process with the code it was owed.
from __future__ import annotations

import asyncio
import logging
import os
import threading
from collections.abc import Callable, Coroutine
from typing import Any

import writers

log = logging.getLogger("capture")

# `main()` may use two phases of 15 s, and the fsync drain 5 s. With this the whole stop ends near 50 s,
# inside the 90 s after which systemd kills the process.
GRACE_S = 15.0


def _stuck_threads() -> list[str]:
    """The threads that can hold the interpreter open: alive, not a daemon thread, not the main one."""
    main = threading.main_thread()
    return sorted(t.name for t in threading.enumerate() if t is not main and not t.daemon)


def _stuck_tasks(loop: asyncio.AbstractEventLoop) -> list[str]:
    """The tasks that still live on the loop, by the name of the coroutine each one runs."""
    return sorted(getattr(t.get_coro(), "__qualname__", t.get_name()) for t in asyncio.all_tasks(loop))


def leave(loop: asyncio.AbstractEventLoop, code: int, grace_s: float) -> None:
    """Name what still runs, finish the outstanding fsyncs, then end the process without waiting."""
    try:
        log.error(
            "exit: still running %gs after the shutdown ended, so the process ends now. Tasks: %s. Threads: %s. "
            "Open files, which lose their buffered rows and their close lines: %s.",
            grace_s,
            ", ".join(_stuck_tasks(loop)) or "none",
            ", ".join(_stuck_threads()) or "none",
            ", ".join(os.path.basename(p) for p in writers.open_writer_paths()) or "none",
        )
        # `os._exit` skips atexit, and atexit is where the writers finish their fsyncs. Bounded at 5 s there.
        writers._drain_fsync()
        logging.shutdown()
    finally:
        # In a `finally`: this runs in a timer thread, where an error above would end the thread, not the process.
        os._exit(code)


def run(main: Callable[[], Coroutine[Any, Any, None]], code: Callable[[], int], grace_s: float = GRACE_S) -> int:
    """`asyncio.run(main())` whose teardown cannot hold the process for longer than `grace_s`.

    Returns `code()` for the caller to exit with. The timer stays armed after the return, because the
    interpreter's own exit waits for the worker threads too. It is a daemon thread, so a process that
    ends in time takes it along. An exception out of `main()` propagates, and its exit code is 1."""

    def arm(exit_code: int) -> None:
        timer = threading.Timer(grace_s, leave, (asyncio.get_running_loop(), exit_code, grace_s))
        timer.daemon = True
        timer.start()

    async def body() -> None:
        try:
            await main()
        except BaseException:
            arm(1)
            raise
        arm(code())

    asyncio.run(body())
    return code()
