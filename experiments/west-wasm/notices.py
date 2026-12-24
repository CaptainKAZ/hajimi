# SPDX-License-Identifier: Apache-2.0
"""Include upstream license files next to the staged alpha runtime."""
import os
from pathlib import Path
import sys
from zipfile import ZIP_DEFLATED, ZipFile

workspace = Path(os.environ['ZEPHYR_BASE']).parent
roots = [Path(name) for name in ('CMake-3.31.12', 'ninja-1.12.1', 'node_modules', 'pylibs')]
with ZipFile(Path(sys.argv[1]) / 'notices.zip', 'w', ZIP_DEFLATED) as archive:
    for root in [*roots, workspace]:
        for path in root.rglob('*'):
            if path.is_symlink() or not path.is_file():
                continue
            rel = path.relative_to(root)
            if (path.name.upper().startswith(('COPYING', 'LICENSE', 'NOTICE', 'COPYRIGHT'))
                    or 'LICENSES' in rel.parts):
                archive.write(path, root.name + '/' + rel.as_posix())
    archive.write(Path(__file__).resolve().parents[2] / 'LICENSE', 'hajimi/LICENSE')
    archive.writestr('sources.txt', """https://github.com/zephyrproject-rtos/sdk-ng/releases/tag/v0.17.0
https://github.com/zephyrproject-rtos/sdk-ng/tree/v0.17.0
https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-29
https://github.com/pyodide/pyodide/releases/tag/0.26.4
https://github.com/CaptainKAZ/hajimi/tree/codex/west-wasm-runtime/experiments/west-wasm
""")
