// SPDX-License-Identifier: Apache-2.0
import { loadPyodide } from './py/pyodide.mjs';
import { cmake } from './process-host.js';

// West reads CMake metadata between Popen calls. Keep this interpreter
// separate from the Python subprocesses invoked recursively by CMake.
export async function westSession() {
  const [py, archive] = await Promise.all([
    loadPyodide({ indexURL: new URL('./py/', import.meta.url).href }),
    fetch(new URL('./west.zip', import.meta.url)).then((r) => r.arrayBuffer()),
  ]);
  py.unpackArchive(archive, 'zip', { extractDir: '/work' });
  const fs = py.FS;
  function write(path, bytes) {
    fs.mkdirTree(path.slice(0, path.lastIndexOf('/')));
    fs.writeFile(path, bytes);
  }
  function sync(files) {
    for (const name of [
      'CMakeCache.txt',
      'domains.yaml',
      'build.ninja',
      'build_info.yml',
    ]) {
      const p = '/work/build/' + name;
      if (files[p]) write(p, files[p]);
    }
  }
  let version;
  return async (project, flags, generate, compile) => {
    const source = project.root;
    for (const [path, value] of Object.entries(project.files))
      write(source + '/' + path, value);
    for (const [path, value] of Object.entries(project.overrides ?? {}))
      write('/work/' + path, value);
    if (project.snapshot) sync(project.snapshot);
    const argv = [
      'build',
      '-d',
      '/work/build',
      ...(project.sysbuild ? ['--sysbuild'] : []),
      ...(project.snapshot ? [] : ['-b', project.board]),
      source,
      ...(project.snapshot ? [] : ['--', ...flags]),
    ];
    let result, failure;
    py.globals.set('west_args', JSON.stringify(argv));
    py.globals.set('dispatch_cmake', async (request) => {
      const { args, env, cwd } = JSON.parse(request);
      const [tool, ...options] = args;
      console.log('LAB west', JSON.stringify(args));
      try {
        if (tool !== '/usr/bin/cmake' || !cwd.startsWith('/work'))
          throw Error('Unsupported West command ' + tool);
        let response;
        if (options[0] === '--version') {
          response = version ??= await cmake(options, {}, '/work', {});
        } else if (options[0] === '--build') {
          result = await compile(options, env, cwd);
          response = { code: 0, stdout: result.log ?? '', stderr: '' };
        } else {
          response = await generate(options, env, cwd);
          sync(response.files);
        }
        return JSON.stringify([
          response.code,
          response.stdout,
          response.stderr,
        ]);
      } catch (e) {
        failure = e;
        return JSON.stringify([1, '', String(e)]);
      }
    });
    try {
      await py.runPythonAsync(`
import os,sys,subprocess,json
from pyodide.ffi import run_sync
os.chdir('/work')
if '/work/pylibs' not in sys.path: sys.path.insert(0,'/work/pylibs')
os.environ.update(WEST_CONFIG_SYSTEM='/etc/westconfig',ZEPHYR_BASE='/work/zephyr',PATH='/usr/bin')
os.makedirs('/usr/bin',exist_ok=True)
open('/usr/bin/cmake','w').close()
os.chmod('/usr/bin/cmake',0o755)
sys.executable='/usr/bin/python3'
sys.dont_write_bytecode=True
from west.app.main import main
class Process:
 def __init__(self,args,env=None,cwd=None,stdout=None,stderr=None):
  self.args=args
  req=dict(args=list(map(str,args)),env=dict(os.environ if env is None else env),cwd=os.path.abspath(cwd or '.'))
  self.returncode,out,err=json.loads(run_sync(dispatch_cmake(json.dumps(req))))
  self.out=(out+err if stderr==subprocess.STDOUT else out).encode()
  self.err=err.encode()
 def communicate(self):
  return self.out,self.err
def check_output(args,**kw):
 p=Process(args,**kw)
 if p.returncode: raise subprocess.CalledProcessError(p.returncode,args)
 return p.communicate()[0]
subprocess.check_output=check_output
subprocess.Popen=Process
sys.argv=['west']+json.loads(west_args)
try:
 main(sys.argv[1:])
except SystemExit as e:
 if e.code: raise RuntimeError('west exited: '+str(e.code))
`);
    } catch (e) {
      throw failure ?? e;
    } finally {
      py.globals.delete('dispatch_cmake');
    }
    if (!result) throw Error('West returned without building firmware');
    return result;
  };
}
