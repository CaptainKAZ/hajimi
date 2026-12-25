// SPDX-License-Identifier: Apache-2.0
import { mountFiles } from './compile-files.js';
import { arm } from './arm.js';
import { flatMapToFileTree } from './llvm.js';
let files, root, wasmModule;
self.onmessage = async ({
  data: { snapshot, wasmModule: shared, updates, words, cwd, quiet },
}) => {
  try {
    if (snapshot) {
      wasmModule = shared;
      if (snapshot.data instanceof Blob) {
        root = mountFiles(snapshot);
        files = snapshot.resource
          ? { '/work/clang-res/include/stddef.h': true }
          : {};
      } else {
        files = snapshot;
        root = flatMapToFileTree(files);
      }
    }
    for (const [path, b] of Object.entries(updates)) {
      files[path] = b;
      const parts = path.split('/').filter(Boolean);
      const name = parts.pop();
      let parent = root;
      for (const part of parts) {
        if (!Object.hasOwn(parent, part))
          Object.defineProperty(parent, part, {
            value: Object.create(null),
            enumerable: true,
          });
        parent = parent[part];
      }
      Object.defineProperty(parent, name, {
        value: b,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    postMessage(
      await arm('clang', words, cwd, files, { root, wasmModule, quiet }),
    );
  } catch (e) {
    postMessage({ code: 1, stdout: '', stderr: String(e) });
  }
};
