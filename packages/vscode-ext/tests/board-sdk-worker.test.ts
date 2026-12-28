// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { boardRequest, BoardSdkWorker } from '../src/board-sdk-worker.ts';
import { hotObjects } from '../../../sdk/wasm/runtime/hot-objects.js';

test('Board SDK normalizes overlay aliases without editing application inputs', () => {
  const app = { 'CMakeLists.txt': 'project(test)' };
  const req = boardRequest(
    { board: 'dm_mc02', app: 'demo', pristine: true },
    app,
    {
      'workspace/mambo/lib/m.c': 'm',
      'sdk/zephyr/scripts/dts/gen_edt.py': new TextEncoder().encode('print(1)'),
      'modules/lib/a.h': 'a',
    },
    'CONFIG_CAN=y', '/* overlay */', 'version'
  );
  assert.deepEqual(req.overrides, {
    'mambo/lib/m.c': 'm',
    'zephyr/scripts/dts/gen_edt.py': 'print(1)',
    'modules/lib/a.h': 'a',
  });
  assert.deepEqual(Object.keys(app), ['CMakeLists.txt']);
  assert.equal(req.jobs, Math.min(globalThis.navigator?.hardwareConcurrency || 1, 16));
  assert.equal(req.flags.length, 2);
  assert.equal(req.pristine, true);
  assert.equal(req.files['.hajimi-extra.conf'], 'CONFIG_CAN=y');
});

test('Picolibc reuse checks command, generated headers and depfiles', () => {
  const cwd = '/work/build';
  const src = '/work/modules/lib/picolibc/a.c';
  const obj = cwd + '/modules/picolibc/a.obj';
  const config = cwd + '/autoconf.h';
  const byte = new Uint8Array([7]);
  const words = ['-Os', '-c', '-MF', obj + '.d', '-o', obj, src];
  const seed = {
    entries: new Map([[obj, [src, config]]]),
    actions: { [obj]: JSON.stringify([cwd, words]) },
    snapshot: { [obj]: byte, [obj + '.d']: byte, [config]: byte },
  };
  const files = { [src]: byte, [config]: byte.slice() };
  const cache = hotObjects(undefined, undefined, seed);
  assert.ok(cache.lookup(cwd, words, files));
  assert.equal(cache.lookup(cwd, ['-Og', ...words.slice(1)], files), undefined);
  assert.equal(cache.lookup(cwd, words, { ...files, [config]: new Uint8Array([8]) }), undefined);
  assert.equal(cache.lookup(cwd, words, { [src]: byte }), undefined);
  assert.deepEqual(cache.stats(), { compiled: 0, hits: 1 });
});

test('Ninja restore drops unknown objects, changed inputs and generated ISR outputs', () => {
  const cwd = '/work/build';
  const bytes = new Uint8Array([1]);
  const files = { '/work/app/main.c': bytes, '/work/app/part.c': bytes };
  const out = {
    '/work/build/main.obj': bytes,
    '/work/build/main.d': new TextEncoder().encode('main.obj: ../app/main.c ../app/part.c'),
  };
  const cold = hotObjects();
  cold.record(cwd, ['-c', '-MF', 'main.d', '-o', 'main.obj', '../app/main.c'], files, out);
  const snapshot = {
    ...out,
    '/work/build/unknown.obj': bytes,
    '/work/build/zephyr/isr_tables.c': bytes,
    '/work/build/zephyr/linker.cmd': bytes,
  };
  for (const changed of [false, true]) {
    const next = { ...files };
    const warm = hotObjects(cold.entries);
    warm.restore(snapshot, next, new Set(changed ? ['/work/app/part.c'] : []));
    assert.equal(Object.hasOwn(next, '/work/build/main.obj'), !changed);
    assert.equal(Object.hasOwn(next, '/work/build/unknown.obj'), false);
    assert.equal(Object.hasOwn(next, '/work/build/zephyr/isr_tables.c'), false);
    assert.equal(Object.hasOwn(next, '/work/build/zephyr/linker.cmd'), false);
  }
});

const options = { board: 'robomaster_board_c', app: 'demo' } as const;
const files = { 'CMakeLists.txt': 'project(app)' };

test('advanced options compose with CMake file lists without changing workspace files', () => {
  const request = boardRequest({ ...options, tracing: true, debug: true,
    cmakeArgs: ['-DEXTRA_CONF_FILE:STRING=user.conf', '-DEXTRA_DTC_OVERLAY_FILE=other.overlay'] },
    files, {}, 'CONFIG_X=y', '/ {};', 'rev');
  assert.equal(files['CMakeLists.txt'], 'project(app)');
  assert.match(request.files['CMakeLists.txt'], /TARGET_PROPERTY:NAME.*-Og.*-g/);
  assert.deepEqual(request.flags, [
    '-DEXTRA_CONF_FILE:STRING=user.conf;/work/hajimi-tracing.conf;/work/mambo/hajimi_app/.hajimi-extra.conf',
    '-DEXTRA_DTC_OVERLAY_FILE=other.overlay;/work/mambo/hajimi_app/.hajimi-extra.overlay',
  ]);
  for (const arg of ['-DBOARD:STRING=other', '-GMake', '-DCMAKE_TOOLCHAIN_FILE=test']) {
    assert.throws(() => boardRequest({ ...options, cmakeArgs: [arg] }, files, {},
      undefined, undefined, 'rev'), /Unsupported CMake/);
  }
});

test('cancellation and worker crashes release the queue and start a fresh interpreter', async (t) => {
  const instances: Array<{ terminated: boolean; onerror?: (e: {message: string}) => void }> = [];
  class FakeWorker {
    terminated = false;
    constructor() { instances.push(this); }
    terminate() { this.terminated = true; }
    postMessage() {}
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: FakeWorker });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'Worker', original);
    else Reflect.deleteProperty(globalThis, 'Worker');
  });
  const service = new BoardSdkWorker();
  const start = () => service.build('https://example.org/ide-worker.js',
    boardRequest(options, files, {}, undefined, undefined, 'rev'));
  const first = start();
  await assert.rejects(start(), /未排队/);
  assert.equal(instances.length, 1);
  await Promise.resolve();
  assert.equal(service.cancel(), true);
  await assert.rejects(first, /cancelled/);
  const second = start();
  await Promise.resolve();
  assert.equal(instances.length, 2);
  instances[1].onerror!({ message: 'crashed' });
  await assert.rejects(second, /crashed/);
  assert.ok(instances.every((w) => w.terminated));
  assert.equal(service.cancel(), false);
});
