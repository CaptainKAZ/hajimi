# SPDX-License-Identifier: Apache-2.0
"""Subset for Zephyr's board component, no exported Board SDK."""
from pathlib import Path
import json
import os

root = Path(os.environ["ZEPHYR_BASE"])
files = [root / "VERSION", *sorted((root / "boards").glob("*.cmake"))]
for part in ["cmake", "share", "scripts", "soc", "arch", "boards/st/nucleo_f401re"]:
    for path in (root / part).rglob("*"):
        if path.is_file() and not path.is_symlink() and path.suffix in {
            ".cmake", ".in", ".py", ".txt", ".yaml", ".yml", ".json"
        }:
            files.append(path)
payload = {"/work/zephyr/" + str(p.relative_to(root)): p.read_text() for p in files}
Path("www/board-inputs.json").write_text(json.dumps(payload))
