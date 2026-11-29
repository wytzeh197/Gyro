"""Measure the macOS memory pressure of each foreground benchmark turn."""
from contextlib import contextmanager
import ctypes
from functools import lru_cache
import os
from pathlib import Path
import select
import shutil
import subprocess
import sys
import threading
import time

@lru_cache(maxsize=1)
def pressure_sysctl():
    # Preparing frontend bundles does not require macOS.
    sysctl = getattr(ctypes.CDLL(None), "sysctlbyname", None)
    if sysctl is not None:
        sysctl.argtypes = (ctypes.c_char_p, ctypes.c_void_p, ctypes.POINTER(ctypes.c_size_t),
                           ctypes.c_void_p, ctypes.c_size_t)
        sysctl.restype = ctypes.c_int
    return sysctl


def host_pressure():
    level = ctypes.c_int()
    size = ctypes.c_size_t(ctypes.sizeof(level))
    sysctl = pressure_sysctl()
    if sysctl is None or sysctl(b"kern.memorystatus_vm_pressure_level", ctypes.byref(level), ctypes.byref(size), None, 0):
        return "unknown"
    return {1: "normal", 2: "warning", 4: "critical"}.get(level.value, "unknown")


class TurnPressure:
    """Sample only while a turn is in flight, including at both boundaries."""

    def __init__(self):
        self.lock = threading.Lock()
        self.stop = threading.Event()
        self.worker = threading.Thread(target=self.poll, daemon=True)
        self.samples = []
        self.windows = []
        self.active = False

    def __enter__(self):
        self.worker.start()
        return self

    def __exit__(self, *_):
        self.stop.set()
        self.worker.join()

    def observe(self):
        self.samples.append((time.monotonic_ns(), host_pressure()))

    def poll(self):
        while not self.stop.wait(.02):
            with self.lock:
                if self.active:
                    self.observe()

    def boundary(self, turn, start, target=None):
        # Let the host reach the desired level between turns, before the clock
        # for either interaction starts. A timeout still records the actual level.
        wait_start = time.monotonic()
        if start and target:
            while host_pressure() != target and time.monotonic() - wait_start < 1:
                time.sleep(.02)
        with self.lock:
            if turn != len(self.windows) or start == self.active:
                raise ValueError("Turn boundaries are out of order")
            if start:
                self.samples = []
                self.active = True
                self.wait_ms = round((time.monotonic() - wait_start) * 1000, 2)
            self.observe()
            if start:
                return
            self.active = False
            levels = sorted({level for _, level in self.samples})
            gaps = [(b[0] - a[0]) / 1e6 for a, b in zip(self.samples, self.samples[1:])]
            max_gap = max(gaps)
            matched = levels[0] if len(levels) == 1 and max_gap <= 80 else "unmatched"
            self.windows.append({"turn": turn, "level": matched, "observed": levels,
                                 "observations": len(self.samples), "maxGapMs": round(max_gap, 2),
                                 "waitForLevelMs": self.wait_ms})


# macOS backs anonymous pages with swap on the data volume.
DISK_RESERVE = 4 * 1024**3


def can_hold_load():
    return host_pressure() in ("normal", "warning") and shutil.disk_usage("/private/tmp").free >= DISK_RESERVE


def hold_working_set(mib):
    # A page fault in the load generator must not monopolize the Python
    # interpreter that timestamps pressure in the observer process.
    if shutil.disk_usage("/private/tmp").free < DISK_RESERVE + mib * 1024**2:
        return 1
    blocks = []
    for _ in range(mib // 16):
        if not can_hold_load():
            return 1
        if select.select([sys.stdin], [], [], .04)[0]:
            return 0
        blocks.append(os.urandom(16 * 1024 * 1024))

    print("ready", flush=True)
    while not select.select([sys.stdin], [], [], .25)[0]:
        for index, block in enumerate(blocks):
            if index % 8 == 0 and not can_hold_load():
                return 1
            # Read one byte per 16 KiB page to keep the pageable working set active.
            block[::16384]
    return 0


@contextmanager
def fixed_memory_load(mib):
    if not mib:
        yield
        return
    with subprocess.Popen([sys.executable, "-B", str(Path(__file__).resolve()), str(mib)],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as worker:
        try:
            if not select.select([worker.stdout], [], [], 60)[0] or worker.stdout.readline().strip() != "ready":
                raise RuntimeError("Memory workload unavailable. Check host pressure and free swap-disk headroom.")
            yield worker
            if worker.poll() is not None:
                raise RuntimeError("The memory workload ended before the comparison finished")
        finally:
            worker.stdin.close()
            try:
                status = worker.wait(timeout=3)
            except subprocess.TimeoutExpired:
                worker.terminate()
                status = worker.wait(timeout=5)
            if status != 0:
                raise RuntimeError("The memory workload was interrupted; discard this comparison")


if __name__ == "__main__":
    if len(sys.argv) != 2 or int(sys.argv[1]) not in range(16, 2049, 16):
        raise SystemExit("Expected a multiple of 16 MiB up to 2048 MiB")
    raise SystemExit(hold_working_set(int(sys.argv[1])))
