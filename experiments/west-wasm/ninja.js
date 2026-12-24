// SPDX-License-Identifier: Apache-2.0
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
    const words = cmd
      .replace(/^: && /, '')
      .replace(/ && :$/, '')
      .trim()
      .split(/\s+/);
    const tool = words.shift().replace(/^\/usr\/bin\//, '');
    if (
      !['clang', 'ld.lld'].includes(tool) ||
      /[;&|<>"'$`\\]/.test(words.join(' '))
    )
      throw Error('unsupported ' + cmd);
    const r = await arm(tool, words, cwd, files);
    for (const [p, b] of Object.entries(r.files || {})) {
      put(p, b);
      files[p] = b;
    }
    mem.set(new TextEncoder().encode(r.stdout + r.stderr).subarray(0, cap), q);
    return r.code;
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
