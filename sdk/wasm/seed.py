# SPDX-License-Identifier: Apache-2.0
"""Generate optional Ninja seeds with the exact packaged browser runtime."""
import gzip
import hashlib
import http.server
import sys
import threading
from functools import partial
from pathlib import Path
from playwright.sync_api import sync_playwright

sdk, template = map(Path, sys.argv[1:3])
files = {p.relative_to(template).as_posix(): p.read_text() for p in template.rglob('*')
         if p.is_file() and not p.is_symlink()}

# Mirror the adapter's NUL-delimited sha256Hex input. VERSION is added by
# package.sh after this step, and no board seed may depend on another seed.
revision = hashlib.sha256()
for path in sorted(sdk.rglob('*'), key=lambda p: p.as_posix()):
    if path.is_file() and path.name != 'VERSION' and not path.name.startswith('seed-'):
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        revision.update(f'west-wasm/{path.relative_to(sdk).as_posix()}={digest}\n\0'.encode())


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


handler = partial(Handler, directory=str(sdk))
with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, sync_playwright() as pw:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    browser = pw.chromium.launch()
    for board in sys.argv[3:] or ['robomaster_board_c', 'robomaster_board_a', 'dm_mc02']:
        page = browser.new_page()
        url = f'http://127.0.0.1:{server.server_port}/'
        page.route('**/*', lambda route: route.continue_() if route.request.url.startswith(url) else route.abort())
        page.goto(url)
        page.on('console', lambda msg: print(msg.text[:250]) if msg.type == 'error' else None)
        raw = page.evaluate("""project => new Promise((resolve,reject) => {
          const worker = new Worker('./ide-worker.js', { type: 'module' });
          worker.onerror = e => reject(Error(e.message));
          worker.onmessage = ({data}) => {
            if ('progress' in data) return;
            if (data.error) return reject(Error(data.error));
            const seed = data.seed;
            seed.entries = [...seed.entries];
            for (const [p,b] of Object.entries(seed.snapshot)) seed.snapshot[p] = b.toBase64();
            resolve(JSON.stringify(seed));
          };
          worker.postMessage(project);
        })""", dict(app='template', board=board, files=files, flags=[], overrides={},
                    family=True, compressed=True, exportSeed=True, pristine=True, revision=revision.hexdigest()))
        page.close()
        pack = gzip.compress(raw.encode(), compresslevel=6, mtime=0)
        if len(pack) >= 25 * 1024 * 1024:
            raise ValueError(f'{board} seed too large')
        (sdk / f'seed-{board}.json.gz').write_bytes(pack)
        print(board, len(pack), flush=True)
    browser.close()
