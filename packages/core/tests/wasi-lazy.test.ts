// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { createWasiLlvmApplication, fileTreeToFlatMap } from '../src/wasi-llvm-app.ts';

test('lazy base directories resolve requested paths, overlay inputs and stay local to one run', async (t) => {
  // No-op command. Exercise the real host mount, lookup and export code.
  t.mock.method(WebAssembly, 'instantiate', async () => ({
    exports: { memory: new WebAssembly.Memory({ initial: 1 }), _start() {} },
  }));
  const wasmModule = new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
  const baseFilesystem = {
    work: { generated: { 'header.h': 'original' } },
    unused: { get large(): string { throw Error('unexpected directory traversal'); } },
  };
  const app = createWasiLlvmApplication({ wasmModule, baseFilesystem, lazyBaseDirectories: true });
  const options = { outputPaths: ['/work/generated/header.h', '/work/missing'] };
  const tree = await app.run(['noop'], {
    work: { generated: { 'header.h': 'overlay', 'other.h': 'ignored' } },
  }, options);
  const files = fileTreeToFlatMap(tree);
  assert.deepEqual(Object.keys(files), ['work/generated/header.h']);
  assert.equal(new TextDecoder().decode(files['work/generated/header.h']), 'overlay');
  const second = fileTreeToFlatMap(await app.run(['noop'], {}, options));
  assert.equal(new TextDecoder().decode(second['work/generated/header.h']), 'original');
  assert.deepEqual(await app.run(['noop'], { output: 'ok' }), { output: new TextEncoder().encode('ok') });
});
