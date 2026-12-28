#!/bin/bash
# SPDX-License-Identifier: Apache-2.0
set -eo pipefail
export SRC=$(cd "$(dirname "$0")" && pwd)
export LAB=$(mktemp -d)
echo "Experiment directory: $LAB"
cd "$LAB"
bash "$SRC/prepare.sh"
bash "$SRC/tools.sh"
node "$SRC/tests/args.test.mjs"
cp "$SRC"/runtime/*.js "$SRC"/tests/*.js "$SRC"/tests/process-test.cmake www/
if [ "${1:-}" = --stage-sdk ]; then
  mkdir resources
  echo "fc2ef6bae7758f381e894670f0fa07bf3b7fff4e4b326d91f650aa4490c469af  node_modules/microbit-clang-wasm/gen/llvm-resources.tar" | sha256sum -c -
  tar xf node_modules/microbit-clang-wasm/gen/llvm-resources.tar -C resources
  export CLANG_RESOURCE_DIR=$PWD/resources/lib/clang/21
  PYTHONPATH="$PWD/pylibs" python3 "$SRC/pack-board-c.py"
  python3 "$SRC/pack-family.py"
  python3 "$SRC/stage-sdk.py" "$2"
  python3 "$SRC/notices.py" "$2/west-wasm"
  exit 0
fi
mkdir -p nativeproc
cp "$SRC/tests/process-test.cmake" nativeproc/CMakeLists.txt
cmake -S nativeproc -B nativeproc/out -G Ninja >native-process.log
for mode in plain coi; do
 for t in process-test project boards; do
  output="$t-$mode.log"
  timeout 180 "${BROWSER_PYTHON:-python3}" -u "$SRC/tests/browser.py" worker "$t" "$mode" >"$output" 2>&1
  tail -1 "$output"
 done
done
