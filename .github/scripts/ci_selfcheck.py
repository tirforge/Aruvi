"""CI self-check: fast structural policy test for the repo's workflows.

Runs in ci-selfcheck.yml. Fails on unparseable YAML, floating third-party
action refs, version-skewed CodeQL bundles, broken shell/Python in shared
CI helpers, or a gitleaks config that silently loads zero rules.
"""
import re
import subprocess
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
W = ROOT / ".github" / "workflows"
S = ROOT / ".github" / "scripts"
fails: list[str] = []


def check(cond: bool, msg: str) -> None:
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        fails.append(msg)


workflows = {}
for path in sorted(W.glob("*.yml")):
    try:
        workflows[path.name] = yaml.safe_load(path.read_text())
        check(True, f"{path.name}: YAML parses")
    except Exception as exc:  # pragma: no cover - CI guard
        check(False, f"{path.name}: YAML parses ({exc})")

# Supply-chain: every third-party action is pinned to a full commit SHA.
# A floating @vN/@main/@latest tag is a mutable ref; a compromised tag
# poisons every run.
FLOATING = re.compile(r"^\s*-\s*uses:\s*\S+@(v\d+|latest|main|master)([\s\"']|$)",
                      re.MULTILINE)
for name, path in ((p.name, p) for p in sorted(W.glob("*.yml"))):
    check(not FLOATING.search(path.read_text()),
          f"{name}: no floating action refs")

# CodeQL init and analyze must share one pinned commit, or the bundle
# versions drift and analysis fails mid-run.
cq = (W / "codeql.yml").read_text()
init_pin = re.search(r"codeql-action/init@([0-9a-f]{40})", cq)
analyze_pin = re.search(r"codeql-action/analyze@([0-9a-f]{40})", cq)
check(bool(init_pin) and bool(analyze_pin)
      and init_pin.group(1) == analyze_pin.group(1),
      "codeql: init and analyze pinned to the SAME commit")

# Shared helpers stay syntactically valid.
for helper in ("gh-retry.sh",):
    # Feed content on stdin so Windows CRLF checkouts do not false-fail.
    # Byte input: text=True would re-add CRLF on Windows and false-fail bash.
    r = subprocess.run(["bash", "-n"],
                       input=(S / helper).read_text().encode(),
                       capture_output=True)
    check(r.returncode == 0, f"{helper}: bash -n OK")
for helper in ("pr-hygiene.py",):
    r = subprocess.run([sys.executable, "-m", "py_compile",
                        str(S / helper)], capture_output=True, text=True)
    check(r.returncode == 0, f"{helper}: py_compile OK")

# Gitleaks must EXTEND the default ruleset. Without [extend] useDefault,
# the config loads zero rules and every scan passes vacuously.
toml = (ROOT / ".gitleaks.toml").read_text()
check("useDefault = true" in toml, "gitleaks: extend/useDefault present")

print("\n" + (f"{len(fails)} FAILURES" if fails else "ALL GREEN"))
sys.exit(1 if fails else 0)
