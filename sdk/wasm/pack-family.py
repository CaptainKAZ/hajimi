# SPDX-License-Identifier: Apache-2.0
"""Extend the compact CMake input pack with STM32F4 boards and subsystem sources."""
import base64
import hashlib
import json
import os
from pathlib import Path

import yaml

z = Path(os.environ["ZEPHYR_BASE"]).resolve()
ws = z.parent
base = Path("www/zeph.json")
if not base.is_file():
    raise SystemExit("Run pack-board-c.py first")
extra = {}
boards = {}
def collect(root, prefix):
    for path in root.rglob("*"):
        if (not path.is_file() or path.is_symlink()
                or any(part in {"doc", ".git", "__pycache__", "support"} for part in path.relative_to(root).parts)
                or path.suffix in {".pyc", ".jpg", ".png", ".pdf", ".rst", ".svg"}):
            continue
        data = path.read_bytes()
        try:
            value = data.decode()
        except UnicodeDecodeError:
            value = {"base64": base64.b64encode(data).decode()}
        extra[f"/work/{prefix}/{path.relative_to(root).as_posix()}"] = value

for meta in sorted((z / "boards").glob("*/*/board.yml")):
    if "st" != meta.parent.parent.name:
        continue
    board = yaml.safe_load(meta.read_text()).get("board") or {}
    socs = board.get("socs", [])
    if len(socs) != 1 or not socs[0]["name"].startswith("stm32f4"):
        continue
    boards[board["name"]] = socs[0]["name"]
    collect(meta.parent, meta.parent.relative_to(ws).as_posix())

for directory in ("zephyr/drivers", "zephyr/subsys", "zephyr/soc/st/stm32",
                  "zephyr/modules/segger", "modules/debug/segger/SEGGER",
                  "modules/debug/segger/Config", "zephyr/boards/shields",
                  "mambo/drivers", "mambo/include", "mambo/lib", "mambo/boards",
                  "modules/hal/stm32/stm32cube/stm32f4xx"):
    collect(ws / directory, directory)
collect(ws / "modules/hal/stm32/dts/st/f4", "hal/dts/st/f4")
# All three multilibs are selected from the same verified Zephyr GCC layout.
hard = Path(os.environ["ARM_LIBGCC"]).resolve()
for name, subdir, digest in [
    ("soft", "v7e-m/nofp", "48a9a5904117259af5a193639e30b2bef6f5d8e1eb415507e6a8d50db2b46f20"),
    ("dp-hard", "v7e-m+dp/hard", "81258db003f7e24155441651c14c0de5673f93d568e66edf3a3a5ed967a7a9b2"),
    ("dp-softfp", "v7e-m+dp/softfp", "b8769c30a2e15f678d31e5584901c87c19119600601e19a8e09b930c7bb0cf31"),
    ("softfp", "v7e-m+fp/softfp", "5d9e67d591355b345f39d6106c7c8a1b4dfe2ef4cbf42e6db130db5e5b0a3a77"),
]:
    data = (hard.parents[2] / subdir / "libgcc.a").read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"Unexpected {name} libgcc")
    extra[f"/work/gcc/{name}/libgcc.a"] = {"base64": base64.b64encode(data).decode()}
for key in json.loads(base.read_bytes()):
    extra.pop(key, None)
Path("www/family.json").write_text(json.dumps(extra))
for path in list(extra):
    if "stm32f4xx/" in path or "/dts/st/f4/" in path:
        del extra[path]
collect(ws / "modules/hal/stm32/stm32cube/stm32h7xx", "modules/hal/stm32/stm32cube/stm32h7xx")
# Backport STMicroelectronics/cmsis-device-h7 Include/system_stm32h7xx.h.
# Clang defines __GNUC__ but does not implement GCC's optimize attribute.
header = "/work/modules/hal/stm32/stm32cube/stm32h7xx/soc/system_stm32h7xx.h"
extra[header] = extra[header].replace(
    "#if defined(__GNUC__) && !defined(__ARMCC_VERSION)\n  extern void ExitRun0Mode",
    "#if defined(__GNUC__) && !defined(__clang__) && !defined(__ARMCC_VERSION)\n  extern void ExitRun0Mode",
)
collect(ws / "modules/hal/stm32/dts/st/h7", "hal/dts/st/h7")
Path("www/h7.json").write_text(json.dumps(extra))
for meta in sorted((ws / "mambo/boards").glob("*/*/board.yml")):
    board = yaml.safe_load(meta.read_text())["board"]
    socs = board.get("socs", [])
    if len(socs) == 1 and socs[0]["name"].startswith(("stm32f4", "stm32h7")):
        boards[board["name"]] = socs[0]["name"]
Path("www/boards.json").write_text(json.dumps(boards))
print("Board candidates:", *boards)
