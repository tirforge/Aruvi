import asyncio
import os
import time
import logging
import threading
from collections import deque

from cachebox import TTLCache

from .byte_sizes import parse_byte_size
from .disk_cache import (
    DISK_CACHE_MAX_BYTES,
    disk_free_bytes,
    disk_total_bytes,
)
from .streaming import (
    _cache_manager,
    get_forward_snapshot,
    _forward_streams,
    _dc_disk_size,
    get_client_pool,
)

logger = logging.getLogger("streamer")

_app_start = time.monotonic()
_prev_cpu = None
_prev_net = None
# get_cpu/get_net mutate those baselines and now run on worker threads
# (asyncio.to_thread) — concurrent status polls raced on them.
_sample_lock = threading.Lock()
_history = deque(maxlen=60)
_last_oom_clear = 0.0
_OOM_CLEAR_COOLDOWN = 20  # seconds
# RSS of the whole cgroup is a full /proc scan; cache it briefly so a status
# poll does not walk every PID. Single-entry TTL cache — cachebox handles the
# expiry, so there is no timestamp tuple to compare by hand.
_PROC_RSS_TTL = 10  # seconds
_proc_rss_cache: TTLCache = TTLCache(maxsize=1, global_ttl=_PROC_RSS_TTL)

# Default when MEMORY is unset or unparseable. 16 GiB is the container's
# advertised limit, so the status page still reads sensibly if the env is wrong.
_FALLBACK_MEM_BYTES = 16 * 1024**3


def _read_int(path: str) -> int | None:
    try:
        with open(path) as f:
            return int(f.read().strip())
    except Exception:
        return None


def _read_key(path: str, key: str) -> int | None:
    try:
        with open(path) as f:
            for line in f:
                k, _, v = line.partition(" ")
                if k == key:
                    return int(v.strip())
    except Exception:
        return None
    return None


def _cgroup_v1_cpu_usage() -> int | None:
    for p in [
        "/sys/fs/cgroup/cpuacct/cpuacct.usage",
        "/sys/fs/cgroup/cpu,cpuacct/cpuacct.usage",
        "/sys/fs/cgroup/cpu/cpuacct.usage",
    ]:
        v = _read_int(p)
        if v is not None:
            return v
    return None


def _cgroup_v1_cpu_cores() -> float | None:
    for cf in [
        "/sys/fs/cgroup/cpu/cpu.cfs_quota_us",
        "/sys/fs/cgroup/cpu,cpuacct/cpu.cfs_quota_us",
    ]:
        q = _read_int(cf)
        if q is not None and q > 0:
            p = _read_int(cf.replace("cfs_quota_us", "cfs_period_us"))
            if p and p > 0:
                return q / p
    return None


def get_cpu() -> float:
    global _prev_cpu
    with _sample_lock:
        try:
            usage = _read_key("/sys/fs/cgroup/cpu.stat", "usage_usec")
            if usage is None:
                usage = _cgroup_v1_cpu_usage()
                if usage is not None:
                    usage //= 1000  # v1 is in nanoseconds → microseconds
            if usage is None:
                return 0.0

            cores = None
            # cgroup v2: cpu.max is "<quota> <period>" where quota may be "max"
            # (unlimited). _read_int can't parse the two-token format, so split it.
            try:
                with open("/sys/fs/cgroup/cpu.max") as f:
                    parts = f.read().split()
                if len(parts) == 2 and parts[0] != "max":
                    q, p = int(parts[0]), int(parts[1])
                    if q > 0 and p > 0:
                        cores = q / p
            except (OSError, ValueError):
                cores = None
            if cores is None:
                cores = _cgroup_v1_cpu_cores()
            if cores is None:
                cores = os.cpu_count() or 1

            now = time.monotonic()
            if _prev_cpu is not None:
                pu, pt = _prev_cpu
                dt = now - pt
                du = usage - pu
                _prev_cpu = (usage, now)
                if dt > 0:
                    return max(0.0, round(du / 1_000_000 / dt * 100 / cores, 1))
                return 0.0
            _prev_cpu = (usage, now)
            return 0.0
        except Exception:
            return 0.0


def _parse_mem_env(val: str) -> int:
    """Parse the ``MEMORY`` env var ("16Gi", "3G", "512M", "1048576") into bytes.

    Parsing lives in :mod:`app.byte_sizes` (humanfriendly), shared with the
    disk-cache byte limits. It is pure Python — nothing to build on the ARM VPS.

    The hand-rolled suffix loop this replaces had three failure modes:

    * it only knew G/M units, so a perfectly valid ``MEMORY=2TB`` silently fell
      back to the 16 GiB default — the status page then reported 100 % memory
      use forever;
    * ``-5M`` parsed to a negative byte count, which turned ``/status`` into a
      negative percentage;
    * ``1.5 GiB`` (space between number and unit) raised and took the default.

    Anything unparseable, or a non-positive size, falls back to 16 GiB with a
    single warning rather than a warning per poll.
    """
    return parse_byte_size(val, _FALLBACK_MEM_BYTES, name="MEMORY")


