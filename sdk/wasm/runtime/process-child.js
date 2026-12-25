// SPDX-License-Identifier: Apache-2.0
import { cmake, install, tree, llvmTools } from './process-host.js';
function equalBytes(a, b) {
  if (a === b) return true;
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

let interpreter;
self.onmessage = async ({
  data: { tool, argv, cwd, env, files, dirs, persistent },
}) => {
  // Return only changed files from the isolated filesystem. Keep all directory
  // metadata so empty folders and syscall links remain observable.
  function reply(result) {
    const changed = {};
    for (const [p, b] of Object.entries(result.files)) {
      if (p.startsWith('/work/') && !equalBytes(files[p], b)) changed[p] = b;
    }
    postMessage({ ...result, files: changed });
  }
  try {
    const vars = Object.fromEntries(
      env.map((s) => [s.slice(0, s.indexOf('=')), s.slice(s.indexOf('=') + 1)]),
    );
    if (tool === 'cmake')
      return reply(await cmake(argv.slice(1), vars, cwd, files, dirs));
    if (llvmTools.includes(tool))
      return postMessage(
        await (await import('./arm.js')).arm(tool, argv.slice(1), cwd, files),
      );
    if (tool === 'ninja')
      return reply(
        await (
          await import('./ninja.js')
        ).ninja(argv, env, cwd, { ...files }, dirs),
      );
    const { loadPyodide } = await import('./py/pyodide.mjs');
    if (!interpreter) {
      const py = (interpreter = await loadPyodide({
        indexURL: new URL('./py/', import.meta.url).href,
      }));
      if (persistent) {
        // Load Pyodide's matching libyaml extension before the pure-Python fallback.
        await py.loadPackage('pyyaml');
        py.runPython('from yaml import CSafeLoader');
      }
      py.unpackArchive(
        await (
          await fetch(new URL('./west.zip', import.meta.url))
        ).arrayBuffer(),
        'zip',
        {
          extractDir: '/runtime',
        },
      );
      py.runPython("import sys; sys.path.insert(0,'/runtime/pylibs')");
      py.FS.mkdirTree('/work');
      py.runPython(
        'import os; base_env=dict(os.environ); base_path=sys.path[:]; sys.dont_write_bytecode=True',
      );
    }
    const py = interpreter;
    if (tool === 'preload') return postMessage({ ready: true });
    // CMake renames and removes temporary files between requests. Recreate
    // just the writable tree so an old file cannot leak into the next script.
    if (persistent && py.FS.analyzePath('/work/build').exists) {
      py.runPython(
        "import os,shutil; os.chdir('/work'); shutil.rmtree('/work/build')",
      );
    }
    install(py.FS, files, dirs);
    py.globals.set(
      'request',
      JSON.stringify({ args: argv.slice(1), cwd, vars }),
    );
    const r = py.runPython(`
import os,sys,io,runpy,json,contextlib,traceback
os.environ.clear()
os.environ.update(base_env)
sys.path[:]=base_path
req=json.loads(request)
os.environ.update(req['vars'])
# west has no default system configuration path on Emscripten.
os.environ.setdefault("WEST_CONFIG_SYSTEM","/etc/westconfig")
os.chdir(req['cwd'])
args=req['args']
# kconfigfunctions binds the devicetree at import time, once per image.
if args and args[0].endswith('/kconfig.py'):
 sys.modules.pop(os.environ.get('KCONFIG_FUNCTIONS','kconfigfunctions'),None)
out,err=io.StringIO(),io.StringIO()
code=0
with contextlib.redirect_stdout(out),contextlib.redirect_stderr(err):
 try:
  if args in (['-V'],['--version']):
   print('Python',sys.version.split()[0])
  elif args[0]=='-m':
   sys.argv=args[1:]
   runpy.run_module(args[1],run_name='__main__',alter_sys=True)
  elif args[0]=='-c':
   sys.argv=['-c']+args[2:]
   exec(args[1],{'__name__':'__main__'})
  else:
   sys.argv=args
   sys.path.insert(0,os.path.dirname(os.path.abspath(args[0])))
   runpy.run_path(args[0],run_name='__main__')
 except SystemExit as e:
  code=e.code if isinstance(e.code,int) else int(e.code is not None)
  if e.code is not None and not isinstance(e.code,int): print(e.code,file=sys.stderr)
 except BaseException:
  traceback.print_exc()
  code=1
json.dumps(dict(stdout=out.getvalue(),stderr=err.getvalue(),code=code))
`);
    const outputDirs = [];
    reply({
      ...JSON.parse(r),
      files: persistent
        ? py.FS.analyzePath('/work/build').exists
          ? tree(py.FS, '/work/build', {}, outputDirs)
          : {}
        : tree(py.FS, '/work', {}, outputDirs),
      dirs: outputDirs,
    });
  } catch (e) {
    postMessage({ code: -1, error: String(e) });
  }
};
