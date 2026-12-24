// SPDX-License-Identifier: Apache-2.0
import { arm } from './arm.js';
import { flatMapToFileTree } from './llvm.js';
let files, root, wasmModule;
self.onmessage = async ({
  data: { snapshot, wasmModule: shared, updates, words, cwd },
}) => {
  try {
    if (snapshot) {
      wasmModule = shared;
      files = snapshot;
      root = flatMapToFileTree(files);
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
    postMessage(await arm('clang', words, cwd, files, { root, wasmModule }));
  } catch (e) {
    postMessage({ code: 1, stdout: '', stderr: String(e) });
  }
};
