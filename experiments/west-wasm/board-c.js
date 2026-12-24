// SPDX-License-Identifier: Apache-2.0
import { cmake, llvmTools } from './process-host.js';
import { ninja } from './ninja.js';
import { pythonSession } from './python-session.js';
import { llvmModule } from './arm.js';
export async function test(full = false, jobs = 1, exporting = false) {
  const python = jobs > 1 ? pythonSession() : undefined;
  // Fetch and compile alongside source loading. arm() awaits the same promise.
  if (python) llvmModule().catch(() => {});
  try {
    return await build(full, jobs, python, exporting);
  } finally {
    python?.close();
  }
}
async function build(full, jobs, python, exporting) {
  let src = await (await fetch('zeph.json')).json();
  src['/work/zephyr/cmake/toolchain/hajimi/target.cmake'] =
    'set(TOOLCHAIN_HOME /usr/bin)\nset(CMAKE_USER_MAKE_RULES_OVERRIDE_C /work/archives.cmake)\nlist(APPEND TOOLCHAIN_C_FLAGS --rtlib=libgcc -B/work/gcc/)';
  src['/work/archives.cmake'] =
    'set(CMAKE_C_CREATE_STATIC_LIBRARY "/usr/bin/llvm-ar rcs <TARGET> <OBJECTS>")';
  const encoder = new TextEncoder();
  const input = Object.fromEntries(
    Object.entries(src).map(([p, s]) => [
      p,
      typeof s === 'string'
        ? encoder.encode(s)
        : Uint8Array.from(atob(s.base64), (c) => c.charCodeAt(0)),
    ]),
  );
  let r = await cmake(
    [
      '-S',
      '/work/zephyr/samples/hello_world',
      '-B',
      '/work/build',
      '-G',
      'Ninja',
      '-DCMAKE_MAKE_PROGRAM=/usr/bin/ninja',
      '-DBOARD=robomaster_board_c',
      '-DGEN_KOBJECT_LIST=/work/zephyr/scripts/build/gen_kobject_list.py',
      '-DZEPHYR_TOOLCHAIN_VARIANT=hajimi',
      '-DZEPHYR_MODULES=/work/modules/hal/cmsis;/work/modules/hal/cmsis_6;/work/modules/lib/cmsis-dsp;/work/modules/hal/st;/work/modules/hal/stm32;/work/modules/debug/segger;/work/modules/lib/picolibc',
      '-DEXTRA_ZEPHYR_MODULES=/work/mambo',
      '-DDTS_ROOT=/work/hal',
      '-DBOARD_ROOT=/work/mambo',
      '-DSOC_ROOT=/work/zephyr',
      '-DZEPHYR_BASE=/work/zephyr',
      '-DZephyr_DIR=/work/zephyr/share/zephyr-package/cmake',
      '-DWEST_PYTHON=/usr/bin/python3',
      '-DWEST_PYTHON_PROPERTIES=Python;3;12;1;32;;cpython-312-wasm32-emscripten.so;abi3;//lib/python3.12;//lib/python3.12;//lib/python3.12/site-packages;//lib/python3.12/site-packages',
    ],
    { ZEPHYR_BASE: '/work/zephyr' },
    '/work',
    input,
    [],
    jobs > 1
      ? ['/work/clang-res', '/work/gcc', '/work/modules/lib/picolibc/cmake']
      : undefined,
    python,
  );

  const generated = {};
  for (const path of [
    'zephyr.dts',
    'edt.pickle',
    '.config',
    'include/generated/zephyr/devicetree_generated.h',
    'include/generated/zephyr/autoconf.h',
  ]) {
    generated[path] = r.files['/work/build/zephyr/' + path]?.length ?? 0;
  }
  console.log('LAB generated', JSON.stringify(generated));
  console.log('LAB configure', r.stdout.slice(-950));
  if (r.code)
    console.log(
      'LAB error',
      r.stderr.slice(
        r.stderr.indexOf('CMake Error'),
        r.stderr.indexOf('CMake Error') + 1050,
      ),
    );
  if (
    r.code ||
    Object.values(generated).includes(0) ||
    !r.files['/work/build/build.ninja']?.length
  ) {
    throw Error('Board C configure failed: ' + r.stderr.slice(-3500));
  }
  const graph = r.files['/work/build/build.ninja'];
  if (new TextDecoder().decode(graph).includes('-NOTFOUND'))
    throw Error('Unresolved dependency in Ninja graph');
  const modules = await (await fetch('modules.json')).json();
  for (const [path, text] of Object.entries(modules))
    r.files[path] = encoder.encode(text);
  for (const name of ['cmake', 'ninja', 'python3', 'python', ...llvmTools])
    r.files['/usr/bin/' + name] = new Uint8Array();
  const plan = await ninja(
    ['ninja', '-n', '-j1'],
    [],
    '/work/build',
    r.files,
    r.dirs,
  );
  if (
    plan.code ||
    plan.stdout.includes('Re-running CMake') ||
    !plan.stdout.includes('zephyr.elf')
  )
    throw Error('Ninja plan failed: ' + plan.stderr + plan.stdout.slice(-450));
  const objectRoot =
    'modules/picolibc/CMakeFiles/c.dir/newlib/libc/machine/arm/';
  const targets = ['setjmp.S.obj', 'aeabi_memset.c.obj'].map(
    (name) => objectRoot + name,
  );
  const built = await ninja(
    ['ninja', '-j' + jobs, ...(full ? [] : targets)],
    [],
    '/work/build',
    r.files,
    r.dirs,
    python,
  );
  if (built.code) throw Error(built.stderr + built.stdout.slice(-700));
  const objects = targets.map((target) => {
    const bytes = built.files['/work/build/' + target];
    if (!bytes || bytes.length < 52) throw Error('Missing object ' + target);
    const elf = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (
      elf.getUint32(0) !== 0x7f454c46 ||
      elf.getUint16(16, true) !== 1 ||
      elf.getUint16(18, true) !== 40
    )
      throw Error('Not an ARM relocatable ' + target);
    return bytes.length;
  });
  const firmware = {};
  const artifacts = {};
  if (full) {
    const prefix = '/work/build/zephyr/zephyr.';
    for (const ext of ['elf', 'bin', 'hex', 'stat']) {
      const data = built.files[prefix + ext];
      if (!data?.length) throw Error('Missing firmware output: ' + ext);
      firmware[ext] = data.length;
      if (exporting) artifacts[ext] = data.toBase64();
    }
    const bytes = built.files[prefix + 'elf'];
    const elf = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const image = built.files[prefix + 'bin'];
    const digest = await crypto.subtle.digest('SHA-256', image);
    console.log(
      'LAB bin-sha256',
      Array.from(new Uint8Array(digest), (b) =>
        b.toString(16).padStart(2, '0'),
      ).join(''),
    );
    const vectors = new DataView(
      image.buffer,
      image.byteOffset,
      image.byteLength,
    );
    if (
      elf.getUint32(0) !== 0x7f454c46 ||
      elf.getUint16(16, true) !== 2 ||
      elf.getUint16(18, true) !== 40 ||
      !(elf.getUint32(24, true) & 1) ||
      !(vectors.getUint32(4, true) & 1)
    )
      throw Error('Invalid ARM firmware or reset vector');
  }
  return {
    ...(exporting ? { artifacts } : {}),
    firmware,
    generated,
    graphBytes: graph.length,
    objects,
    lastAction: plan.stdout.trim().split('\n').at(-1),
  };
}