def _cgroup_memory_max() -> int | None:
    for p in [
        "/sys/fs/cgroup/memory.max",
        "/sys/fs/cgroup/memory/memory.limit_in_bytes",
        "/sys/fs/cgroup/memory.limit_in_bytes",
    ]:
        v = _read_int(p)
        if v is not None:
            return v
    return None


def _discover_cgroup_memory() -> tuple[int | None, int | None]:
    for cur in [
        "/sys/fs/cgroup/memory.current",
        "/sys/fs/cgroup/memory/memory.usage_in_bytes",
        "/sys/fs/cgroup/memory.usage_in_bytes",
    ]:
        c = _read_int(cur)
        if c is not None:
            return c, _cgroup_memory_max()
    try:
        with open("/proc/self/cgroup") as f:
            for line in f:
                if line.startswith("0::"):
                    cg = line.strip()[3:]
                    if cg and cg != "/":
                        c = _read_int(f"/sys/fs/cgroup{cg}/memory.current")
                        if c is not None:
                            m = _read_int(f"/sys/fs/cgroup{cg}/memory.max")
                            return c, m
    except OSError:
        pass
    return None, None


_MEM_STAT_PATHS = [
    "/sys/fs/cgroup/memory.stat",  # cgroup v2
    "/sys/fs/cgroup/memory/memory.stat",  # cgroup v1
]


def _read_memory_stat() -> dict[str, int] | None:
    """Parse memory.stat into a dict. Tries v2 then v1 paths."""
    for sp in _MEM_STAT_PATHS:
        try:
            result = {}
            with open(sp) as f:
                for line in f:
                    k, _, v = line.partition(" ")
                    result[k] = int(v.strip())
            return result
        except Exception:
            continue
    # Also try nested cgroup path from /proc/self/cgroup
    try:
        with open("/proc/self/cgroup") as f:
            for line in f:
                if line.startswith("0::"):
                    cg = line.strip()[3:]
                    if cg and cg != "/":
                        with open(f"/sys/fs/cgroup{cg}/memory.stat") as sf:
                            result = {}
                            for entry in sf:
                                k, _, v = entry.partition(" ")
                                result[k] = int(v.strip())
                            return result
    except Exception:
        pass
    return None


_MEM_STAT_KEYS = [
    "anon",
    "file",
    "kernel_stack",
    "pagetables",
    "slab_reclaimable",
    "slab_unreclaimable",
    "sock",
    "shmem",
]


def _sum_memory_stat(stat: dict) -> int:
    """Sum the major components that make up memory.current.
    memory.current ≈ anon + file + kernel + slab + sock + ...
    """
    return sum(stat.get(k, 0) for k in _MEM_STAT_KEYS)


_SUSPICIOUSLY_LOW = 500 * 1024 * 1024  # 500 MB


def _own_cgroup_path() -> str | None:
    try:
        with open("/proc/self/cgroup") as f:
            for line in f:
                if line.startswith("0::"):
                    return line.strip()[3:]
    except OSError:
        pass
    return None


def _sum_proc_rss() -> int:
    cached = _proc_rss_cache.get("rss")
    if cached is not None:
        return cached
    try:
        entries = os.listdir("/proc")
    except OSError:
        # No procfs (Windows, macOS, some containers). /api/status used to 500
        # here with FileNotFoundError: '/proc'. The caller falls back to the
        # MEMORY budget, so report 0 and cache it — this runs on every status
        # poll.
        _proc_rss_cache.insert("rss", 0)
        return 0
    own_cgroup = _own_cgroup_path()
    total = 0
    for entry in entries:
        if not entry.isdigit():
            continue
        if own_cgroup is not None:
            try:
                with open(f"/proc/{entry}/cgroup") as cf:
                    pid_in_cgroup = False
                    for cline in cf:
                        if cline.startswith("0::"):
                            pid_cgroup = cline.strip()[3:]
                            pid_in_cgroup = pid_cgroup == own_cgroup
                            break
                    if not pid_in_cgroup:
                        continue
            except OSError:
                continue
        try:
            with open(f"/proc/{entry}/status") as f:
                for line in f:
                    if line.startswith("VmRSS:"):
                        total += int(line.split()[1])
        except OSError:
            pass
    result = total * 1024
    _proc_rss_cache.insert("rss", result)
    return result


