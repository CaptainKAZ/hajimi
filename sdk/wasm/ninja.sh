#!/bin/bash
# SPDX-License-Identifier: Apache-2.0
set -eu
cd ninja-1.12.1
mkdir -p obj
cp "$SRC/patches/subprocess-wasi.cc" src/
sed -i '/struct sigaction old_/d;/sigset_t old_mask_/d' src/subprocess.h
sed -i '/#include <termios.h>/d;109,112d' src/line_printer.cc
sed -i 's/getloadavg(loadavg, 3)/(-1)/' src/util.cc
files="$(sed -n '/^add_library(libninja OBJECT/,/^)/p' CMakeLists.txt | grep '\.cc') src/lexer.cc src/depfile_parser.cc src/ninja.cc src/subprocess-wasi.cc"
export CXX=$WASI_SDK_PATH/bin/clang++
echo "$files" | xargs -n1 -P5 bash -c 'o=obj/$(basename "$0").o; test "$o" -nt "$0" && exit; "$CXX" -std=c++17 -O1 -fno-exceptions -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_GETPID -c "$0" -o "$o"'
"$CXX" obj/*.o -lwasi-emulated-signal -lwasi-emulated-process-clocks -lwasi-emulated-getpid -Wl,-z,stack-size=1048576 -Wl,--strip-all -o ../ninja.wasm
