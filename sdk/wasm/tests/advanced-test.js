// SPDX-License-Identifier: Apache-2.0
import { DefaultMamboCoreAdapter } from './adapter.js';

export async function test() {
  const outputs = new Map();
  const adapter = new DefaultMamboCoreAdapter({
    assetsBaseUrl: new URL('./assets/', location.href).href,
    fs: {
      getDirtyFiles: () => [],
      writeFile: async (uri, bytes) => outputs.set(uri.path.slice('/mambo/build/'.length), bytes),
    },
  });
  const read = (path) => new TextDecoder().decode(outputs.get(path));
  const sources = await (await fetch('./mambo.json')).json();
  for (const [app, options] of [
    ['template', { dryRun: true }],
    ['template', { debug: true, extraConf: 'CONFIG_MAIN_STACK_SIZE=4096' }],
    ['plotter_demo', { tracing: true, optLevel: 'O2', optAll: true, verbose: true,
      externalRepoInfo: { repo: 'ttwards/mambo', mountPrefix: 'samples' } }],
    ['plotter_auto', {}],
    ['probe', { board: 'hajimi_probe' }],
  ]) {
    outputs.clear();
    const files = new Map(Object.entries(sources[app]).map(([p, text]) => [app + '/' + p, text]));
    const r = await adapter.buildFirmware({ board: 'robomaster_board_c', app, ...options }, files);
    if (!r.success) throw Error(r.stdout);
    if (options.dryRun) {
      if (!r.stdout.includes('zephyr.elf') || r.binBytes || outputs.has('zephyr/zephyr.bin'))
        throw Error('Dry run did not return a Ninja plan');
      continue;
    }
    const commands = JSON.parse(read('compile_commands.json'));
    const application = commands.find((c) => c.file.endsWith('/hajimi_app/src/main.c'));
    const kernel = commands.find((c) => c.file.endsWith('/kernel/init.c'));
    const level = (entry) => entry.command.match(/-O[0-3sgz]/g)?.at(-1);
    if (!r.binBytes?.length || !read('build.ninja') || !read('CMakeCache.txt')) throw Error('Missing build outputs');
    console.log('LAB advanced', app, r.durationMs, level(application), level(kernel));
    if (app === 'probe' && (!read('zephyr/.config').includes('CONFIG_BOARD="hajimi_probe"') ||
        !application.command.includes('LOCAL_MODULE=1'))) throw Error('Workspace board/module missing');
    if (options.debug) {
      globalThis.oracleFiles = Object.fromEntries([
        'compile_commands.json', 'zephyr/.config', 'zephyr/include/generated/zephyr/autoconf.h',
        'zephyr/include/generated/zephyr/devicetree_generated.h', 'zephyr/linker.cmd',
        'zephyr/zephyr.elf', 'zephyr/zephyr.bin',
      ].map((p) => [p, outputs.get(p).toBase64()]));
    }
    if (options.debug && (level(application) !== '-Og' || !application.command.includes(' -g') ||
        !read('zephyr/.config').includes('CONFIG_MAIN_STACK_SIZE=4096')))
      throw Error(application.command);
    if (options.tracing && (level(application) !== '-O2' || level(kernel) !== '-O2' ||
        !read('zephyr/.config').includes('CONFIG_SEGGER_SYSTEMVIEW=y') ||
        !commands.some((c) => c.file.endsWith('/SEGGER_SYSVIEW.c'))))
      throw Error(application.command + '\n' + kernel.command);
  }
  return { isolated: crossOriginIsolated };
}
