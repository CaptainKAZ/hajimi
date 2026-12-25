// SPDX-License-Identifier: Apache-2.0
import { loadPyodide } from './py/pyodide.mjs';
import { cmake } from './process-host.js';

// Only the Popen and version queries used by west build --cmake-only.
export async function configure(files) {
  const py = await loadPyodide({ indexURL: '/py/' });
  py.unpackArchive(await (await fetch('./west.zip')).arrayBuffer(), 'zip', {
    extractDir: '/work',
  });
  py.FS.writeFile('/work/CMakeLists.txt', files['/work/CMakeLists.txt']);
  let result;
  py.globals.set('invoke', async (request) => {
    const [tool, ...args] = JSON.parse(request);
    if (tool != '/bin/cmake') throw Error('unsupported west command ' + tool);
    console.log('LAB west', args.join(' '));
    const r = await cmake(args, {}, '/work', files);
    if (!args.includes('--version')) result = r;
    return JSON.stringify([r.code, r.stdout, r.stderr]);
  });
  await py.runPythonAsync(`
import os,sys,subprocess,json
from pyodide.ffi import run_sync
os.chdir('/work')
sys.path.insert(0,'/work/pylibs')
os.environ.update(WEST_CONFIG_SYSTEM='/etc/westconfig',ZEPHYR_BASE='/work/zephyr',PATH='/bin')
os.makedirs('/bin',exist_ok=True)
open('/bin/cmake','w').close()
os.chmod('/bin/cmake',0o755)
from west.app.main import main
class Process:
 def __init__(self,args,env=None):
  if env is not None: raise NotImplementedError('custom environment')
  self.args=args
  self.returncode,self.out,self.err=json.loads(run_sync(invoke(json.dumps(args))))
 def communicate(self):
  if self.returncode: print(self.err,file=sys.stderr)
  return self.out.encode(), self.err.encode()
def version(args,**kw):
 if args!=['/bin/cmake','--version']: raise NotImplementedError(args)
 p=Process(args)
 if p.returncode: raise subprocess.CalledProcessError(p.returncode,args)
 return p.communicate()[0]
subprocess.check_output=version
subprocess.Popen=Process
try:
 main(['build','--cmake-only','-b','robomaster_board_c','-d','/work/build','/work','--',
       '-DCMAKE_MAKE_PROGRAM=/usr/bin/ninja','-DCMAKE_TOOLCHAIN_FILE=/work/toolchain.cmake'])
except SystemExit as e:
 if e.code: raise RuntimeError(e.code)
`);
  return result;
}
