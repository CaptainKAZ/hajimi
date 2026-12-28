#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
version=$(python3 "$src/version.py")
assets=$(realpath "$1")
mkdir -p "$2"
cd "$2"
printf '%s\n' "$version" >"$assets/west-wasm/VERSION"
tar -C "$assets" -czf hajimi-wasm-sdk.tar.gz west-wasm
sha256sum hajimi-wasm-sdk.tar.gz >SHA256SUMS.txt
echo "$version"
