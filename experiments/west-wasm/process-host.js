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
    fs.mkdirTree(p.slice(0, p.lastIndexOf('/')));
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
export function dispatch(request, fs, probeRoots) {
  const { argv, cwd, timeout } = request;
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
  const files = version
    ? {}
    : tree(fs, maintenance || scoped ? cwd : '/work', {}, dirs);
  if (scoped) {
    for (const root of probeRoots) tree(fs, root, files, dirs);
  }
  if (
    !version &&
    !maintenance &&
    !scoped &&
    (tool === 'ninja' || tool === 'clang' || tool === 'clang++')
  )
    Object.assign(files, tree(fs, '/usr/share'));
  // Compiler tests are synchronous dependencies of this CMake worker.
  // Use a fresh Ninja WASI instance locally; keep cancellable requests isolated.
  if (!(timeout > 0) && (probe || version || maintenance)) {
    return import('./ninja.js').then(async ({ ninja }) => {
      const input = { ...files };
      const result = await ninja([...argv], request.env, cwd, input, dirs);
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
  const child = new Worker('./process-child.js', { type: 'module' });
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
export async function cmake(
  args,
  env = {},
  cwd = '/work',
  files = {},
  dirs = [],
  probeRoots,
) {
  const { default: create } = await import('./cm.mjs');
  let stdout = '',
    stderr = '';
  const m = await create({
    noInitialRun: true,
    thisProgram: '/usr/bin/cmake',
    dispatch: (request, fs) => dispatch(request, fs, probeRoots),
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
  {
    const modules = await (await fetch('./modules.json')).json();
    for (const [path, text] of Object.entries(modules)) {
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
