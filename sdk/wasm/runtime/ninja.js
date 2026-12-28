// SPDX-License-Identifier: Apache-2.0
import { splitArgs, splitCommands } from './args.js';
import { cmake, llvmTools } from './process-host.js';
import {
  WASI,
  WASIProcExit,
  ConsoleStdout,
  File,
  Directory,
  OpenFile,
  PreopenDirectory,
} from './wasi.js';
import { arm, llvmModule } from './arm.js';
import { packFiles } from './compile-files.js';
import { flatMapToFileTree } from './llvm.js';
let ninjaModule;
export async function ninja(
  argv,
  env,
  cwd,
  files,
  dirs = [],
  python,
  scopedProbe = false,
  cache,
  imageJobs,
  report,
) {
  let stdout = '',
    stderr = '';
  const d = new TextDecoder();
  if (argv[1] === '-C') {
    cwd = argv[2];
    argv.splice(1, 2);
  }
  const pool = [];
  let packed, sincePack;
  const entries = new Map();
  function dir(path) {
    let map = entries;
    for (const part of path.split('/').filter(Boolean)) {
      if (!map.has(part)) map.set(part, new Directory(new Map()));
      map = map.get(part).contents;
    }
    return map;
  }
  // Keep one LLVM view of the Ninja filesystem for a build. Publish each
  // completed output before dependent commands can start.
  let root;
  function put(p, b) {
    if (root) {
      const parts = p.split('/').filter(Boolean);
      const name = parts.pop();
      let node = root;
      for (const part of parts) node = node[part] ??= {};
      node[name] = b;
    }
    if (sincePack) sincePack[p] = b;
    for (const slot of pool) slot.updates[p] = b;
    const i = p.lastIndexOf('/');
    // The bundled WASI shim clones a Uint8Array. Immutable source files
    // already owning their entire buffer can be mounted directly.
    const immutable =
      !p.startsWith('/work/build/') &&
      b.byteOffset === 0 &&
      b.byteLength === b.buffer.byteLength;
    dir(p.slice(0, i)).set(p.slice(i + 1), new File(immutable ? b.buffer : b));
  }
  for (const [p, b] of Object.entries(files)) put(p, b);
  for (const entry of dirs) {
    if (typeof entry === 'string') dir(entry);
    else {
      const i = entry.path.lastIndexOf('/');
      const target = dir(entry.target);
      dir(entry.path.slice(0, i)).set(
        entry.path.slice(i + 1),
        new Directory(target),
      );
    }
  }
  const stream = (error) => {
    const decoder = new TextDecoder();
    return new ConsoleStdout((bytes) => {
      const text = decoder.decode(bytes, { stream: true });
      if (error) stderr += text;
      else stdout += text;
      report?.(text, error);
    });
  };
  const w = new WASI(argv, env, [
    new OpenFile(new File([])),
    stream(false), stream(true),
    new PreopenDirectory('.', dir(cwd)),
    new PreopenDirectory('/work', dir('/work')),
    new PreopenDirectory('/usr', dir('/usr')),
  ]);
  if (cache) root = flatMapToFileTree(files);
  const pending = new Map();
  const workers = Number(argv.find((arg) => /^-j[1-9]\d*$/.test(arg))?.slice(2) ?? 0);
  function start(id, ptr, len) {
    const cmd = d.decode(
      new Uint8Array(w.inst.exports.memory.buffer, ptr, len),
    );
    pending.set(
      id,
      run(cmd).then(
        (r) => ({ ...r, id }),
        (e) => {
          console.error('LAB command failed', cmd, String(e));
          return { id, code: 1, output: String(e) };
        },
      ),
    );
  }
  async function next(status, q, cap) {
    const result = await Promise.race(pending.values());
    pending.delete(result.id);
    const memory = w.inst.exports.memory.buffer;
    new DataView(memory).setInt32(status, result.code, true);
    new Uint8Array(memory).set(
      new TextEncoder().encode(result.output).subarray(0, cap),
      q,
    );
    return result.id;
  }
  async function compile(words, cwd) {
    const wasmModule = await llvmModule();
    let slot = pool.find((s) => !s.busy);
    let snapshot;
    if (!slot) {
      if (pool.length >= workers) throw Error('Ninja exceeded worker limit');
      slot = {
        worker: new Worker(new URL('./compile-worker.js', import.meta.url), {
          type: 'module',
        }),
        updates: {},
      };
      pool.push(slot);
      if (cache) {
        if (!packed) {
          packed = packFiles(files);
          sincePack = {};
        }
        snapshot = packed;
        slot.updates = { ...sincePack };
      } else snapshot = files;
    }
    slot.busy = true;
    return new Promise((resolve, reject) => {
      slot.worker.onmessage = (e) => {
        slot.busy = false;
        resolve(e.data);
      };
      slot.worker.onerror = (e) => {
        pool.splice(pool.indexOf(slot), 1);
        slot.worker.terminate();
        reject(Error(e.message));
      };
      slot.worker.postMessage({
        snapshot,
        wasmModule: snapshot ? wasmModule : undefined,
        quiet: !!cache,
        updates: slot.updates,
        words,
        cwd,
      });
      slot.updates = {};
    });
  }
  async function run(cmd) {
    if (!cache) console.log('LAB action', cmd);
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
      if (words.report) {
        const path = directory + '/' + words.report;
        files[path] = new TextEncoder().encode(r.stdout);
        put(path, files[path]);
        output += r.stderr;
      } else output += r.stdout + r.stderr;
      code = r.code;
      if (code) break;
    }
    return { code, output };
  }
  async function execute(words, cwd) {
    const tool = words.shift().replace(/^\/usr\/bin\//, '');
    if (python && (tool === 'python3' || tool === 'python')) {
      const r = await python.run({ argv: [tool, ...words], cwd, env }, files, [
        ...dirs,
        cwd,
      ]);
      for (const [p, b] of Object.entries(r.files)) {
        put(p, b);
        files[p] = b;
      }
      for (const dir of r.dirs) if (!dirs.includes(dir)) dirs.push(dir);
      return r;
    }
    if (
      imageJobs &&
      tool === 'cmake' &&
      words[0] === '--build' &&
      words[1] === '.' &&
      words.length === 2
    ) {
      if (!cwd.startsWith('/work/build/') || !files[cwd + '/build.ninja'])
        throw Error('Missing domain graph ' + cwd);
      const inner = await ninja(
        ['ninja', '-j' + imageJobs],
        env,
        cwd,
        files,
        dirs,
        python,
        false,
        cache,
        undefined,
        report,
      );
      for (const [p, b] of Object.entries(inner.files))
        if (p.startsWith(cwd + '/')) put(p, b);
      return inner;
    }
    if (
      imageJobs &&
      tool === 'cmake' &&
      words[1] === '-P' &&
      words[2]?.endsWith('-mkdirs.cmake')
    ) {
      const r = await cmake(words, {}, cwd, { [words[2]]: files[words[2]] }, [
        cwd,
      ]);
      for (const p of r.dirs)
        if (typeof p === 'string') {
          dir(p);
          if (!dirs.includes(p)) dirs.push(p);
        }
      return r;
    }
    if (tool === 'cmake' && words[0] === '-E') {
      if (words[1] === 'echo_append' && words.length === 2)
        return { code: 0, stdout: '', stderr: '' };
      if (
        ['touch', 'make_directory'].includes(words[1]) &&
        words
          .slice(2)
          .every(
            (p) => p.startsWith('/work/build/') && !p.split('/').includes('..'),
          )
      ) {
        for (const p of words.slice(2)) {
          if (words[1] === 'touch') {
            files[p] ??= new Uint8Array();
            put(p, files[p]);
          } else {
            dir(p);
            if (!dirs.includes(p)) dirs.push(p);
          }
        }
        return { code: 0, stdout: '', stderr: '' };
      }
      const op = words[1];
      if (op === 'true' && words.length === 2)
        return { code: 0, stdout: '', stderr: '' };
      if (op === 'echo')
        return { code: 0, stdout: words.slice(2).join(' ') + '\n', stderr: '' };
      const path = (p) => new URL(p, 'file://' + cwd + '/').pathname;
      if (
        ['copy', 'copy_if_different', 'cmake_transform_depfile'].includes(op) &&
        (words.length === 4 || op === 'cmake_transform_depfile')
      ) {
        const input = path(words.at(-2));
        const output = path(words.at(-1));
        if (files[input] && output.startsWith('/work/build/')) {
          const vars = Object.fromEntries(
            env.map((s) => [
              s.slice(0, s.indexOf('=')),
              s.slice(s.indexOf('=') + 1),
            ]),
          );
          const r = await cmake(words, vars, cwd, { [input]: files[input] }, [
            cwd,
            output.slice(0, output.lastIndexOf('/')),
          ]);
          if (r.code) return r;
          if (!r.files[output])
            throw Error('Missing ' + op + ' result ' + output);
          files[output] = r.files[output];
          put(output, files[output]);
          return r;
        }
      }
    }
    if (
      tool === 'cmake' &&
      words.at(-2) === '-P' &&
      words.at(-1) === '/work/zephyr/cmake/gen_version_h.cmake'
    ) {
      const version = words
        .find((a) => a.startsWith('-DVERSION_FILE='))
        ?.split('=')[1];
      const out = words.find((a) => a.startsWith('-DOUT_FILE='))?.split('=')[1];
      if (out?.startsWith('/work/build/') && files[version]) {
        const inputs = Object.fromEntries(
          Object.entries(files).filter(
            ([p]) =>
              p === version ||
              p.startsWith('/work/zephyr/cmake/') ||
              p === '/work/zephyr/version.h.in' ||
              p === '/work/zephyr/VERSION',
          ),
        );
        const r = await cmake(
          words,
          { ZEPHYR_BASE: '/work/zephyr' },
          cwd,
          inputs,
          [cwd, out.slice(0, out.lastIndexOf('/'))],
        );
        if (r.code) return r;
        if (!r.files[out]) throw Error('Missing version header');
        put(out, r.files[out]);
        files[out] = r.files[out];
        return r;
      }
    }
    if (['cmake', 'python', 'python3'].includes(tool)) {
      const child = new Worker(new URL('./process-child.js', import.meta.url), {
        type: 'module',
      });
      try {
        const echo =
          tool === 'cmake' && words[0] === '-E' && words[1] === 'echo';
        const inputs = echo
          ? {}
          : Object.fromEntries(
              Object.entries(files).filter(([p]) => p.startsWith('/work/')),
            );
        const r = await new Promise((resolve, reject) => {
          child.onmessage = (event) => resolve(event.data);
          child.onerror = (event) => reject(Error(event.message));
          child.postMessage({
            tool,
            argv: [tool, ...words],
            cwd,
            env,
            files: inputs,
            dirs: echo ? [cwd] : [...dirs, cwd],
          });
        });
        if (r.error) throw Error(r.error);
        for (const [p, b] of Object.entries(r.files || {})) {
          put(p, b);
          files[p] = b;
        }
        if (!echo && r.dirs) dirs = r.dirs;
        return r;
      } finally {
        child.terminate();
      }
    }
    if (!llvmTools.includes(tool)) throw Error('unsupported ' + tool);
    const track =
      cache &&
      tool === 'clang' &&
      words.includes('-c') &&
      words.includes('-MF') &&
      words.includes('-o');
    const hit = track && cache.lookup?.(cwd, words, files);
    let r;
    if (hit) {
      r = hit;
    } else if (
      tool === 'llvm-ar' &&
      words[0] === 'rcs' &&
      words.length >= 3 &&
      (!files[cwd + '/' + words[1]] || cache?.warm) &&
      words
        .slice(2)
        .every(
          (p) =>
            !p.startsWith('-') && !p.startsWith('@') && files[cwd + '/' + p],
        )
    ) {
      const inputs = {};
      for (const p of words.slice(2))
        inputs[cwd + '/' + p] = files[cwd + '/' + p];
      r = await arm(tool, words, cwd, inputs);
    } else if (
      workers &&
      tool === 'clang' &&
      words.includes('-c') &&
      words.at(-1).endsWith('.c')
    ) {
      r = cache?.warm
        ? await arm(tool, words, cwd, files, { root })
        : await compile(words, cwd);
    } else if (
      tool === 'clang' &&
      words.includes('-c') &&
      words.includes('-xassembler-with-cpp')
    ) {
      const plan = await arm(tool, ['-###', ...words], cwd, files, {
        board: !!workers,
      });
      const jobs = plan.stderr
        .split('\n')
        .filter((s) => /^\s*"/.test(s))
        .map(splitArgs);
      if (
        plan.code ||
        jobs.length !== 2 ||
        jobs[0][2] !== '-cc1' ||
        jobs[1][2] !== '-cc1as'
      )
        throw Error('Unsupported assembly plan: ' + plan.stderr);
      const first = jobs[0].slice(2);
      const second = jobs[1].slice(2);
      const output = words[words.indexOf('-o') + 1];
      if (!words.includes('-o') || !output || !second.includes('-o'))
        throw Error('Missing assembly output');
      second[second.indexOf('-o') + 1] = output;
      const index = first.indexOf('-o');
      if (index < 0 || first[index + 1] !== second.at(-1))
        throw Error('Missing assembly input');
      const temporary = first[index + 1].split('/').pop();
      first[index + 1] = temporary;
      second[second.length - 1] = temporary;
      const outputs = [temporary];
      if (first.includes('-dependency-file'))
        outputs.push(first[first.indexOf('-dependency-file') + 1]);
      const pre = await arm(
        tool,
        first,
        cwd,
        files,
        workers ? { outputs } : undefined,
      );
      if (pre.code) return pre;
      const tmp = cwd + '/' + temporary;
      if (!pre.files[tmp] || files[tmp])
        throw Error('Invalid temporary assembly file ' + tmp);
      // The assembler consumes only the preprocessed source in this fixture.
      r = await arm(
        tool,
        second,
        cwd,
        workers
          ? { [tmp]: pre.files[tmp] }
          : { ...files, [tmp]: pre.files[tmp] },
      );
      delete pre.files[tmp];
      r.files = { ...pre.files, ...r.files };
    } else if (
      (tool === 'clang' || tool === 'clang++') &&
      words.includes('-fuse-ld=lld') &&
      !words.some((a) => ['-c', '-E', '-S'].includes(a))
    ) {
      // WASI cannot spawn ld. Ask Clang to expand the link flags and
      // accept only a single link job with no compiler or shell steps.
      const args = words.filter((a) => a !== '-fuse-ld=lld');
      const plan = await arm(tool, ['-###', ...args], cwd, files, {
        board: !!workers || scopedProbe,
        quiet: scopedProbe,
        root,
      });
      const jobs = plan.stderr.split('\n').filter((s) => /^\s*"/.test(s));
      if (plan.code || plan.stderr.includes('error:') || jobs.length !== 1)
        throw Error('unsupported link plan ' + plan.stderr);
      const [driver, ...flags] = splitArgs(jobs[0]);
      if (!['ld', 'ld.lld'].includes(driver))
        throw Error('unexpected linker ' + driver);
      console.log('LAB link', JSON.stringify(flags));
      r = await arm('ld.lld', flags, cwd, files, {
        board: !!workers || scopedProbe,
        quiet: scopedProbe,
        root,
      });
    } else {
      r = await arm(tool, words, cwd, files, { board: !!workers, root, quiet: scopedProbe });
    }
    if (track && !hit && r.code === 0) cache.record(cwd, words, files, r.files);
    for (const [p, b] of Object.entries(r.files || {})) {
      put(p, b);
      files[p] = b;
    }
    return r;
  }
  const instance = await WebAssembly.instantiate(
    await (ninjaModule ??= WebAssembly.compileStreaming(
      fetch(new URL('./ninja.wasm', import.meta.url)),
    )),
    {
      wasi_snapshot_preview1: w.wasiImport,
      lab: { start, next: new WebAssembly.Suspending(next) },
    },
  );
  w.inst = instance;
  let code = 0;
  try {
    await WebAssembly.promising(instance.exports._start)();
  } catch (e) {
    if (e instanceof WASIProcExit) code = e.code;
    else throw e;
  } finally {
    for (const slot of pool) slot.worker.terminate();
    console.log('LAB pool', pool.length);
  }
  if (cache && !code) {
    for (const name of ['.ninja_log', '.ninja_deps']) {
      const log = dir(cwd).get(name);
      if (log) files[cwd + '/' + name] = log.data.slice();
    }
    console.log(
      'LAB journal',
      files[cwd + '/.ninja_log']?.length,
      files[cwd + '/.ninja_deps']?.length,
    );
    cache.snapshot = Object.fromEntries(
      Object.entries(files).filter(([p]) => p.startsWith(cwd + '/')),
    );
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
