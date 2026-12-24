// SPDX-License-Identifier: Apache-2.0
import { cmake, install, tree, llvmTools } from './process-host.js';
self.onmessage = async ({ data: { tool, argv, cwd, env, files, dirs } }) => {
  try {
    const vars = Object.fromEntries(
      env.map((s) => [s.slice(0, s.indexOf('=')), s.slice(s.indexOf('=') + 1)]),
    );
    if (tool === 'cmake')
      return postMessage(await cmake(argv.slice(1), vars, cwd, files, dirs));
    if (llvmTools.includes(tool))
      return postMessage(
        await (await import('./arm.js')).arm(tool, argv.slice(1), cwd, files),
      );
    if (tool === 'ninja')
      return postMessage(
        await (await import('./ninja.js')).ninja(argv, env, cwd, files, dirs),
      );
    const { loadPyodide } = await import('./py/pyodide.mjs');
    const py = await loadPyodide({ indexURL: '/py/' });
    py.unpackArchive(await (await fetch('./west.zip')).arrayBuffer(), 'zip', {
      extractDir: '/runtime',
    });
    py.runPython("import sys; sys.path.insert(0,'/runtime/pylibs')");
    py.FS.mkdirTree('/work');
    install(py.FS, files, dirs);
    py.globals.set(
      'request',
      JSON.stringify({ args: argv.slice(1), cwd, vars }),
    );
    const r = py.runPython(`
import os,sys,io,runpy,json,contextlib,traceback
req=json.loads(request)
os.environ.update(req['vars'])
# west has no default system configuration path on Emscripten.
os.environ.setdefault("WEST_CONFIG_SYSTEM","/etc/westconfig")
os.chdir(req['cwd'])
args=req['args']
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
    postMessage({
      ...JSON.parse(r),
      files: tree(py.FS, '/work', {}, outputDirs),
      dirs: outputDirs,
    });
  } catch (e) {
    postMessage({ code: -1, error: String(e) });
  }
};
