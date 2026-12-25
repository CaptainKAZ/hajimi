// SPDX-License-Identifier: Apache-2.0
import modulePaths from './module-paths.json' with { type: 'json' };
import {
  cmake,
  cmakeModules,
  preloadCmake,
  llvmTools,
} from './process-host.js';
import { ninja } from './ninja.js';
import { pythonSession } from './python-session.js';
import { llvmModule } from './arm.js';
export async function test(
  full = false,
  jobs = 1,
  exporting = false,
  project = {},
) {
  const python = jobs > 1 ? pythonSession() : undefined;
  // Fetch and compile alongside source loading. arm() awaits the same promise.
  if (python) llvmModule().catch(() => {});
  try {
    return await build(full, jobs, python, exporting, project);
  } finally {
    python?.close();
  }
}
function toolchainFlags(project) {
  const files = Object.keys(project.files ?? {});
  const localBoards = files.some((p) => /^boards\/.*\/board\.yml$/.test(p));
  const modules = files.filter((p) => /^modules\/[^/]+\/zephyr\/module\.yml$/.test(p))
    .map((p) => project.root + '/' + p.split('/zephyr/')[0]);
  return [
    '-DCMAKE_MAKE_PROGRAM=/usr/bin/ninja',
    ...(project.files ? ['-DCMAKE_EXPORT_COMPILE_COMMANDS=ON'] : []),
    ...(project.flags ?? []),
    '-DGEN_KOBJECT_LIST=/work/zephyr/scripts/build/gen_kobject_list.py',
    '-DZEPHYR_TOOLCHAIN_VARIANT=hajimi',
    '-DZEPHYR_MODULES=' + modulePaths.map((p) => '/work/' + p).join(';'),
    '-DEXTRA_ZEPHYR_MODULES=' + ['/work/mambo', ...modules].join(';'),
    '-DDTS_ROOT=/work/hal',
    '-DBOARD_ROOT=/work/mambo' + (localBoards ? ';' + project.root : ''),
    '-DSOC_ROOT=/work/zephyr',
    '-DZEPHYR_BASE=/work/zephyr',
    '-DZephyr_DIR=/work/zephyr/share/zephyr-package/cmake',
    '-DWEST_PYTHON=/usr/bin/python3',
    '-DWEST_PYTHON_PROPERTIES=Python;3;12;1;32;;cpython-312-wasm32-emscripten.so;abi3;//lib/python3.12;//lib/python3.12;//lib/python3.12/site-packages;//lib/python3.12/site-packages',
  ];
}
async function sources(project) {
  const board = project.board ?? 'robomaster_board_c';
  const family = board !== 'robomaster_board_c' || project.family;
  const boards = family
    ? await (await fetch(new URL('./boards.json', import.meta.url))).json()
    : {};
  // Let Zephyr resolve workspace boards. Without a catalog hint include both
  // families, so this loader never needs to parse or approximate board.yml.
  const known = Object.hasOwn(boards, board);
  if (family && !known && ![...Object.keys(project.files ?? {}), ...Object.keys(project.overrides ?? {})]
    .some((p) => /^(mambo\/)?boards\/.*\/board\.yml$/.test(p)))
    throw Error('Unsupported board: ' + board);
  async function readPack(name) {
    const response = await fetch(
      new URL(name + (project.compressed ? '.gz' : ''), import.meta.url),
    );
    if (!response.ok) throw Error('Missing Board SDK pack ' + name);
    if (!project.compressed) return response.json();
    return new Response(
      response.body.pipeThrough(new DecompressionStream('gzip')),
    ).json();
  }
  const [src, overlay] = await Promise.all([
    readPack('zeph.json'),
    !family ? undefined : known
      ? readPack(boards[board].startsWith('stm32h7') ? 'h7.json' : 'family.json')
      : Promise.all([readPack('family.json'), readPack('h7.json')])
          .then(([f4, h7]) => Object.assign(f4, h7)),
  ]);
  Object.assign(src, overlay);
  src['/work/zephyr/cmake/toolchain/hajimi/target.cmake'] =
    'set(TOOLCHAIN_HOME /usr/bin)\nset(CMAKE_USER_MAKE_RULES_OVERRIDE_C /work/archives.cmake)\nlist(APPEND TOOLCHAIN_C_FLAGS --rtlib=libgcc -B/work/gcc/)';
  src['/work/archives.cmake'] =
    'set(CMAKE_C_CREATE_STATIC_LIBRARY "/usr/bin/llvm-ar rcs <TARGET> <OBJECTS>")';
  if (project.files) {
    for (const [path, text] of Object.entries(project.files))
      src[project.root + '/' + path] = text;
    for (const [path, text] of Object.entries(project.overrides || {}))
      src['/work/' + path] = text;
  }
  const encoder = new TextEncoder();
  const input = Object.fromEntries(
    Object.entries(src).map(([p, s]) => [
      p,
      typeof s === 'string'
        ? encoder.encode(s)
        : Uint8Array.fromBase64
          ? Uint8Array.fromBase64(s.base64)
          : Uint8Array.from(atob(s.base64), (c) => c.charCodeAt(0)),
    ]),
  );
  return input;
}
async function configure(jobs, python, project, args, env, cwd) {
  const board = project.board ?? 'robomaster_board_c';
  const encoder = new TextEncoder();
  const input = await (project.input ?? sources(project));
  const finish = async (r) => {
    const modules = await cmakeModules();
    for (const [path, text] of Object.entries(modules))
      r.files[path] = encoder.encode(text);
    for (const name of ['cmake', 'ninja', 'python3', 'python', ...llvmTools])
      r.files['/usr/bin/' + name] = new Uint8Array();
    return r;
  };
  if (project.snapshot) {
    const r = await finish({ files: input, dirs: project.dirs });
    return { r, plan: project.plan };
  }
  const r = await cmake(
    args ?? [
      '-S',
      '/work/zephyr/samples/hello_world',
      '-B',
      '/work/build',
      '-G',
      'Ninja',
      '-DBOARD=' + board,
      ...toolchainFlags(project),
    ],
    { ...env, ZEPHYR_BASE: '/work/zephyr' },
    cwd ?? '/work',
    input,
    [],
    jobs > 1
      ? ['/work/clang-res', '/work/gcc', '/work/modules/lib/picolibc/cmake']
      : undefined,
    python,
  );

  if (project.sysbuild) {
    console.log('LAB sysbuild', r.code, r.stderr.slice(-1200));
    if (r.code) throw Error('sysbuild failed: ' + r.stderr.slice(-2500));
    const domains = new TextDecoder().decode(
      r.files['/work/build/domains.yaml'],
    );
    console.log('LAB domains', domains);
    return { r: await finish(r), domains };
  }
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
    throw Error(
      board +
        ' configure failed: ' +
        (python?.lastError || '') +
        '\n' +
        r.stderr.slice(-3500),
    );
  }
  const graph = r.files['/work/build/build.ninja'];
  if (new TextDecoder().decode(graph).includes('-NOTFOUND'))
    throw Error('Unresolved dependency in Ninja graph');
  return { r: await finish(r), generated, graph };
}
export async function build(full, jobs, python, exporting, project = {}) {
  if (!project.files)
    return execute(
      full,
      jobs,
      python,
      exporting,
      project,
      await configure(jobs, python, project),
    );
  project.progress?.(project.previous ? '恢复增量构建图' : '加载 West、CMake、工具链和板卡源码');
  const [west, input] = await Promise.all([
    project.previous?.west ??
      import('./west-entry.js').then((m) => m.westSession()),
    project.previous ? undefined : sources(project),
    preloadCmake(),
    cmakeModules(),
  ]);
  project.input = input;
  let configured = project.previous;
  project.progress?.(project.snapshot ? 'West 恢复构建快照' : 'West / CMake 配置与代码生成');
  const result = await west(
    project,
    toolchainFlags(project),
    async (args, env, cwd) => {
      if (env.APP_DIR) args.push('-DAPP_DIR=' + env.APP_DIR);
      configured = await configure(
        jobs,
        python,
        { ...project, snapshot: undefined },
        args,
        env,
        cwd,
      );
      return configured.r;
    },
    async (args, env) => {
      if (args[1] !== '/work/build' || args.slice(2).some((a) => a !== '--'))
        throw Error('Unsupported CMake build ' + args.join(' '));
      configured ??= await configure(jobs, python, project);
      return execute(
        full,
        Number(env.CMAKE_BUILD_PARALLEL_LEVEL ?? jobs),
        python,
        exporting,
        project,
        configured,
      );
    },
  );
  result.configured.west = west;
  return result;
}
async function execute(full, jobs, python, exporting, project, configured) {
  const { generated, graph } = configured;
  const r = { files: { ...configured.r.files }, dirs: [...configured.r.dirs] };
  if (project.previous) {
    for (const [path, text] of Object.entries(project.files)) {
      if (project.changed.has(path))
        r.files[project.root + '/' + path] = new TextEncoder().encode(text);
    }
  }
  const plan =
    configured.plan ??
    (await ninja(['ninja', '-n', '-j1'], [], '/work/build', r.files, r.dirs));
  if (
    plan.code ||
    plan.stdout.includes('Re-running CMake') ||
    (!project.sysbuild && !plan.stdout.includes('zephyr.elf'))
  )
    throw Error('Ninja plan failed: ' + plan.stderr + plan.stdout.slice(-450));
  if (project.dryRun) return { configured, plan: plan.stdout, outputs: {} };
  const objectRoot =
    'modules/picolibc/CMakeFiles/c.dir/newlib/libc/machine/arm/';
  const targets = ['setjmp.S.obj', 'aeabi_memset.c.obj'].map(
    (name) => objectRoot + name,
  );
  if (project.snapshot)
    project.cache.restore(
      project.snapshot,
      r.files,
      new Set([...project.changed].map((path) => project.root + '/' + path)),
    );
  project.progress?.('Ninja 编译与链接');
  // Batch complete Ninja lines for the extension host without sampling them.
  let buffer = '', lastFlush = 0;
  const report = (text, error) => {
    buffer += text;
    if (!error && buffer.length < 32768 && performance.now() - lastFlush < 80) return;
    const end = buffer.lastIndexOf('\n');
    if (end < 0) return;
    project.progress(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    lastFlush = performance.now();
  };
  const built = await ninja(
    ['ninja', ...(project.verbose ? ['-v'] : []), '-j' + (project.sysbuild ? 1 : jobs), ...(full ? [] : targets)],
    [],
    '/work/build',
    r.files,
    r.dirs,
    python,
    false,
    project.cache,
    project.sysbuild ? jobs : undefined,
    project.progress ? report : undefined,
  );
  if (buffer) project.progress?.(buffer.trimEnd());
  if (built.code) throw Error(built.stderr + built.stdout.slice(Math.max(0, built.stdout.lastIndexOf('FAILED:'))).slice(0, 12000));
  const images = {};
  if (project.sysbuild) {
    const root = '/work/build/';
    const yaml = built.files[root + 'domains.yaml'];
    const text = new TextDecoder().decode(yaml);
    const main = text.match(/^default: ([\w.-]+)$/m)?.[1];
    const paths = [
      ...text.matchAll(/^ +build_dir: (\/work\/build\/[\w.-]+)$/gm),
    ].map((m) => m[1] + '/');
    if (!paths.includes(root + main + '/'))
      throw Error('Invalid sysbuild domains');
    images['build/domains.yaml'] = yaml;
    for (const prefix of paths) {
      for (const sub of [
        'compile_commands.json',
        'zephyr/zephyr.elf',
        'zephyr/zephyr.bin',
        'zephyr/zephyr.hex',
        'zephyr/zephyr.stat',
        'zephyr/zephyr.map',
        'zephyr/zephyr.dts',
        'zephyr/.config',
      ]) {
        const data = built.files[prefix + sub];
        if (!data?.length) throw Error('Missing domain output ' + prefix + sub);
        images[(prefix + sub).slice(6)] = data;
      }
    }
    const prefix = root + main + '/';
    for (const [path, data] of Object.entries(built.files))
      if (path.startsWith(prefix))
        built.files[root + path.slice(prefix.length)] = data;
  }
  const objects = (project.files ? [] : targets).map((target) => {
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
  if (project.files) {
    const outputs = images;
    for (const name of [
      'zephyr.elf',
      'zephyr.bin',
      'zephyr.hex',
      'zephyr.stat',
      'zephyr.dts',
      '.config',
      'zephyr_final.map',
      'include/generated/zephyr/offsets.h',
      'include/generated/zephyr/autoconf.h',
      'include/generated/zephyr/devicetree_generated.h',
    ]) {
      const path = 'build/zephyr/' + name;
      if (built.files['/work/' + path])
        outputs[path] = built.files['/work/' + path];
    }
    for (const path of [
      'build/build.ninja',
      'build/CMakeCache.txt',
      'build/zephyr/linker.cmd',
      'build/compile_commands.json',
      'build/zephyr/zephyr.map',
    ]) {
      if (built.files['/work/' + path])
        outputs[path] = built.files['/work/' + path];
    }
    if (outputs['build/zephyr/zephyr_final.map'])
      outputs['build/zephyr/zephyr.map'] =
        outputs['build/zephyr/zephyr_final.map'];
    outputs['build/build.log'] = new TextEncoder().encode(
      built.stdout + built.stderr,
    );
    return {
      configured: {
        r: {
          files: project.previous
            ? {
                ...configured.r.files,
                ...Object.fromEntries(
                  [...project.changed].map((path) => [
                    project.root + '/' + path,
                    r.files[project.root + '/' + path],
                  ]),
                ),
              }
            : configured.r.files,
          dirs: configured.r.dirs,
        },
        plan: { code: 0, stdout: plan.stdout },
      },
      outputs,
    };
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
