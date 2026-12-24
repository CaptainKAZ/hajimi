# SPDX-License-Identifier: Apache-2.0
"""Stage the optional browser toolchain inside a Pages assets directory."""
import gzip
from pathlib import Path
from shutil import copyfile
import sys

source = Path(__file__).resolve().parent
assets = Path(sys.argv[1]) / "west-wasm"
scripts = """args.js arm.js board-c.js bootstrap.js compile-files.js compile-worker.js hot-objects.js ide-worker.js
ninja.js process-child.js process-host.js python-session.js west-entry.js""".split()
runtime = """llvm.js llvm.wasm.gz ninja.wasm cm.mjs cm.wasm modules.json boards.json
west.zip wasi.js py/pyodide.mjs py/pyodide.asm.js py/pyodide.asm.wasm
py/python_stdlib.zip py/pyodide-lock.json
py/PyYAML-6.0.1-cp312-cp312-pyodide_2024_0_wasm32.whl""".split()
bundles = ["zeph.json", "family.json", "h7.json"]
www = Path("www")
for name in runtime + bundles:
    if not (www / name).is_file():
        raise FileNotFoundError(name)
assets.mkdir(parents=True, exist_ok=False)
(assets / "py").mkdir()
for name in runtime:
    copyfile(www / name, assets / name)
for name in scripts:
    copyfile(source / name, assets / name)
for name in bundles:
    (assets / (name + ".gz")).write_bytes(
        gzip.compress((www / name).read_bytes(), compresslevel=6, mtime=0)
    )
