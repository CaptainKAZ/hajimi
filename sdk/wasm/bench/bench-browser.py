# SPDX-License-Identifier: Apache-2.0
"""Run three independent Board C builds from the prepared lab directory."""
import ast
import re
import statistics
import subprocess
import sys
import tempfile
from collections import Counter
from pathlib import Path


def main():
    runner = Path(__file__).resolve().parents[1] / "tests/browser.py"
    logs = Path(tempfile.mkdtemp(prefix="browser-", dir="."))
    print(f"Logs in {logs}", flush=True)
    baseline = None
    durations = []
    for i in range(1, 4):
        log = logs / f"run-{i}.log"
        with log.open("w") as output:
            subprocess.run(
                [sys.executable, "-u", runner, "worker", "board-full-8", "plain"],
                check=True, timeout=900, stdout=output, stderr=subprocess.STDOUT,
            )
        text = log.read_text(encoding="utf-8")
        result = ast.literal_eval(text.splitlines()[-1])
        build = text.split("log LAB generated ", 1)[1]
        commands = Counter(re.findall(r"^log LAB action (.*)$", build, re.M))
        digest = re.search(r"^log LAB bin-sha256 ([a-f0-9]{64})$", build, re.M)
        if not digest or not commands or "log LAB pool 8" not in build:
            raise RuntimeError(f"Missing build evidence in {log}")
        evidence = commands, result["result"], digest.group(1)
        if baseline is not None and evidence != baseline:
            raise RuntimeError(f"Build commands, output checks or BIN changed in {log}")
        baseline = evidence
        elapsed = result["elapsedMs"] / 1000
        durations.append(elapsed)
        print(f"Run {i}  {elapsed:.3f}s  {sum(commands.values())} actions  BIN {digest.group(1)}", flush=True)
    median = statistics.median(durations)
    print(f"Median {median:.3f}s")
    if median >= 40:
        raise SystemExit("Median did not meet the 40 second target")


if __name__ == "__main__":
    main()
