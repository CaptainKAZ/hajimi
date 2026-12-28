# SPDX-License-Identifier: Apache-2.0
"""Comparable firmware properties, excluding addresses of individual functions."""
import json
import re
import struct
import subprocess
import sys
from pathlib import Path


def inspect(build):
    zephyr = build / 'zephyr'
    config = dict(re.findall(r'^(CONFIG_\w+)=(.+)$', (zephyr / '.config').read_text(), re.M))
    headers = zephyr / 'include/generated/zephyr'
    definitions = dict(re.findall(r'^#define (\w+)[ \t]+(.*)$',
                                  (headers / 'autoconf.h').read_text(), re.M))
    devtree = dict(re.findall(r'^#define (DT_CHOSEN_\w+)[ \t]+(.*)$',
                              (headers / 'devicetree_generated.h').read_text(), re.M))
    keys = ['CONFIG_' + k for k in ('ARM', 'BOARD', 'SOC', 'FLASH_BASE_ADDRESS',
            'MAIN_STACK_SIZE', 'MOTOR', 'CAN', 'PID', 'MAIN_THREAD_PRIORITY')]
    commands = json.loads((build / 'compile_commands.json').read_text())
    app = next(c['command'] for c in commands if c['file'].endswith('/src/main.c'))
    cpu = re.search(r'-mcpu=([\w-]+)', app).group(1)
    elf = zephyr / 'zephyr.elf'
    header = elf.read_bytes()[:52]
    entry = struct.unpack_from('<I', header, 24)[0]
    vectors = (zephyr / 'zephyr.bin').read_bytes()[:8]
    reset = struct.unpack_from('<I', vectors, 4)[0]
    symbols = subprocess.check_output(['readelf', '-Ws', elf], text=True)
    sections = subprocess.check_output(['readelf', '-WS', elf], text=True)
    linker = (zephyr / 'linker.cmd').read_text()
    assert header[:6] == b'\x7fELF\x01\x01' and struct.unpack_from('<H', header, 18)[0] == 40
    assert entry & 1 and reset & 1 and '_vector_start' in linker
    assert re.search(r'\s\.?text\s+PROGBITS', sections)
    for name in ('main', 'z_cstart', 'z_arm_reset', '_vector_start'):
        assert re.search(r'\s' + name + r'$', symbols, re.M), name
    return {'config': {k: config[k] for k in keys}, 'autoconf': {k: definitions[k] for k in keys},
            'chosen': {k: devtree[k] for k in ('DT_CHOSEN_zephyr_console', 'DT_CHOSEN_zephyr_flash')},
            'cpu': cpu, 'thumb': '-mthumb' in app}


if __name__ == '__main__':
    print(json.dumps(inspect(Path(sys.argv[1])), sort_keys=True))
