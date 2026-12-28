#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
# The pinned source trees are needed for notices.zip even on a cache hit.
test -f ninja.tar.gz || curl -fsSL https://codeload.github.com/ninja-build/ninja/tar.gz/refs/tags/v1.12.1 -o ninja.tar.gz
sha256sum -c <<< "821bdff48a3f683bc4bb3b6f0b5fe7b2d647cf65d52aeb63328c91a6c6df285a  ninja.tar.gz"
tar xf ninja.tar.gz
test -f cm.tgz || curl -fsSL --retry 2 https://codeload.github.com/Kitware/CMake/tar.gz/refs/tags/v3.31.12 -o cm.tgz
sha256sum -c <<< "3fdb27a981972d63fff5d8ac67f348ff3b9b0e83168f0212840a536a5ff2248f  cm.tgz"
tar xf cm.tgz
outputs=(cm.mjs cm.wasm modules.json ninja.wasm)
cache=${HAJIMI_TOOL_CACHE:-}
if [[ -n "$cache" && -f "$cache/SHA256SUMS" ]] &&
   (cd "$cache" && sha256sum -c SHA256SUMS && test -s ninja.wasm && test -s cm.wasm && test -s cm.mjs && test -s modules.json); then
  echo "Reusing cached CMake and Ninja Wasm"
  for file in "${outputs[@]}"; do cp "$cache/$file" www/; done
  exit 0
fi
echo "Building CMake and Ninja Wasm"
if [[ -z "${WASI_SDK_PATH:-}" ]]; then
  curl -fsSL --retry 3 https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-29/wasi-sdk-29.0-x86_64-linux.tar.gz -o wasi.tgz
  sha256sum -c <<< "87d1d1a2879d139cdc624b968efad3d4a97b8078cdff95e63ac88ecafd1a0171  wasi.tgz"
  mkdir wasi
  tar xf wasi.tgz --strip-components=1 -C wasi
  export WASI_SDK_PATH="$PWD/wasi"
fi
bash "$SRC/ninja.sh"
cp ninja.wasm www/
export PATH="$LAB/install/emscripten:$PATH"
export EM_CONFIG=$LAB/emconfig
test -f em.tar.xz || curl -fsSL --retry 2 https://storage.googleapis.com/webassembly/emscripten-releases-builds/linux/6cd98e86d7749ff98b82b7f2ae78eb4f01942788/wasm-binaries.tar.xz -o em.tar.xz
sha256sum -c <<'EOF'
f96cc4df9263e386d70ad37c731959886cb2a7e983b7a68bdc9ccf32402be1bd  em.tar.xz
EOF
test -x install/emscripten/emcc || tar xf em.tar.xz
printf "LLVM_ROOT='%s/install/bin'\nBINARYEN_ROOT='%s/install'\nNODE_JS=['%s']\n" "$LAB" "$LAB" "$(which node)" >emconfig
python3 "$SRC/patches/patch-cmake.py" platform
python3 "$SRC/patches/patch-cmake.py"
emcmake cmake -G Ninja -S CMake-3.31.12 -B cb -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_FLAGS_RELEASE="-O2 -DNDEBUG -fwasm-exceptions" -DCMAKE_C_FLAGS_RELEASE="-O2 -DNDEBUG" -DBUILD_TESTING=OFF -DCMAKE_USE_OPENSSL=OFF -DCMAKE_USE_SYSTEM_ZLIB=OFF -DCMAKE_USE_SYSTEM_CURL=OFF >cfg.log 2>&1 || { tail -100 cfg.log; exit 1; }
ninja -C cb -j${JOBS:-12} cmake >cc.log 2>&1 || { tail -100 cc.log; exit 1; }
python3 "$SRC/link-cmake.py"
if [[ -n "$cache" ]]; then
  mkdir -p "$cache"
  (cd www && cp "${outputs[@]}" "$cache/" && sha256sum "${outputs[@]}" >"$cache/SHA256SUMS")
fi
