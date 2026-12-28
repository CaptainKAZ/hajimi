#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Accept only the tested release matching this SDK's source inputs.
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
version=$(python3 "$src/version.py")
assets=$(realpath "$2")
mkdir -p "$assets"
test ! -e "$assets/west-wasm"
cd "$1"
grep -Ex '[0-9a-f]{64}  hajimi-wasm-sdk.tar.gz' SHA256SUMS.txt | sha256sum -c -
test "$(tar -xOzf hajimi-wasm-sdk.tar.gz west-wasm/VERSION)" = "$version"
tar -xzf hajimi-wasm-sdk.tar.gz -C "$assets" west-wasm
