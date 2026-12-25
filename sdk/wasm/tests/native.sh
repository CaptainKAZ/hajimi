#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Run from build.sh's fresh workspace. GCC never runs in the web application.
set -euo pipefail
src=$(cd "$(dirname "$0")/.." && pwd)
export CROSS_COMPILE="$1" ZEPHYR_TOOLCHAIN_VARIANT=cross-compile
export CCACHE_DISABLE=1
cd "$(dirname "$ZEPHYR_BASE")"
mkdir .west project
printf '[manifest]\npath = project\n[zephyr]\nbase = zephyr\n' >.west/config
cat >project/west.yml <<'EOF'
manifest:
  projects:
    - name: zephyr
      url: https://github.com/zephyrproject-rtos/zephyr
      west-commands: scripts/west-commands.yml
EOF
mods=$(PYTHONPATH="$src" python3 -c 'from projects import projects
from pathlib import Path
print(";".join(str(Path(p.path).absolute()) for p in projects(".")))')
west build -o=-j4 -b robomaster_board_c -d "$PWD/native" "$PWD/mambo/template" -- \
  "-DZEPHYR_MODULES=$mods" "-DEXTRA_ZEPHYR_MODULES=$PWD/mambo" \
  -DCMAKE_EXPORT_COMPILE_COMMANDS=ON -DCONFIG_MAIN_STACK_SIZE=4096 >native.log 2>&1 ||
  { tail -100 native.log; exit 1; }
python3 "$src/tests/oracle.py" native >"$WEST_ORACLE"
