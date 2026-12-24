# SPDX-License-Identifier: Apache-2.0
from pathlib import Path
import shlex,subprocess,json,os
src=Path(os.environ['SRC'])
cmd=subprocess.check_output(['ninja','-C','cb','-t','commands','cmake'],text=True).splitlines()[-1]
args=shlex.split(cmd)
assert args[:2]==[':', '&&'] and args[-2:]==['&&',':']
args=args[2:-2]
args[args.index('bin/cmake.js')]='../www/cm.mjs'
args+=['-sJSPI','-sMODULARIZE','-sEXPORTED_RUNTIME_METHODS=FS,ENV,callMain','-sEXPORTED_FUNCTIONS=_main,_malloc,_free','-sALLOW_MEMORY_GROWTH','-sFORCE_FILESYSTEM','-sENVIRONMENT=web,worker','-sSTACK_SIZE=4194304','-sASSERTIONS=0','-sINITIAL_MEMORY=67108864']
subprocess.run(args,cwd='cb',check=True)
base=Path('CMake-3.31.12')
modules={'/usr/share/cmake-3.31/'+str(p.relative_to(base)):p.read_text(errors='replace') for folder in ['Modules','Templates'] for p in (base/folder).rglob('*') if p.is_file() and p.suffix in ('.cmake','.in','.txt','.h','.c','.cxx','.bin','.sh','.json','.yaml','.yml')}
Path('www/modules.json').write_text(json.dumps(modules))
for p in src.glob('process-*'):
    if p.suffix in ('.js','.cmake'): (Path('www')/p.name).write_bytes(p.read_bytes())
