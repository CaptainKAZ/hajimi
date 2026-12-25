# SPDX-License-Identifier: Apache-2.0
import base64, json, os, sys, threading, http.server
from pathlib import Path
from playwright.sync_api import sync_playwright
class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self,*a,**kw): super().__init__(*a,directory='www',**kw)
    def end_headers(self):
        if 'coi' in sys.argv:
            self.send_header('Cross-Origin-Embedder-Policy','require-corp')
            self.send_header('Cross-Origin-Opener-Policy','same-origin')
        super().end_headers()
    def guess_type(self,path):
        if path.endswith('worker-entry'): return 'text/javascript'
        return super().guess_type(path)
    def log_message(self,*a): pass
with http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler) as server, sync_playwright() as p:
    threading.Thread(target=server.serve_forever,daemon=True).start()
    browser=p.chromium.launch()
    page=browser.new_page()
    print(browser.version)
    page.on('pageerror',lambda e: print('ERR',e))
    page.on('console',lambda m: print(m.type,m.text[:1100]) if m.type in ('error','warning') or m.text.startswith('LAB') else None)
    url='http://127.0.0.1:%d/'%server.server_port
    page.route('**/*', lambda route: route.continue_() if route.request.url.startswith(url) else route.abort())
    page.goto(url+('?' + sys.argv[2] if len(sys.argv)>2 and sys.argv[2]!='coi' else ''))
    result=page.evaluate('async name=>{let m=await import("./"+name+".js");return await m.test()}',sys.argv[1])
    assert result["isolated"] == ("coi" in sys.argv)
    if len(sys.argv)>2 and (sys.argv[2] == 'board-full-8-export' or sys.argv[2].startswith('board/')):
        artifacts = result['result'].pop('artifacts')
        output = Path('firmware')
        output.mkdir(exist_ok=False)
        for ext in ('elf', 'bin', 'hex', 'stat'):
            data = base64.b64decode(artifacts[ext], validate=True)
            if len(data) != result['result']['firmware'][ext]:
                raise ValueError(f'Incomplete {ext} output')
            (output / f'zephyr.{ext}').write_bytes(data)
    if sys.argv[1] == 'advanced-test' and os.environ.get('WEST_ORACLE'):
        from oracle import inspect
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            for name, data in page.evaluate('() => globalThis.oracleFiles').items():
                path = Path(tmp) / name
                if not path.resolve().is_relative_to(Path(tmp).resolve()):
                    raise ValueError(name)
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(base64.b64decode(data, validate=True))
            native = json.loads(Path(os.environ['WEST_ORACLE']).read_text())
            wasm = inspect(Path(tmp))
            if native != wasm:
                raise ValueError(f'Native vs Wasm: {native} != {wasm}')
            print('Native template and browser template matched', wasm)
    print(result)
    browser.close()
