// SPDX-License-Identifier: Apache-2.0
import { splitArgs, splitCommands } from './args.js';
import { llvmTools } from './process-host.js';
import {
  WASI,
  WASIProcExit,
  ConsoleStdout,
  File,
  Directory,
  OpenFile,
  PreopenDirectory,
} from './wasi.js';
import { arm } from './arm.js';
export async function ninja(argv, env, cwd, files) {
  let stdout = '',
    stderr = '';
  const d = new TextDecoder();
  if (argv[1] === '-C') {
    cwd = argv[2];
    argv.splice(1, 2);
  }
  const entries = new Map();
  function dir(path) {
    let map = entries;
    for (const part of path.split('/').filter(Boolean)) {
      if (!map.has(part)) map.set(part, new Directory(new Map()));
      map = map.get(part).contents;
    }
    return map;
  }
  function put(p, b) {
    const i = p.lastIndexOf('/');
    dir(p.slice(0, i)).set(p.slice(i + 1), new File(b));
  }
  for (const [p, b] of Object.entries(files)) put(p, b);
  const w = new WASI(argv, env, [
    new OpenFile(new File([])),
    new ConsoleStdout((b) => (stdout += d.decode(b))),
    new ConsoleStdout((b) => (stderr += d.decode(b))),
    new PreopenDirectory('.', dir(cwd)),
    new PreopenDirectory('/work', dir('/work')),
    new PreopenDirectory('/usr', dir('/usr')),
  ]);
  async function run(ptr, len, q, cap) {
    const mem = new Uint8Array(w.inst.exports.memory.buffer);
    const cmd = d.decode(mem.subarray(ptr, ptr + len));
    console.log('LAB action', cmd);
    let directory = cwd;
    let output = '';
    let code = 0;
    for (const words of splitCommands(cmd)) {
      if (words.length === 1 && words[0] === ':') continue;
      if (words[0] === 'cd') {
        if (
          words.length !== 2 ||
          !words[1].startsWith('/work/') ||
          words[1]
            .slice(1)
            .split('/')
            .some((p) => !p || p === '.' || p === '..')
        )
          throw Error('unsupported directory ' + words[1]);
        directory = words[1];
        continue;
      }
      const r = await execute(words, directory);
      output += r.stdout + r.stderr;
      code = r.code;
      if (code) break;
    }
    mem.set(new TextEncoder().encode(output).subarray(0, cap), q);
    return code;
  }
  async function execute(words, cwd) {
    const tool = words.shift().replace(/^\/usr\/bin\//, '');
    if (!llvmTools.includes(tool)) throw Error('unsupported ' + tool);
    let r;
    if (
      (tool === 'clang' || tool === 'clang++') &&
      words.includes('-fuse-ld=lld') &&
      !words.some((a) => ['-c', '-E', '-S'].includes(a))
    ) {
      // WASI cannot spawn ld. Ask Clang to expand the link flags and
      // accept only a single link job with no compiler or shell steps.
      const args = words.filter((a) => a !== '-fuse-ld=lld');
      const plan = await arm(tool, ['-###', ...args], cwd, files);
      const jobs = plan.stderr.split('\n').filter((s) => /^\s*"/.test(s));
      if (plan.code || plan.stderr.includes('error:') || jobs.length !== 1)
        throw Error('unsupported link plan ' + plan.stderr);
      const [driver, ...flags] = splitArgs(jobs[0]);
      if (!['ld', 'ld.lld'].includes(driver))
        throw Error('unexpected linker ' + driver);
      console.log('LAB link', JSON.stringify(flags));
      r = await arm('ld.lld', flags, cwd, files);
    } else {
      r = await arm(tool, words, cwd, files);
    }
    for (const [p, b] of Object.entries(r.files || {})) {
      put(p, b);
      files[p] = b;
    }
    return r;
  }
  const { instance } = await WebAssembly.instantiateStreaming(
    fetch('./ninja.wasm'),
    {
      wasi_snapshot_preview1: w.wasiImport,
      lab: { run: new WebAssembly.Suspending(run) },
    },
  );
  w.inst = instance;
  let code = 0;
  try {
    await WebAssembly.promising(instance.exports._start)();
  } catch (e) {
    if (e instanceof WASIProcExit) code = e.code;
    else throw e;
  }
  return {
    stdout,
    stderr,
    code,
    files: Object.fromEntries(
      Object.entries(files).filter(([p]) => p.startsWith('/work/')),
    ),
  };
}
