"""Monthly egress metering via vnStat (github.com/vergoh/vnstat).

vnStat is the measurement program: its daemon keeps persistent per-month
interface counters in its own database (survives app and machine restarts),
and this module only reads them (`vnstat --json m`) for the admin panel.
The month resets naturally — vnStat buckets traffic per calendar month,
so the current-month TX total is exactly the billed-period usage.

Budget: ``EGRESS_BUDGET_BYTES`` (default 10 TB, decimal — how VPS plans
are usually sold). Set ``EGRESS_INTERFACE`` to pin a specific interface;
otherwise the first non-loopback interface in vnStat's output is used.

When vnStat is not installed/reachable the snapshot reports
``source="unavailable"`` with zeros — the panel shows that state instead
of pretending usage is 0.
"""

import asyncio
import json
import logging
import os
import shutil
import subprocess

logger = logging.getLogger(__name__)


def _budget_bytes() -> int:
    try:
        return max(0, int(os.environ.get("EGRESS_BUDGET_BYTES", "") or 10_000_000_000_000))
    except ValueError:
        return 10_000_000_000_000


def _run_vnstat_month() -> dict | None:
    exe = shutil.which("vnstat")
    if not exe:
        return None
    args = [exe, "--json", "m"]
    iface = os.environ.get("EGRESS_INTERFACE", "").strip()
    if iface:
        args += ["-i", iface]
    try:
        r = subprocess.run(args, capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.TimeoutExpired) as e:
        logger.warning("vnstat read failed: %s", e)
        return None
    if r.returncode != 0:
        logger.warning("vnstat exited %d: %s", r.returncode, (r.stderr or "")[:200])
        return None
    try:
        return json.loads(r.stdout or "{}")
    except (ValueError, TypeError):
        return None


async def egress_snapshot() -> dict:
    budget = _budget_bytes()
    base = {
        "egress_month_bytes": 0,
        "egress_month_rx_bytes": 0,
        "egress_total_bytes": 0,
        "egress_budget_bytes": budget,
        "egress_percent": 0.0,
        "egress_source": "unavailable",
        "egress_interface": "",
    }
    data = await asyncio.to_thread(_run_vnstat_month)
    if not data:
        return base
    interfaces = data.get("interfaces") or []
    if not interfaces:
        return base
    wanted = os.environ.get("EGRESS_INTERFACE", "").strip()
    pick = next((i for i in interfaces if i.get("name") == wanted), None)
    if pick is None:
        pick = next((i for i in interfaces if i.get("name") not in ("lo", "127.0.0.1")), interfaces[0])
    traffic = pick.get("traffic") or {}
    months = traffic.get("month") or []
    current = months[0] if months else {}  # vnStat lists the current month first
    total = traffic.get("total") or {}
    month_tx = int(current.get("tx") or 0)
    base.update(
        egress_month_bytes=month_tx,
        egress_month_rx_bytes=int(current.get("rx") or 0),
        egress_total_bytes=int(total.get("tx") or 0),
        egress_percent=round(min(100.0, month_tx / budget * 100) if budget else 0.0, 3),
        egress_source="vnstat",
        egress_interface=str(pick.get("name") or ""),
    )
    return base
