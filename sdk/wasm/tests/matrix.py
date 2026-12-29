# SPDX-License-Identifier: Apache-2.0
"""Run via check.sh <sdk> matrix. Keep each pristine build in a separate browser."""
from concurrent.futures import ThreadPoolExecutor
from itertools import product
import json
import os
from pathlib import Path
import subprocess
import sys
from urllib.parse import quote

root = Path(os.environ['MAMBO_REPO_ROOT'])
browser = Path(__file__).with_name('browser.py')
boards = sorted({p.parent.name for p in (root / 'boards').rglob('board.yml')})
apps = {}
for cmake in sorted((root / 'samples').rglob('CMakeLists.txt')):
    folder = cmake.parent
    if not (folder / 'prj.conf').is_file():
        continue
    files = {}
    for p in folder.rglob('*'):
        if not p.is_file() or p.is_symlink():
            continue
        try:
            files[p.relative_to(root).as_posix()] = p.read_text(encoding='utf-8')
        except UnicodeDecodeError:
            continue  # e.g. prebuilt sample_linux/example
    apps[folder.relative_to(root).as_posix()] = files
if not boards or not apps:
    raise ValueError('No samples or boards discovered')
Path('www/matrix.json').write_text(json.dumps(apps))
jobs = int(os.getenv('MATRIX_JOBS', '4'))
out = Path.cwd()
print('Logs:', out, flush=True)


def run(pair):
    board, app = pair
    log = out / (board + '-' + app.replace('/', '-') + '.log')
    query = ','.join(quote(value, safe='') for value in (board, app, str(jobs)))
    with log.open('w') as stream:
        result = subprocess.run(['timeout', '600', sys.executable, str(browser),
                                 'matrix-test', query], stdout=stream, stderr=subprocess.STDOUT)
    text = log.read_text(errors='replace')
    ok = result.returncode == 0 and 'LAB PASS' in text
    print('PASS' if ok else 'FAIL', board, app, flush=True)
    return dict(board=board, app=app, passed=ok, exitCode=result.returncode, log=log.name)


with ThreadPoolExecutor(int(os.getenv('MATRIX_WORKERS', '1'))) as pool:
    rows = list(pool.map(run, product(boards, apps)))
(out / 'results.json').write_text(json.dumps(rows, indent=2))
print(sum(row['passed'] for row in rows), '/', len(rows), 'passed')
sys.exit(int(any(not row['passed'] for row in rows)))
