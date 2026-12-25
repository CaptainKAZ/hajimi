#!/bin/bash
# SPDX-License-Identifier: Apache-2.0
set -eo pipefail
export SRC=$(cd "$(dirname "$0")" && pwd)
export LAB=$(mktemp -d)
echo "Experiment directory: $LAB"
cd "$LAB"
bash "$SRC/prepare.sh"
export PATH="$LAB/install/emscripten:$PATH"
export EM_CONFIG=$LAB/emconfig
test -f em.tar.xz || curl -fsSL --retry 2 https://storage.googleapis.com/webassembly/emscripten-releases-builds/linux/6cd98e86d7749ff98b82b7f2ae78eb4f01942788/wasm-binaries.tar.xz -o em.tar.xz
test -f cm.tgz || curl -fsSL --retry 2 https://codeload.github.com/Kitware/CMake/tar.gz/refs/tags/v3.31.12 -o cm.tgz
sha256sum -c <<'EOF'
3fdb27a981972d63fff5d8ac67f348ff3b9b0e83168f0212840a536a5ff2248f  cm.tgz
f96cc4df9263e386d70ad37c731959886cb2a7e983b7a68bdc9ccf32402be1bd  em.tar.xz
EOF
test -x install/emscripten/emcc || tar xf em.tar.xz
printf "LLVM_ROOT='%s/install/bin'\nBINARYEN_ROOT='%s/install'\nNODE_JS=['%s']\n" "$LAB" "$LAB" "$(which node)" >emconfig
if [ ! -f cb/build.ninja ] || [ "$SRC/patches/process.inc" -nt cb/build.ninja ] || [ "$SRC/patches/execute.inc" -nt cb/build.ninja ] || [ "$SRC/patches/patch-cmake.py" -nt cb/build.ninja ]; then
 tar xf cm.tgz
 python3 "$SRC/patches/patch-cmake.py" platform
 python3 "$SRC/patches/patch-cmake.py"
 emcmake cmake -G Ninja -S CMake-3.31.12 -B cb -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_FLAGS_RELEASE="-O2 -DNDEBUG -fwasm-exceptions" -DCMAKE_C_FLAGS_RELEASE="-O2 -DNDEBUG" -DBUILD_TESTING=OFF -DCMAKE_USE_OPENSSL=OFF -DCMAKE_USE_SYSTEM_ZLIB=OFF -DCMAKE_USE_SYSTEM_CURL=OFF >cfg.log 2>&1 || { tail -100 cfg.log; exit 1; }
fi
ninja -C cb -j${JOBS:-12} cmake >cc.log 2>&1 || { tail -100 cc.log; exit 1; }
python3 "$SRC/link-cmake.py"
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
