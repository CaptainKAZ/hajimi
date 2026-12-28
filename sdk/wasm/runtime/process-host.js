// SPDX-License-Identifier: Apache-2.0
// Isolated workers, argv only. Only exchange files under /work for this lab.
export const llvmTools = [
  'clang',
  'clang++',
  'ld.lld',
  'llvm-ar',
  'llvm-ranlib',
  'llvm-objcopy',
  'llvm-objdump',
  'llvm-nm',
  'llvm-readelf',
];
const tools = ['cmake', 'python', 'python3', 'ninja', ...llvmTools];
export function tree(fs, dir = '/work', files = {}, dirs = []) {
  // Only use MEMFS nodes for this isolated CMake runtime.
  const root = fs.lookupPath?.(dir)?.node;
  if (root?.contents && fs.isDir(root.mode) && !Array.isArray(root.contents)) {
    function visit(node, path) {
      const entries = Object.entries(node.contents);
      if (entries.length === 0 && path !== '/work') dirs.push(path);
      for (const [name, n] of entries) {
        const p = path + '/' + name;
        if (fs.isDir(n.mode)) visit(n, p);
        else if (fs.isFile(n.mode))
          files[p] =
            n.contents instanceof Uint8Array && Number.isInteger(n.usedBytes)
              ? n.contents.subarray(0, n.usedBytes)
              : fs.readFile(p);
        else if (fs.isLink(n.mode))
          dirs.push({ path: p, target: fs.readlink(p) });
        else throw Error('Unsupported node ' + p);
      }
    }
    visit(root, dir);
    return files;
  }
  const entries = fs.readdir(dir);
  if (entries.length === 2 && dir !== '/work') dirs.push(dir);
  for (const entry of entries) {
    if (entry === '.' || entry === '..') continue;
    const p = dir + '/' + entry,
      mode = fs.lstat(p).mode;
    if (fs.isDir(mode)) tree(fs, p, files, dirs);
    else if (fs.isFile(mode)) files[p] = fs.readFile(p);
    else if (fs.isLink(mode)) dirs.push({ path: p, target: fs.readlink(p) });
    else throw Error('Unsupported node ' + p);
  }
  return files;
}
export function install(fs, files, dirs = []) {
  const links = [];
  const parents = new Set();
  for (const p of dirs) {
    if (typeof p !== 'string') {
      links.push(p);
      continue;
    }
    if (
      !p.startsWith('/work/') ||
      p.split('/').some((x) => x === '..' || x === '.')
    )
      throw Error('outside work tree');
    fs.mkdirTree(p);
  }
  for (const [p, b] of Object.entries(files)) {
    if (
      !p.startsWith('/work/') ||
      p.split('/').some((x) => x === '..' || x === '.')
    )
      throw Error('outside work tree');
    const parent = p.slice(0, p.lastIndexOf('/'));
    if (!parents.has(parent)) {
      fs.mkdirTree(parent);
      parents.add(parent);
    }
    fs.writeFile(p, b);
  }
  // Zephyr's syscall dependency scanner creates directory symlinks.
  for (const { path, target } of links) {
    for (const p of [path, target]) {
      if (
        !p.startsWith('/work/') ||
        p.split('/').some((x) => x === '..' || x === '.')
      )
        throw Error('outside work tree');
    }
    if (!fs.isDir(fs.stat(target).mode))
      throw Error('not a directory: ' + target);
    fs.mkdirTree(path.slice(0, path.lastIndexOf('/')));
    const existing = fs.analyzePath(path, true);
    if (!existing.exists) fs.symlink(target, path);
    else if (!fs.isLink(fs.lstat(path).mode) || fs.readlink(path) !== target)
      throw Error('conflicting link: ' + path);
  }
}
// Repeated compiler identification queries are independent of cwd for the
// bundled Clang. Cache only successful output in this CMake instance.
const clangVersions = new WeakMap();
function toolNameNeedsLog(argv) {
  return argv[0] !== '/usr/bin/ninja';
}
export function dispatch(request, fs, probeRoots, python) {
  const { argv, cwd, timeout } = request;
  if (!probeRoots || toolNameNeedsLog(argv))
    console.log('LAB spawn', JSON.stringify(argv), cwd);
  const tool = argv[0].replace(/^\/usr\/bin\//, '');
  if (!tools.includes(tool))
    return { code: -1, error: 'No such file or directory' };
  const dirs = [];
  // Ninja's version query reads no project files. Scratch bookkeeping
  // only needs the private directory of a CMake compiler probe.
  const version =
    tool === 'ninja' && argv.length === 2 && argv[1] === '--version';
  const maintenance =
    tool === 'ninja' &&
    argv[1] === '-C' &&
    argv[2] === cwd &&
    (cwd.includes('/CMakeFiles/CMakeScratch/TryCompile-') ||
      cwd.endsWith('/CMakeFiles/CMakeTmp')) &&
    argv[3] === '-t' &&
    ['recompact', 'restat'].includes(argv[4]);
  const scratch =
    /^\/work\/.*\/CMakeFiles\/(?:CMakeScratch\/TryCompile-[^/]+|CMakeTmp)$/.test(
      cwd,
    );
  const probe =
    tool === 'ninja' &&
    scratch &&
    argv.length === 3 &&
    argv[1] === '-v' &&
    /^cmTC_[a-zA-Z0-9]+$/.test(argv[2]);
  // Only the fixed Board C fixture declares a closed set of probe inputs.
  const scoped = probe && probeRoots?.length;
  const clangVersion =
    probeRoots &&
    tool === 'clang' &&
    argv.length === 2 &&
    argv[1] === '--version';
  if (clangVersion && clangVersions.has(fs)) return clangVersions.get(fs);
  if (probeRoots && llvmTools.includes(tool) && !(timeout > 0)) {
    const query =
      argv.includes('--print-libgcc-file-name') ||
      (argv.length === 2 &&
        [
          '--version',
          '-?',
          '-print-resource-dir',
          '--print-file-name=include/stddef.h',
          '--print-prog-name=ld.lld',
        ].includes(argv[1]));
    const id = /\/CMakeFiles\/[\d.]+\/CompilerId(C|CXX)$/.test(cwd);
    const inputs = tree(fs, query || id ? '/work/clang-res' : '/work');
    if (id) tree(fs, cwd, inputs);
    if (argv.includes('--print-libgcc-file-name')) {
      tree(fs, '/work/gcc', inputs);
      const abi = argv
        .filter((a) => a.startsWith('-mfloat-abi='))
        .at(-1)
        ?.split('=')[1];
      const multilib =
        abi !== 'soft' && argv.includes('-mfpu=fpv5-d16') ? 'dp-' + abi : abi;
      if (multilib && multilib !== 'hard') {
        const path = '/work/gcc/' + multilib + '/';
        if (!inputs[path + 'libgcc.a'])
          throw Error('Missing ' + abi + ' runtime. Run pack-family.py');
        request = {
          ...request,
          argv: argv.map((a) => (a === '-B/work/gcc/' ? '-B' + path : a)),
        };
      }
    }
    if (!query && !id) tree(fs, '/usr/share', inputs);
    return import('./arm.js').then(async ({ arm }) => {
      const result = await arm(tool, request.argv.slice(1), cwd, inputs, {
        // CMake consumes the exit code and diagnostics of feature checks.
        quiet: id || query || argv.includes('CXX-DetectStdlib.h') ||
          argv.some((a) => a.endsWith('/CXX-DetectStdlib.h')),
        board: true,
      });
      if (clangVersion && result.code === 0) clangVersions.set(fs, result);
      if (result.files) install(fs, result.files);
      return result;
    });
  }
  if (python && !(timeout > 0) && (tool === 'python3' || tool === 'python')) {
    const files = python.started
      ? fs.analyzePath('/work/build').exists
        ? tree(fs, '/work/build', {}, dirs)
        : {}
      : tree(fs, '/work', {}, dirs);
    return python.run(request, files, dirs).then((r) => {
      install(fs, r.files, r.dirs);
      return r;
    });
  }
  if (
    python?.started &&
    tool === 'cmake' &&
    argv[1] === '-E' &&
    argv[2] === 'env' &&
    !(timeout > 0) &&
    argv.includes('/work/zephyr/scripts/kconfig/kconfig.py')
  ) {
    // Run the real -E env adapter in its own CMake instance. Its Python
    // subprocess already has the immutable source tree in this build session.
    const inputs = tree(fs, '/work/build', {}, dirs);
    const vars = Object.fromEntries(
      request.env.map((s) => [
        s.slice(0, s.indexOf('=')),
        s.slice(s.indexOf('=') + 1),
      ]),
    );
    return cmake(
      argv.slice(1),
      vars,
      cwd,
      inputs,
      [...dirs.filter((p) => typeof p === 'string'), cwd],
      undefined,
      python,
    ).then((r) => {
      install(fs, r.files, r.dirs);
      return { code: r.code, stdout: r.stdout, stderr: r.stderr };
    });
  }
  if (python && tool === 'cmake' && argv.includes('-DSYSBUILD:BOOL=True')) {
    const files = tree(fs, '/work', {}, dirs);
    const env = Object.fromEntries(
      request.env.map((v) => [
        v.slice(0, v.indexOf('=')),
        v.slice(v.indexOf('=') + 1),
      ]),
    );
    const args = [
      ...argv.slice(1),
      '-DZephyr_DIR=/work/zephyr/share/zephyr-package/cmake',
      '-DCMAKE_MAKE_PROGRAM=/usr/bin/ninja',
      '-DCMAKE_EXPORT_COMPILE_COMMANDS=ON',
      '-DGEN_KOBJECT_LIST=/work/zephyr/scripts/build/gen_kobject_list.py',
    ];
    return cmake(args, env, cwd, files, dirs, probeRoots, python).then((r) => {
      console.log('LAB image', cwd, r.code, r.stderr.slice(-1500));
      install(
        fs,
        Object.fromEntries(
          Object.entries(r.files).filter(([p]) => p.startsWith('/work/build/')),
        ),
        r.dirs,
      );
      return { code: r.code, stdout: r.stdout, stderr: r.stderr };
    });
  }
  const restat =
    probeRoots &&
    tool === 'ninja' &&
    argv[1] === '-C' &&
    argv[2] === '/work/build' &&
    argv[3] === '-t' &&
    argv[4] === 'restat';
  const files = version
    ? {}
    : tree(
        fs,
        restat ? argv[2] : maintenance || scoped ? cwd : '/work',
        {},
        dirs,
      );
  if (scoped) {
    for (const root of probeRoots) tree(fs, root, files, dirs);
  }
  if (
    !version &&
    !maintenance &&
    !restat &&
    !scoped &&
    (tool === 'ninja' || tool === 'clang' || tool === 'clang++')
  )
    Object.assign(files, tree(fs, '/usr/share'));
  // Compiler tests are synchronous dependencies of this CMake worker.
  // Use a fresh Ninja WASI instance locally; keep cancellable requests isolated.
  if (!(timeout > 0) && (probe || version || maintenance || restat)) {
    return import('./ninja.js').then(async ({ ninja }) => {
      const input = { ...files };
      const result = await ninja(
        [...argv],
        request.env,
        cwd,
        input,
        dirs,
        undefined,
        !!scoped,
      );
      const changes = {};
      for (const [p, bytes] of Object.entries(result.files)) {
        if (files[p] !== bytes) changes[p] = bytes;
      }
      install(fs, changes);
      return {
        code: result.code,
        stdout: result.stdout,
        stderr: result.stderr,
      };
    });
  }
  const child = new Worker(new URL('./process-child.js', import.meta.url), {
    type: 'module',
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => finish({ code: -1, error: 'Process terminated due to timeout' }),
      timeout > 0 ? timeout * 1000 : 60000,
    );
    function finish(result) {
      clearTimeout(timer);
      child.terminate();
      try {
        if (result.files) install(fs, result.files, result.dirs);
        resolve(result);
      } catch (e) {
        reject(e);
      }
    }
    child.onmessage = (e) => finish(e.data);
    child.onerror = (e) =>
      finish({ code: -1, error: e.message || 'Worker failed' });
    child.postMessage({ ...request, tool, files, dirs });
  });
}
let cmakeModule;
let modules;
export function cmakeModules() {
  return (modules ??= fetch(new URL('./modules.json', import.meta.url)).then(
    (r) => r.json(),
  ));
}
export function preloadCmake() {
  return (cmakeModule ??= WebAssembly.compileStreaming(
    fetch(new URL('./cm.wasm', import.meta.url)),
  ));
}
export async function cmake(
  args,
  env = {},
  cwd = '/work',
  files = {},
  dirs = [],
  probeRoots,
  python,
) {
  const [{ default: create }, module] = await Promise.all([
    import('./cm.mjs'),
    preloadCmake(),
  ]);
  let stdout = '',
    stderr = '';
  const m = await create({
    noInitialRun: true,
    instantiateWasm(imports, receive) {
      const instance = new WebAssembly.Instance(module, imports);
      receive(instance, module);
      return instance.exports;
    },
    thisProgram: '/usr/bin/cmake',
    dispatch: (request, fs) => dispatch(request, fs, probeRoots, python),
    print: (s) => {
      stdout += s + '\n';
    },
    printErr: (s) => {
      stderr += s + '\n';
    },
  });
  Object.assign(m.ENV, { PATH: '/usr/bin' }, env);
  const fs = m.FS;
  fs.mkdirTree('/usr/bin');
  fs.mkdirTree('/work');
  for (const name of tools) {
    fs.writeFile('/usr/bin/' + name, '');
    fs.chmod('/usr/bin/' + name, 0o755);
  }
  if (args[0] !== '-E' && args[0] !== '--version') {
    for (const [path, text] of Object.entries(await cmakeModules())) {
      fs.mkdirTree(path.slice(0, path.lastIndexOf('/')));
      fs.writeFile(path, text);
    }
  }
  install(fs, files, dirs);
  fs.chdir(cwd);
  const code = await m.callMain([...args]);
  const outputDirs = [];
  return {
    stdout,
    stderr,
    code,
    files: tree(fs, '/work', {}, outputDirs),
    dirs: outputDirs,
  };
}
