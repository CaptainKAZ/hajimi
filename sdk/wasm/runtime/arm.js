// SPDX-License-Identifier: Apache-2.0
import {
  createWasiLlvmApplication,
  flatMapToFileTree,
  fileTreeToFlatMap,
} from './llvm.js';
async function fetchLlvm() {
  const response = await fetch(new URL('./llvm.wasm.gz', import.meta.url));
  if (!response.ok) throw Error('Cannot load LLVM: ' + response.status);
  return new Response(
    response.body.pipeThrough(new DecompressionStream('gzip')),
    { headers: { 'Content-Type': 'application/wasm' } },
  );
}
let modulePromise;
export function llvmModule() {
  return (modulePromise ??= WebAssembly.compileStreaming(fetchLlvm()));
}
export async function arm(tool, args, cwd, files, mount) {
  // Clang's driver accepts these linker options but diagnoses them for each
  // compile-only invocation. Keep them intact for driver queries and links.
  if (tool === 'clang' && !args[0]?.startsWith('-cc1') &&
      args.some((a) => ['-c', '-S', '-E'].includes(a))) {
    args = args.filter((a) => !['--rtlib=libgcc', '-nostartfiles', '-fuse-ld=lld'].includes(a));
  }
  const wasmModule = mount?.wasmModule ?? (await llvmModule());
  const relativeOutput = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 && args[i + 1] && !args[i + 1].startsWith('/');
  };
  const compile =
    tool === 'clang' &&
    args.includes('-c') &&
    relativeOutput('-o') &&
    relativeOutput('-MF') &&
    !args.includes('-###');
  // In the fixed parallel fixture, these commands declare all their outputs.
  // The lazy tree provides both absolute and working-directory-relative paths.
  let outputPaths = mount?.outputs;
  if (mount?.root && compile) {
    outputPaths = ['-o', '-MF'].map((flag) => args[args.indexOf(flag) + 1]);
  } else if (mount?.board) {
    if (
      args.includes('-###') ||
      tool === 'llvm-readelf' ||
      args.some(
        (a) =>
          a.startsWith('--print-file-name=') ||
          a.startsWith('-print-file-name='),
      )
    )
      outputPaths = [];
    else if (tool === 'llvm-objcopy') outputPaths = [args.at(-1)];
    else if (
      (tool === 'ld.lld' || (tool === 'clang' && args.includes('-E'))) &&
      args.includes('-o')
    ) {
      outputPaths = [args[args.indexOf('-o') + 1]];
      if (args.includes('-MF')) outputPaths.push(args[args.indexOf('-MF') + 1]);
      for (const arg of args)
        if (arg.startsWith('-Map=')) outputPaths.push(arg.slice(5));
    }
  }
  const root = outputPaths && (mount.root ?? flatMapToFileTree(files));
  const localTree =
    root &&
    cwd
      .split('/')
      .filter(Boolean)
      .reduce((node, part) => node?.[part], root);
  const llvm = createWasiLlvmApplication({
    wasmModule,
    lazyBaseDirectories: true,
    baseFilesystem: root
      ? { ...localTree, ...root }
      : compile
        ? flatMapToFileTree(files)
        : undefined,
  });
  if (
    (tool === 'clang' || tool === 'clang++') &&
    !['-cc1', '-cc1as'].includes(args[0]) &&
    files['/work/clang-res/include/stddef.h'] &&
    !args.some((a) => a === '-resource-dir' || a.startsWith('-resource-dir='))
  ) {
    args = ['-resource-dir=/work/clang-res', ...args];
  }
  let stdout = '',
    stderr = '';
  const d = new TextDecoder();
  const local = {};
  if (!root)
    for (const [p, b] of Object.entries(files))
      if (p.startsWith(cwd + '/')) local[p.slice(cwd.length + 1)] = b;
  try {
    const result = await llvm.run(
      tool === 'clang++'
        ? ['clang', '--driver-mode=g++', ...args]
        : [tool, ...args],
      root ? {} : flatMapToFileTree(compile ? local : { ...files, ...local }),
      {
        outputPaths,
        stdout: (b) => {
          if (b) stdout += d.decode(b);
        },
        stderr: (b) => {
          if (b) stderr += d.decode(b);
        },
      },
    );
    const outputs = {};
    for (const [key, b] of Object.entries(fileTreeToFlatMap(result))) {
      const path = key.replace(/^\//, '');
      if (path.startsWith('usr/') || local[path]) continue;
      if (!path.startsWith('work/')) outputs[cwd + '/' + path] = b;
      else if (outputPaths || !files['/' + path]) outputs['/' + path] = b;
    }
    // These three linker-created ELF metadata tables aren't application
    // orphans. Preserve warnings about real input sections and all errors.
    if (tool === 'ld.lld') {
      stderr = stderr.replace(/^ld\.lld: warning: <internal>:\(\.(symtab|shstrtab|strtab)\) is being placed in '\.\1'\r?\n/gm, '');
    }
    if (!mount?.quiet)
      console.log(
        'LAB llvm',
        tool,
        stdout.slice(0, 160),
        stderr.slice(0, 300),
        Object.keys(outputs).slice(-3).join(),
      );
    return { code: 0, stdout, stderr, files: outputs };
  } catch (e) {
    if (!mount?.quiet) console.log('LAB fail', String(e), stderr.slice(0, 400));
    return { code: 1, stdout, stderr: stderr || String(e) };
  }
}
