// SPDX-License-Identifier: Apache-2.0
export function splitArgs(cmd) {
  const jobs = splitCommands(cmd);
  if (jobs.length !== 1) throw Error('expected one command');
  return jobs[0];
}
export function splitCommands(cmd) {
  const jobs = [];
  let result = [];
  let word = '',
    quote = '',
    started = false;
  for (let i = 0; i < cmd.length; ++i) {
    const c = cmd[i];
    if (!quote && /[ \t]/.test(c)) {
      if (started) result.push(word);
      word = '';
      started = false;
      continue;
    }
    // Support only Ninja's text report from llvm-readelf, in the current directory.
    if (
      !quote &&
      !started &&
      c === '>' &&
      /^(?:\/usr\/bin\/)?llvm-readelf$/.test(result[0])
    ) {
      const match = /^>\s+([A-Za-z0-9_][A-Za-z0-9_.-]*)\s*(?=&&|$)/.exec(
        cmd.slice(i),
      );
      if (!match) throw Error('unsupported report path');
      result.report = match[1];
      i += match[0].length - 1;
      continue;
    }
    if (!quote && c === '&' && cmd[i + 1] === '&') {
      if (started) result.push(word);
      if (!result.length) throw Error('empty command');
      jobs.push(result);
      result = [];
      word = '';
      started = false;
      ++i;
      continue;
    }
    started = true;
    if (quote && c === quote) quote = '';
    else if (!quote && (c === '"' || c === "'")) quote = c;
    else if (c === '\\' && quote !== "'") {
      if (++i >= cmd.length) throw Error('missing escaped character');
      word += cmd[i];
    } else if (
      (!quote && /[;&|<>]/.test(c)) ||
      (quote !== "'" && /[$\x60]/.test(c)) ||
      /[\r\n]/.test(c)
    ) {
      throw Error('unsupported command ' + cmd);
    } else word += c;
  }
  if (quote) throw Error('unmatched quote');
  if (started) result.push(word);
  if (!result.length) throw Error('empty command');
  jobs.push(result);
  return jobs;
}
