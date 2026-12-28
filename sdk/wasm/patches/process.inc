// SPDX-License-Identifier: Apache-2.0
#include <emscripten.h>
#include <unistd.h>
#include <cstdlib>
#include <cstring>
extern char** environ;

// wasm32, one suspended invocation per CMake instance. Do not split shell strings.
EM_ASYNC_JS(int, hj_spawn, (const char** argv, char** envp, const char* dir, double timeout, char** buffers), {
  function readList(ptr) {
    const a = [];
    for (let i=ptr>>>2; HEAPU32[i]; ++i) a.push(UTF8ToString(HEAPU32[i]));
    return a;
  }
  let result;
  try {
    result = await Module['dispatch']({
      argv:readList(argv), env:readList(envp), cwd:dir ? UTF8ToString(dir) : FS.cwd(), timeout:timeout
    }, FS);
  } catch(e) {
    result = {code:-1,error:String(e),stdout:"",stderr:""};
  }
  [result.stdout,result.stderr,result.error].forEach((s,i)=>{
    s=s||"";
    const n=lengthBytesUTF8(s)+1;
    const p=_malloc(n);
    stringToUTF8(s,p,n);
    HEAPU32[(buffers>>>2)+i]=p;
  });
  return result.code;
});

int hjRun(std::vector<std::string> const& cmd, char const* dir, double timeout,
          std::string& out, std::string& err, std::string& reason)
{
  std::vector<const char*> argv;
  for(auto const& a: cmd) argv.push_back(a.c_str());
  argv.push_back(nullptr);
  char* b[3]={};
  int code=hj_spawn(argv.data(),environ,dir,timeout,b);
  out=b[0]; err=b[1]; reason=b[2];
  for(char* p:b) std::free(p);
  return code;
}