def maybe_oom_clear():
    """Check memory and clear caches if above 65%. Called periodically from background task.
    Only logs when something was actually freed — RAM persistently sitting just
    over the threshold as reclaimable page cache (which this cannot touch) used
    to spam a warning every cooldown."""
    global _last_oom_clear
    cur, mx = _discover_cgroup_memory()
    now = time.monotonic()
    if (
        cur is not None
        and mx is not None
        and cur > 0.65 * mx
        and now - _last_oom_clear > _OOM_CLEAR_COOLDOWN
    ):
        _last_oom_clear = now
        active = set(_forward_streams.keys())  # keys are (chat_id, message_id)
        freed = _cache_manager.clear_all(exclude_keys=active)
        kept = len(active)
        if freed > 0:
            logger.warning(
                "OOM guard: cleared %.1f MB from cache (%d streams preserved)",
                freed / 1024 / 1024,
                kept,
            )


def _read_meminfo() -> tuple[int, int | None] | None:
    """Return ``(MemTotal, MemAvailable)`` in bytes from ``/proc/meminfo``.

    Used when cgroup memory is unlimited (``memory.max`` is ``max``) or absent
    — the old fallback assumed a 16 GiB box, which reported a 4 GB VPS as
    ~12 % used. ``MemAvailable`` is the kernel's own estimate, so it is a
    better "used" figure than summing RSS.
    """
    total: int | None = None
    available: int | None = None
    free: int | None = None
    buffers = 0
    cached = 0
    try:
        with open("/proc/meminfo") as f:
            for line in f:
                key, _, rest = line.partition(":")
                parts = rest.split()
                if not parts:
                    continue
                try:
                    value = int(parts[0]) * 1024
                except ValueError:
                    continue
                if key == "MemTotal":
                    total = value
                elif key == "MemAvailable":
                    available = value
                elif key == "MemFree":
                    free = value
                elif key == "Buffers":
                    buffers = value
                elif key == "Cached":
                    cached = value
    except OSError:
        return None
    if total is None or total <= 0:
        return None
    if available is None and free is not None:
        # Kernels older than 3.14 have no MemAvailable.
        available = free + buffers + cached
    return total, available


def get_ram() -> dict:
    cur, mx = _discover_cgroup_memory()
    meminfo = _read_meminfo()

    if cur is not None:
        stat = _read_memory_stat()
        if stat is not None:
            stat_total = _sum_memory_stat(stat)
            if cur < _SUSPICIOUSLY_LOW and stat_total > cur:
                cur = stat_total
        else:
            proc = _sum_proc_rss()
            if proc > cur:
                cur = proc
        if mx is None or mx <= 0 or mx > 10**18:
            # No usable cgroup limit: honour an explicit MEMORY=, otherwise
            # read the machine's MemTotal. Never invent a 16 GiB box.
            env_mem = os.environ.get("MEMORY")
            if env_mem:
                mx = _parse_mem_env(env_mem)
            elif meminfo:
                mx = meminfo[0]
            else:
                mx = _FALLBACK_MEM_BYTES
            # An unlimited cgroup's memory.current counts the host's
            # reclaimable page cache as "used" (on this 1 GiB VPS it reported
            # 82% while ~450 MB was clean cache). MemAvailable is the kernel's
            # estimate of what a new allocation can actually get, so prefer it
            # whenever there is no cgroup limit to make memory.current exact.
            if meminfo:
                total, available = meminfo
                if total > 0 and available is not None:
                    cur = max(0, total - available)
                    mx = total
        return {
            "total_gb": round(mx / 1024**3, 1),
            "used_gb": round(cur / 1024**3, 1),
            "percent": round(100.0 * cur / mx, 1),
        }

    # No cgroup accounting at all (bare Linux host, BSD, etc.): use the
    # machine's MemTotal/MemAvailable rather than this process's RSS.
    if meminfo:
        total, available = meminfo
        used = max(0, total - available) if available is not None else _sum_proc_rss()
        return {
            "total_gb": round(total / 1024**3, 1),
            "used_gb": round(used / 1024**3, 1),
            "percent": round(100.0 * used / total, 1),
        }

    used = _sum_proc_rss()
    total = _parse_mem_env(os.environ.get("MEMORY", "16Gi"))
    return {
        "total_gb": round(total / 1024**3, 1),
        "used_gb": round(used / 1024**3, 1),
        "percent": round(100.0 * used / total, 1),
    }


def get_net() -> dict:
    global _prev_net
    with _sample_lock:
        try:
            with open("/proc/net/dev") as f:
                f.readline()
                f.readline()
                rx = tx = 0
                for line in f:
                    parts = line.strip().split()
                    iface = parts[0].rstrip(":")
                    if iface == "lo" or iface.startswith(
                        ("lo:", "docker", "veth", "br-", "vibr")
                    ):
                        continue
                    # Sum every real interface — hosts use ens5/wlan0/enp0s*, not
                    # just eth0 (rx/tx stayed 0 forever there).
                    rx += int(parts[1])
                    tx += int(parts[9])
            now = time.monotonic()
            rx_mbps = tx_mbps = 0.0
            if _prev_net is not None:
                pt, pr, pt_ = _prev_net
                dt = now - pt
                if dt > 0:
                    # Counters reset when an interface is recreated; clamp so
                    # the graph does not dip below zero after a restart.
                    rx_mbps = round(max(0, rx - pr) * 8 / dt / 1024 / 1024, 1)
                    tx_mbps = round(max(0, tx - pt_) * 8 / dt / 1024 / 1024, 1)
            _prev_net = (now, rx, tx)
            return {"rx_mbps": rx_mbps, "tx_mbps": tx_mbps}
        except Exception:
            return {"rx_mbps": 0, "tx_mbps": 0}


