#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Test the unpacked deliverable, using the actual browser adapter without VS Code.
set -euo pipefail
sdk=$(realpath "$1")
tests=$(cd "$(dirname "$0")" && pwd)
repo=$(realpath "$tests/../../..")
cd "$(mktemp -d)"
mkdir -p www/assets
ln -s "$sdk" www/assets/west-wasm
touch www/index.html
cp "$tests"/*-test.js www/
echo 'module.exports = {}' >stub.cjs
"$repo/node_modules/.bin/esbuild" "$repo/packages/vscode-ext/src/default-core-adapter.ts" \
  --bundle --platform=browser --format=esm --alias:vscode="$PWD/stub.cjs" \
  --alias:node:zlib="$repo/packages/vscode-ext/src/just-bash-stubs/node-zlib.ts" --outfile=www/adapter.js
python3 - <<'PY'
import hashlib, json
from pathlib import Path
root = Path('www/assets')
files = {}
for p in (root / 'west-wasm').rglob('*'):
    if p.is_file():
        if p.stat().st_size >= 25 * 1024 * 1024:
            raise ValueError(f'Pages asset too large: {p}')
        files[str(p.relative_to(root))] = {'sha256': hashlib.sha256(p.read_bytes()).hexdigest()}
(root / 'assets-manifest.json').write_text(json.dumps({'fileHashes': files}))
PY
run() {
  echo "Running $*"
  local log="$PWD/$1-${2:-default}.log"
  timeout 1200 "${BROWSER_PYTHON:-python3}" -u "$tests/browser.py" "$@" >"$log" 2>&1 ||
    { tail -100 "$log"; exit 1; }
  grep -E 'LAB (adapter measured|measured|sysbuild test)|^\{.isolated' "$log"
}
for board in robomaster_board_c robomaster_board_a dm_mc02; do
  run adapter-test "$board"
done
run python-overlay-test
run sysbuild-test
run hot-test staged
