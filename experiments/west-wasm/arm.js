// SPDX-License-Identifier: Apache-2.0
import {
  createWasiLlvmApplication,
  flatMapToFileTree,
  fileTreeToFlatMap,
} from './llvm.js';
let modulePromise;
export async function arm(tool, args, cwd, files, mount) {
  const wasmModule = await (modulePromise ??= WebAssembly.compileStreaming(
    fetch('./llvm.wasm'),
  ));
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
  const llvm = createWasiLlvmApplication({
    wasmModule,
    baseFilesystem: compile
      ? (mount?.root ?? flatMapToFileTree(files))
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
  for (const [p, b] of Object.entries(files))
    if (p.startsWith(cwd + '/')) local[p.slice(cwd.length + 1)] = b;
  try {
    const result = await llvm.run(
      tool === 'clang++'
        ? ['clang', '--driver-mode=g++', ...args]
        : [tool, ...args],
      flatMapToFileTree(compile ? local : { ...files, ...local }),
      {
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
      else if (!files['/' + path]) outputs['/' + path] = b;
    }
    console.log(
      'LAB llvm',
      tool,
      stdout.slice(0, 160),
      stderr.slice(0, 300),
      Object.keys(outputs).slice(-3).join(),
    );
    return { code: 0, stdout, stderr, files: outputs };
  } catch (e) {
    console.log('LAB fail', String(e), stderr.slice(0, 400));
    return { code: 1, stdout, stderr: stderr || String(e) };
  }
}
