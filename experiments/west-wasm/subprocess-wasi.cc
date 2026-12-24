// SPDX-License-Identifier: Apache-2.0
#include "subprocess.h"
#include <algorithm>
#include <stdint.h>

// Add submits work without suspending Ninja. Only DoWork waits via JSPI.
// A live Subprocess pointer is the job ID until its completion is consumed.
extern "C" __attribute__((import_module("lab"), import_name("start")))
void lab_start(uintptr_t, const char*, int);
extern "C" __attribute__((import_module("lab"), import_name("next")))
uintptr_t lab_next(int*, char*, int);

Subprocess::Subprocess(bool console) : fd_(-1), use_console_(console) {}
Subprocess::~Subprocess() {}
ExitStatus Subprocess::Finish() {
  return fd_ == 0 ? ExitSuccess : ExitFailure;
}
bool Subprocess::Done() const { return fd_ >= 0; }
const std::string& Subprocess::GetOutput() const { return buf_; }

SubprocessSet::SubprocessSet() {}
SubprocessSet::~SubprocessSet() { Clear(); }

Subprocess* SubprocessSet::Add(const std::string& cmd, bool console) {
  auto s = new Subprocess(console);
  running_.push_back(s);
  lab_start(reinterpret_cast<uintptr_t>(s), cmd.data(), cmd.size());
  return s;
}

bool SubprocessSet::DoWork() {
  if (running_.empty()) return false;
  char msg[4096] = {};
  int status = 1;
  auto s = reinterpret_cast<Subprocess*>(lab_next(&status, msg, sizeof(msg) - 1));
  auto pos = std::find(running_.begin(), running_.end(), s);
  if (pos == running_.end()) return true;
  running_.erase(pos);
  s->fd_ = status;
  s->buf_ = msg;
  finished_.push(s);
  return false;
}

Subprocess* SubprocessSet::NextFinished() {
  if (finished_.empty()) return nullptr;
  auto s = finished_.front();
  finished_.pop();
  return s;
}

void SubprocessSet::Clear() {
  for (auto s : running_) delete s;
  running_.clear();
  while (auto s = NextFinished()) delete s;
}
