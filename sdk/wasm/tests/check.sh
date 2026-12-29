#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Test the unpacked deliverable, using the actual browser adapter without VS Code.
set -euo pipefail
sdk=$(realpath "$1")
tests=$(cd "$(dirname "$0")" && pwd)
repo=$(realpath "$tests/../../..")
export MAMBO_REPO_ROOT=${MAMBO_REPO_ROOT:?Set MAMBO_REPO_ROOT to the pinned Mambo checkout}
MAMBO_REPO_ROOT=$(realpath "$MAMBO_REPO_ROOT")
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
import hashlib, json, os
from pathlib import Path
mambo = Path(os.environ["MAMBO_REPO_ROOT"])
samples = {}
for app in [mambo / "template", mambo / "samples/communication/plotter_demo",
            mambo / "samples/communication/plotter_auto"]:
    samples[app.name] = {p.relative_to(app).as_posix(): p.read_text()
                         for p in app.rglob("*") if p.is_file() and not p.is_symlink()}
# A new board supplied only by the application. No entry in the SDK catalog.
old = 'robomaster_board_c'
board = mambo / 'boards/dji' / old
probe = samples['probe'] = {'CMakeLists.txt': samples['template']['CMakeLists.txt'],
    'src/main.c': 'int main(void) { return 0; }\n', 'prj.conf': '\n',
    'modules/probe/zephyr/module.yml': 'name: probe\nbuild:\n  cmake: .\n',
    'modules/probe/CMakeLists.txt': 'zephyr_compile_definitions(LOCAL_MODULE=1)\n'}
for p in board.iterdir():
    if p.is_file():
        dest = 'boards/dji/hajimi_probe/' + p.name.replace(old, 'hajimi_probe')
        probe[dest] = p.read_text().replace(old, 'hajimi_probe').replace(old.upper(), 'HAJIMI_PROBE')
for p in (mambo / 'lib/ares/board').glob('*'):
    if p.is_file():
        dest = 'lib/ares/board/' + p.name.replace(old, 'hajimi_probe')
        probe[dest] = p.read_text().replace(old, 'hajimi_probe').replace(old.upper(), 'HAJIMI_PROBE')
Path("www/mambo.json").write_text(json.dumps(samples))
root = Path('www/assets')
files = {}
for p in (root / 'west-wasm').rglob('*'):
    if p.is_file():
        if p.stat().st_size >= 25 * 1024 * 1024:
            raise ValueError(f'Pages asset too large: {p}')
        files[str(p.relative_to(root))] = {'sha256': hashlib.sha256(p.read_bytes()).hexdigest()}
(root / 'assets-manifest.json').write_text(json.dumps({'fileHashes': files}))
PY
if [[ ${2:-} == matrix ]]; then
  exec "${BROWSER_PYTHON:-python3}" "$tests/matrix.py"
fi
run() {
  echo "Running $*"
  local log="$PWD/$1-${2:-default}.log"
  timeout 1200 "${BROWSER_PYTHON:-python3}" -u "$tests/browser.py" "$@" >"$log" 2>&1 ||
    { tail -100 "$log"; exit 1; }
  grep -E 'LAB (seed|advanced|adapter measured|measured|sysbuild test)|^\{.isolated' "$log"
}
groups=(robomaster_board_c robomaster_board_a dm_mc02 advanced sysbuild hot)
if [[ -n "${2:-}" ]]; then groups=("$2"); fi
for group in "${groups[@]}"; do
  case "$group" in
    robomaster_board_c|robomaster_board_a|dm_mc02)
      run adapter-test "$group"
      run seed-test "$group" ;;
    advanced) run advanced-test ;;
    sysbuild) run sysbuild-test ;;
    hot) run python-overlay-test; run hot-test staged ;;
    *) echo "Unknown regression group: $group" >&2; exit 2 ;;
  esac
done
