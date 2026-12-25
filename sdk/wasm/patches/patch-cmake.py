# SPDX-License-Identifier: Apache-2.0
from pathlib import Path
import sys
lab=Path(__file__).resolve().parent
root=Path('CMake-3.31.12')
def replace(name,needle,patch):
    file=root/name
    s=file.read_text()
    if patch in s: return
    if s.count(needle)!=1: raise RuntimeError(name+': unexpected upstream layout')
    file.write_text(s.replace(needle,patch))
if 'platform' in sys.argv:
    tag='if(CMAKE_SYSTEM_NAME STREQUAL "AIX")'
    replace('Utilities/cmlibuv/CMakeLists.txt',tag,'''if(CMAKE_SYSTEM_NAME STREQUAL "Emscripten")
  list(APPEND uv_sources src/unix/no-fsevents.c src/unix/no-proctitle.c src/unix/posix-hrtime.c src/unix/posix-poll.c)
  list(APPEND uv_defines _GNU_SOURCE)
endif()
'''+tag)
    tag='#elif defined(__CYGWIN__)'
    replace('Utilities/cmlibuv/include/uv/unix.h',tag,'#elif defined(__EMSCRIPTEN__)\n# include "posix.h"\n'+tag)
    sys.exit()
tag='bool cmSystemTools::RunSingleCommand(std::vector<std::string> const& command,'
replace('Source/cmSystemTools.cxx',tag,(lab/'process.inc').read_text()+'\n'+tag)
tag='  cmUVProcessChainBuilder builder;'
replace('Source/cmSystemTools.cxx',tag,'''  {
    std::string o,e,reason;
    int rc=hjRun(command,dir,timeout.count(),o,e,reason);
    if(rc<0) e+=reason;
    if(captureStdOut) *captureStdOut=o;
    if(captureStdErr) { if(captureStdErr==captureStdOut) *captureStdErr+=e; else *captureStdErr=e; }
    if(outputflag!=OUTPUT_NONE){
      if(!captureStdOut) cmSystemTools::Stdout(o);
      if(!captureStdErr) cmSystemTools::Stderr(e);
    }
    if(retVal) *retVal=rc;
    return rc>=0 && (retVal || rc==0);
  }
'''+tag)
replace('Source/cmExecuteProcessCommand.cxx',tag,'''  extern int hjRun(std::vector<std::string> const&,char const*,double,std::string&,std::string&,std::string&);
'''+(lab/'execute.inc').read_text()+'\n'+tag)
