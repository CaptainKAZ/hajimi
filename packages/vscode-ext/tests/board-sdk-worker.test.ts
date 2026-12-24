// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { boardRequest } from '../src/board-sdk-worker.ts';
import { hotObjects } from '../../../experiments/west-wasm/hot-objects.js';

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
  assert.equal(req.flags.length, 2);
  assert.equal(req.pristine, true);
  assert.equal(req.files['.hajimi-extra.conf'], 'CONFIG_CAN=y');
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
