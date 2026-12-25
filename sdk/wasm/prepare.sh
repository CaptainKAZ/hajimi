#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
: "${ZEPHYR_BASE:?set ZEPHYR_BASE to a Zephyr checkout}"
: "${WASI_SDK_PATH:?set WASI_SDK_PATH to a WASI SDK installation}"
test -f "$ZEPHYR_BASE/scripts/west-commands.yml"
mkdir -p www
printf '{"private":true}\n' >package.json
npm install --no-audit --no-fund --ignore-scripts --registry=https://registry.npmjs.org \
  @bjorn3/browser_wasi_shim@0.4.2 esbuild@0.28.2 pyodide@0.26.4 microbit-clang-wasm@21.11.0-alpha.1
python3 -m pip install --disable-pip-version-check --target pylibs west==1.5.0 jsonschema==4.17.3 pyelftools==0.33
python3 - <<'PY'
import os,zipfile,pathlib
with zipfile.ZipFile('www/west.zip','w',zipfile.ZIP_DEFLATED) as z:
    z.writestr('.west/config','[manifest]\npath = project\n[zephyr]\nbase = zephyr\n')
    z.writestr('project/west.yml','''manifest:
  projects:
    - name: zephyr
      url: https://github.com/zephyrproject-rtos/zephyr
      west-commands: scripts/west-commands.yml
''')
    for root,prefix in [(pathlib.Path('pylibs'),'pylibs'),(pathlib.Path(os.environ['ZEPHYR_BASE'])/'scripts','zephyr/scripts')]:
        for p in root.rglob('*'):
            if p.is_file() and not p.is_symlink() and p.suffix not in ('.pyc','.so') and '__pycache__' not in p.parts:
                z.write(p,prefix+'/'+str(p.relative_to(root)))
PY
python3 "$SRC/pack-board.py"
es=node_modules/.bin/esbuild
"$es" "$SRC/../../packages/core/src/wasi-llvm-app.ts" --bundle --format=esm --outfile=www/llvm.js
"$es" node_modules/@bjorn3/browser_wasi_shim/dist/index.js --bundle --format=esm --outfile=www/wasi.js
cp -r node_modules/pyodide www/py
wheel=PyYAML-6.0.1-cp312-cp312-pyodide_2024_0_wasm32.whl
curl -fsSL --retry 2 "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/$wheel" -o "www/py/$wheel"
sha256sum -c <<< "7e2c1229550f6e6c64398b551fd70d641709a02df9ae08449c6625451ab68c2a  www/py/$wheel"
cp node_modules/microbit-clang-wasm/gen/llvm.core.wasm www/llvm.wasm
sha256sum -c <<< "21ae6e9371064766efadd978ddc81cb9573669072583b7d9f4fc49c1c810b7ec  www/llvm.wasm"
gzip -6 -n -c www/llvm.wasm >www/llvm.wasm.gz
bash "$SRC/ninja.sh"
cp ninja.wasm www/
touch www/index.html
