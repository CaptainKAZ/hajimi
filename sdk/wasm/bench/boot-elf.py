# SPDX-License-Identifier: Apache-2.0
"""Smoke-test the browser's Board C hello_world ELF in Renode, without hardware."""
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

elf = Path("firmware/zephyr.elf")
symbols = subprocess.check_output(["readelf", "-sW", elf], text=True)
expected = "Hello World! robomaster_board_c/stm32f407xx"


def hook(symbol, message):
    match = re.search(rf"^\s*\d+:\s+([0-9a-fA-F]+)\s+\d+\s+FUNC\s+.*\s{symbol}$", symbols, re.M)
    if not match:
        raise ValueError(f"Missing ELF symbol {symbol}")
    # ELF function symbols mark Thumb code in bit zero.
    address = int(match[1], 16) & ~1
    return f"""cpu AddHook {address:#x} "self.InfoLog('{message}')" """


with tempfile.TemporaryDirectory(dir="/tmp") as temp:
    root = Path(temp)
    shutil.copyfile(elf, root / "zephyr.elf")
    script = root / "boot.resc"
    script.write_text(f"""mach create
machine LoadPlatformDescription @platforms/cpus/stm32f4.repl
sysbus LoadELF @{root}/zephyr.elf
sysbus.usart1 CreateFileBackend @{root}/uart.log
{hook('main', 'ENTERED_MAIN')}
{hook('z_arm_fault', 'ARM_FAULT')}
{hook('z_fatal_error', 'ZEPHYR_FATAL')}
emulation RunFor "6.0"
quit
""")
    result = subprocess.run(
        [os.environ.get("RENODE", "renode"), "--disable-xwt", "--plain",
         "-e", f"include @{script}"],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=90,
    )
    Path("firmware/renode.log").write_text(result.stdout)
    result.check_returncode()
    uart = (root / "uart.log").read_text()
    Path("firmware/usart1.log").write_text(uart)
    print(uart, end="")
    if ("ENTERED_MAIN" not in result.stdout or "ARM_FAULT" in result.stdout
            or "ZEPHYR_FATAL" in result.stdout or "Booting Zephyr OS" not in uart
            or expected not in uart.splitlines()):
        raise SystemExit("Boot check failed. Inspect firmware/renode.log and firmware/usart1.log")
    print("PASS  main reached and USART1 greeting verified")
