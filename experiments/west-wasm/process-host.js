// SPDX-License-Identifier: Apache-2.0
// Isolated workers, argv only. Only exchange files under /work for this lab.
export function tree(fs, dir = '/work', files = {}, dirs = []) {
  const entries = fs.readdir(dir);
  if (entries.length === 2 && dir !== '/work') dirs.push(dir);
  for (const entry of entries) {
    if (entry === '.' || entry === '..') continue;
    const p = dir + '/' + entry,
      mode = fs.lstat(p).mode;
    if (fs.isDir(mode)) tree(fs, p, files, dirs);
    else if (fs.isFile(mode)) files[p] = fs.readFile(p);
    else throw Error('Unsupported node ' + p);
  }
  return files;
}
export function install(fs, files, dirs = []) {
  for (const p of dirs) {
    if (!p.startsWith('/work/') || p.split('/').some((x) => x === '..' || x === '.'))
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
}
export function dispatch(request, fs) {
  const { argv, cwd, timeout } = request;
  console.log('LAB spawn', JSON.stringify(argv), cwd);
  const tool = argv[0].replace(/^\/usr\/bin\//, '');
  if (
    !['cmake', 'python', 'python3', 'clang', 'ld.lld', 'ninja'].includes(tool)
  )
    return { code: -1, error: 'No such file or directory' };
  const dirs = [];
  const files = tree(fs, '/work', {}, dirs);
  if (tool === 'ninja' || tool === 'clang')
    Object.assign(files, tree(fs, '/usr/share'));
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
        if (result.files) {
          const diff = {};
          for (const [p, b] of Object.entries(result.files)) {
            if (!p.startsWith('/work/')) continue;
            const a = files[p];
            if (!a || a.length !== b.length || !a.every((x, i) => x === b[i]))
              diff[p] = b;
          }
          install(fs, diff, result.dirs);
        }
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
export async function cmake(args, env = {}, cwd = '/work', files = {}, dirs = []) {
  const { default: create } = await import('./cm.mjs');
  let stdout = '',
    stderr = '';
  const m = await create({
    noInitialRun: true,
    thisProgram: '/usr/bin/cmake',
    dispatch,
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
  for (const name of [
    'cmake',
    'ninja',
    'python',
    'python3',
    'clang',
    'ld.lld',
  ]) {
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
  return { stdout, stderr, code, files: tree(fs, '/work', {}, outputDirs), dirs: outputDirs };
}
