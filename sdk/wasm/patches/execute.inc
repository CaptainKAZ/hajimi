// SPDX-License-Identifier: Apache-2.0
{
    auto const& a = arguments;
    if (a.Commands.size()!=1 || !a.InputFile.empty() || !a.OutputFile.empty() ||
        !a.ErrorFile.empty() || a.Encoding || !a.CommandEcho.empty()) {
      status.SetError("unsupported browser process options (pipeline, file IO, encoding, echo)");
      return false;
    }
    std::string out,err,reason;
    int rc=hjRun(a.Commands.front(),a.WorkingDirectory.empty()?nullptr:a.WorkingDirectory.c_str(),timeout,out,err,reason);
    auto set=[&](std::string const& key,std::string const& value){
      if(!key.empty()) status.GetMakefile().AddDefinition(key,value);
    };
    auto emit=[&](std::string const& text, std::string const& name,bool quiet,bool strip,bool echo,bool error){
      if(quiet) return;
      if(name.empty() || echo) {
        if(error) cmSystemTools::Stderr(text);
        else cmSystemTools::Stdout(text);
      }
      std::vector<char> buf(text.begin(),text.end());
      cmExecuteProcessCommandFixText(buf,strip);
      set(name,buf.data());
    };
    bool merged=!a.OutputVariable.empty() && a.OutputVariable==a.ErrorVariable;
    if(merged) out+=err;
    emit(out,a.OutputVariable,a.OutputQuiet,a.OutputStripTrailingWhitespace,a.EchoOutputVariable,false);
    if(!merged) emit(err,a.ErrorVariable,a.ErrorQuiet,a.ErrorStripTrailingWhitespace,a.EchoErrorVariable,true);
    std::string result=rc<0?reason:std::to_string(rc);
    set(a.ResultVariable,result);
    set(a.ResultsVariable,result);
    if(rc!=0 && !a.CommandErrorIsFatal.empty()){
      status.SetError("browser process failed: "+a.Commands.front().front()+" ("+result+") "+err);
      return false;
    }
    return true;
  }