def get_uptime() -> int:
    return int(time.monotonic() - _app_start)


def get_system_uptime() -> int | None:
    """Machine uptime from ``/proc/uptime`` (Linux), or ``None`` elsewhere."""
    try:
        with open("/proc/uptime") as f:
            return int(float(f.read().split()[0]))
    except (OSError, ValueError, IndexError):
        return None


class RingHandler(logging.Handler):
    def __init__(self, maxlen: int = 500):
        super().__init__()
        self.logs: deque[str] = deque(maxlen=maxlen)
        self.setFormatter(logging.Formatter("%(levelname)s: %(message)s"))

    def emit(self, record: logging.LogRecord):
        self.logs.append(self.format(record))

    def get_logs(self) -> list[str]:
        return list(self.logs)

    def clear(self):
        self.logs.clear()


_ring_handler: RingHandler | None = None


def attach_ring_handler():
    global _ring_handler
    if _ring_handler is not None:
        return
    _ring_handler = RingHandler()
    streamer = logging.getLogger("streamer")
    streamer.addHandler(_ring_handler)
    logger.info("Aruvi monitor ready")


def clear_logs():
    if _ring_handler:
        _ring_handler.clear()


async def get_status() -> dict:
    # /proc + cgroup reads (get_ram's RSS scan iterates every PID in the
    # cgroup) — run them off the event loop so status polls never stall
    # active streams when the 10s RSS cache expires.
    def _sample():
        return get_cpu(), get_ram(), get_net(), get_system_uptime()

    cpu, ram, net, system_uptime = await asyncio.to_thread(_sample)
    _history.append(
        {"cpu": cpu, "ram": ram["percent"], "rx": net["rx_mbps"], "tx": net["tx_mbps"]}
    )
    logs = _ring_handler.get_logs() if _ring_handler else []
    cache = _cache_manager.info
    per_video = _cache_manager.per_video
    forward = get_forward_snapshot()

    # Merge forward data into per_video
    forward_by_mid = {s["message_id"]: s for s in forward}
    for v in per_video:
        mid = v["message_id"]
        fwd = forward_by_mid.pop(mid, None)
        v["forward_mb"] = fwd["prebuffer_mb"] if fwd else 0
        v["forward_max_mb"] = fwd["max_mb"] if fwd else 0
    # Active streams not yet in backward cache
    for mid, fwd in forward_by_mid.items():
        per_video.append(
            {
                "message_id": mid,
                "chat_id": fwd["chat_id"],
                "chunks": 0,
                "size_mb": 0,
                "max_mb": 200,
                "hits": 0,
                "misses": 0,
                "evictions": 0,
                "forward_mb": fwd["prebuffer_mb"],
                "forward_max_mb": fwd["max_mb"],
            }
        )

    cache["per_video"] = per_video
    cache["forward"] = (
        {
            "total_prebuffer_mb": sum(s["prebuffer_mb"] for s in forward),
            "total_max_mb": sum(s["max_mb"] for s in forward),
            "stream_count": len(forward),
        }
        if forward
        else None
    )
    # Full-cache directory scan — run off the event loop so status polls
    # never stall active streams when the 15s internal cache expires.
    def _disk_sample():
        return _dc_disk_size(), disk_free_bytes(), disk_total_bytes()

    disk_bytes, disk_free, disk_total = await asyncio.to_thread(_disk_sample)
    try:
        bots = get_client_pool().snapshot()
    except Exception:
        bots = []
    return {
        "name": "Aruvi",
        "cpu": cpu,
        "ram": ram,
        "net": net,
        "cache": cache,
        "disk": {
            "used_mb": round(disk_bytes / 1024 / 1024, 1),
            "max_mb": round(DISK_CACHE_MAX_BYTES / 1024 / 1024, 1),
            "free_gb": round(disk_free / 1024**3, 1),
            "total_gb": round(disk_total / 1024**3, 1),
            # Kept for the legacy /status dashboard.
            "available_gb": round(disk_free / 1024**3, 1),
        },
        "uptime_seconds": get_uptime(),
        "system_uptime_seconds": system_uptime,
        "history": list(_history),
        "logs": logs,
        "bots": bots,
    }
