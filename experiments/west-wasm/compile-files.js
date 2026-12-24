// SPDX-License-Identifier: Apache-2.0
// Blob storage is shareable between dedicated Workers even without COI.
// Pack each directory contiguously to avoid one FileReaderSync per header.
export function packFiles(files) {
  const dirs = new Map();
  for (const [path, bytes] of Object.entries(files)) {
    const split = path.lastIndexOf('/');
    const dir = path.slice(0, split);
    if (!dirs.has(dir)) dirs.set(dir, []);
    dirs.get(dir).push([path.slice(split + 1), bytes]);
  }
  const chunks = [],
    index = [];
  let offset = 0;
  for (const [path, list] of dirs) {
    const start = offset;
    const entries = [];
    for (const [name, bytes] of list) {
      entries.push([name, bytes.length]);
      chunks.push(bytes);
      offset += bytes.length;
    }
    index.push([path, start, offset, entries]);
  }
  return {
    data: new Blob(chunks),
    index: JSON.stringify(index),
    resource: !!files['/work/clang-res/include/stddef.h'],
  };
}

export function mountFiles({ data, index }) {
  const root = Object.create(null);
  const reader = new FileReaderSync();
  for (const [path, start, end, entries] of JSON.parse(index)) {
    let node = root;
    for (const part of path.split('/').filter(Boolean)) {
      node = node[part] ??= Object.create(null);
    }
    let bytes;
    let offset = 0;
    for (const [name, length] of entries) {
      const pos = offset;
      Object.defineProperty(node, name, {
        configurable: true,
        enumerable: true,
        get() {
          bytes ??= new Uint8Array(
            reader.readAsArrayBuffer(data.slice(start, end)),
          );
          const value = bytes.subarray(pos, pos + length);
          Object.defineProperty(node, name, {
            value,
            writable: true,
            configurable: true,
            enumerable: true,
          });
          return value;
        },
      });
      offset += length;
    }
  }
  return root;
}
