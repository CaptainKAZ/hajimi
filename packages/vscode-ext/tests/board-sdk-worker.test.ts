// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { boardDiagnostics, boardRequest, BoardSdkWorker } from '../src/board-sdk-worker.ts';
import { hotObjects } from '../../../sdk/wasm/runtime/hot-objects.js';

test('Board SDK retains warnings, maps SDK paths and deduplicates repeated diagnostics', () => {
  const warning = "/work/modules/hal/stm32/system_stm32h7xx.h:88:49: warning: unknown attribute 'optimize' ignored [-Wunknown-attributes]";
  const app = '/work/mambo/hajimi_app/src/main.c:2:1: error: missing macro';
  const note = '/work/zephyr/include/foo.h:3:2: note: expanded here';
  const result = boardDiagnostics('demo', [warning, warning, app, note].join('\n'));
  assert.equal(result.length, 2);
  assert.equal(result[0].file, 'modules/hal/stm32/system_stm32h7xx.h');
  assert.equal(result[0].severity, 'warning');
  assert.equal(result[0].column, 49);
  assert.equal(result[1].file, 'demo/src/main.c');
  assert.equal(result[1].notes?.[0].file, 'zephyr/include/foo.h');
});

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

test('cross-graph SDK prewarm requires identical generated inputs and rejects overridden SDK files', () => {
  const enc = new TextEncoder();
  const cwd = '/work/build';
  const autoconf = cwd + '/zephyr/include/generated/zephyr/autoconf.h';
  const dtGen = cwd + '/zephyr/include/generated/zephyr/devicetree_generated.h';
  const halSrc = '/work/modules/hal/stm32/drivers/stm32f4xx_hal_can.c';
  const halObj = cwd + '/modules/hal_stm32/stm32f4xx_hal_can.c.obj';
  const kernSrc = '/work/zephyr/kernel/init.c';
  const kernObj = cwd + '/zephyr/kernel/CMakeFiles/kernel.dir/init.c.obj';
  const logSrc = '/work/zephyr/subsys/logging/log_core.c';
  const logObj = cwd + '/zephyr/subsys/logging/log_core.c.obj';
  const appSrc = '/work/mambo/hajimi_app/src/main.c';
  const appObj = cwd + '/CMakeFiles/app.dir/src/main.c.obj';

  const mkWords = (o: string, s: string) => ['-Os', '-imacros', autoconf, '-c', '-MF', o + '.d', '-o', o, s];
  const halWords = mkWords(halObj, halSrc);
  const kernWords = mkWords(kernObj, kernSrc);
  const logWords = mkWords(logObj, logSrc);
  const appWords = mkWords(appObj, appSrc);

  const oldAutoconf = enc.encode('#define CONFIG_ARM 1\n#define CONFIG_MAIN_STACK_SIZE 2048\n#define CONFIG_LOG_BACKEND_RTT 1\n');
  const newAutoconf = enc.encode('#define CONFIG_ARM 1\n#define CONFIG_MAIN_STACK_SIZE 4096\n#define CONFIG_LOG_BACKEND_UART 1\n');
  const dtBytes = enc.encode('#define DT_CHOSEN_zephyr_flash 1\n');
  const objPayload = new Uint8Array([0x7f, 0x45, 0x4c, 0x46]);

  const seed = {
    entries: new Map([
      [halObj, [halSrc, autoconf, dtGen]],
      [kernObj, [kernSrc, autoconf, dtGen]],
      [logObj, [logSrc, autoconf, dtGen]],
      [appObj, [appSrc, autoconf, dtGen]],
    ]),
    actions: {
      [halObj]: JSON.stringify([cwd, halWords]),
      [kernObj]: JSON.stringify([cwd, kernWords]),
      [logObj]: JSON.stringify([cwd, logWords]),
      [appObj]: JSON.stringify([cwd, appWords]),
    },
    snapshot: {
      [autoconf]: oldAutoconf,
      [dtGen]: dtBytes,
      [halObj]: objPayload,
      [halObj + '.d']: objPayload,
      [kernObj]: objPayload,
      [kernObj + '.d']: objPayload,
      [logObj]: objPayload,
      [logObj + '.d']: objPayload,
      [appObj]: objPayload,
      [appObj + '.d']: objPayload,
    },
  };

  const files = {
    [autoconf]: newAutoconf,
    [dtGen]: dtBytes,
    [halSrc]: enc.encode('#ifdef CONFIG_ARM\nint hal_can(void) { return 0; }\n#endif\n'),
    [kernSrc]: enc.encode('int stack = CONFIG_MAIN_STACK_SIZE;\n'),
    [logSrc]: enc.encode('int backend = UTIL_CAT(CONFIG_LOG_BACKEND_, UART);\n'),
    [appSrc]: enc.encode('int main(void) { return 0; }\n'),
  };

  // 1) 无 override 时：hal_can 仅引用未变更的 CONFIG_ARM -> 安全复用；
  //    init.c 引用了变更的 CONFIG_MAIN_STACK_SIZE -> 重编；
  //    log_core.c 使用前缀拼接 CONFIG_LOG_BACKEND_ -> 重编；
  //    app/src/main.c 为用户源码 -> 永不复用。
  const cache = hotObjects(undefined, undefined, seed, {});
  const identical = { ...files, [autoconf]: oldAutoconf.slice() };
  assert.ok(cache.lookup!(cwd, halWords, identical));
  assert.equal(cache.lookup!(cwd, halWords, files), undefined);
  const url = (host: string) => enc.encode('#define CONFIG_URL "https://' + host + '"');
  const urlSeed = { ...seed, snapshot: { ...seed.snapshot, [autoconf]: url('old.example') } };
  const urlFiles = { ...files, [autoconf]: url('new.example'), [halSrc]: enc.encode('const char url[] = CONFIG_URL;') };
  assert.equal(hotObjects(undefined, undefined, urlSeed, {}).lookup!(cwd, halWords, urlFiles), undefined);
  assert.equal(cache.lookup!(cwd, kernWords, files), undefined, 'Unit referencing changed CONFIG_* must recompile');
  assert.equal(cache.lookup!(cwd, logWords, files), undefined, 'Unit pasting CONFIG_ prefix matching delta must recompile');
  assert.equal(cache.lookup!(cwd, appWords, identical), undefined, 'Application source must never reuse seed object');

  // 2) 当用户通过 SDK Override 解锁修改了 hal_can.c 时，拒绝预热复用
  const overriddenCache = hotObjects(undefined, undefined, seed, {
    'modules/hal/stm32/drivers/stm32f4xx_hal_can.c': 'override',
  });
  assert.equal(overriddenCache.lookup!(cwd, halWords, identical), undefined, 'Overridden SDK file must recompile');

  // 3) 当 devicetree_generated.h 变化时，依赖它的单元全部重编
  const dtChangedFiles = { ...identical, [dtGen]: enc.encode('#define DT_CHOSEN_zephyr_flash 2\n') };
  assert.equal(cache.lookup!(cwd, halWords, dtChangedFiles), undefined);
});
