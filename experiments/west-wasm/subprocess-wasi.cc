// SPDX-License-Identifier: Apache-2.0
// Lab only: synchronous WASI host import, no shell, no parallel processes.
#include "subprocess.h"
extern "C" __attribute__((import_module("lab"), import_name("run")))
int lab_run(const char*, int, char*, int);
Subprocess::Subprocess(bool console): use_console_(console) {}
Subprocess::~Subprocess() {}
ExitStatus Subprocess::Finish(){return fd_ == 0 ? ExitSuccess : ExitFailure;}
bool Subprocess::Done() const {return true;}
const std::string& Subprocess::GetOutput() const {return buf_;}
SubprocessSet::SubprocessSet() {}
SubprocessSet::~SubprocessSet(){Clear();}
Subprocess* SubprocessSet::Add(const std::string& cmd, bool console){
  Subprocess* s = new Subprocess(console);
  char msg[4096]={};
  s->fd_=lab_run(cmd.data(),cmd.size(),msg,sizeof(msg)-1);
  s->buf_=msg;
  finished_.push(s);
  return s;
}
bool SubprocessSet::DoWork(){return false;}
Subprocess* SubprocessSet::NextFinished(){
  if(finished_.empty())return nullptr;
  auto s=finished_.front(); finished_.pop();return s;
}
void SubprocessSet::Clear(){while(auto s=NextFinished()) delete s;}
