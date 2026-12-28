#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Assemble the browser SDK in a clean workspace. Use only public sources.
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
assets=$(realpath "$1")
work=$(mktemp -d)
cd "$work"
python3 -m venv venv
source venv/bin/activate
python3 -m pip install --disable-pip-version-check west==1.5.0 PyYAML==6.0.2 cmake==3.31.6 ninja==1.11.1.3
PYTHONPATH="$src" python3 "$src/tests/test_projects.py"
python3 "$src/fetch-sources.py"
export ZEPHYR_BASE="$PWD/workspace/zephyr"
curl -fsSL --retry 3 https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-29/wasi-sdk-29.0-x86_64-linux.tar.gz -o wasi.tgz
curl -fsSL --retry 3 https://github.com/zephyrproject-rtos/sdk-ng/releases/download/v0.17.0/toolchain_linux-x86_64_arm-zephyr-eabi.tar.xz -o arm.tar.xz
sha256sum -c <<'EOF'
87d1d1a2879d139cdc624b968efad3d4a97b8078cdff95e63ac88ecafd1a0171  wasi.tgz
c3992a788a0896ecc87f7fb3a3be3f234ec0509220bd4e9dbd99b22edd55e97f  arm.tar.xz
EOF
mkdir wasi arm
tar xf wasi.tgz --strip-components=1 -C wasi
tar xf arm.tar.xz -C arm
export WASI_SDK_PATH="$PWD/wasi"
gcc=$(find "$PWD/arm" -name arm-zephyr-eabi-gcc -print -quit)
ARM_LIBGCC=$("$gcc" -mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard -print-libgcc-file-name)
export ARM_LIBGCC
if [[ -n "${WEST_ORACLE:-}" ]]; then
  python3 -m pip install pyelftools==0.33 pykwalify==1.8.0 jsonschema==4.17.3 packaging
  bash "$src/tests/native.sh" "${gcc%gcc}"
fi
JOBS="${JOBS:-4}" bash "$src/build-process.sh" --stage-sdk "$assets"
# Use the actual browser compiler and virtual paths, never native GCC objects.
python3 -m pip install playwright==1.58.0
if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
  python3 -m playwright install --with-deps chromium
else
  python3 -m playwright install chromium
fi
timeout 1800 python3 "$src/seed.py" "$assets/west-wasm" "$work/workspace/mambo/template"
