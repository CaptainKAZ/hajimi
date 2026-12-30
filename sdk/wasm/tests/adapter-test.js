// SPDX-License-Identifier: Apache-2.0
import { DefaultMamboCoreAdapter } from './adapter.js';
export async function test() {
  const board = location.search.slice(1) || 'robomaster_board_c';
  const outputs = new Map();
  const adapter = new DefaultMamboCoreAdapter({
    assetsBaseUrl: new URL('./assets/', location.href).href,
    fs: {
      getDirtyFiles: () => [],
      writeFile: async (u, d) => outputs.set(u.path, d),
    },
  });
  const files = new Map([
    [
      'demo/CMakeLists.txt',
      'cmake_minimum_required(VERSION 3.20.0)\nfind_package(Zephyr REQUIRED HINTS $ENV{ZEPHYR_BASE})\nproject(app)\ntarget_sources(app PRIVATE src/main.c)\n',
    ],
    ['demo/prj.conf', ''],
  ]);
  for (const [v, mode] of [
    ['ABC', 'full'],
    ['DEF', 'incremental'],
    ['DEF', 'unchanged'],
  ]) {
    outputs.clear();
    files.set(
      'demo/src/main.c',
      '#include <stdio.h>\n#warning hajimi-problems-check\nint main(void){puts("BOARD-' + v + '");return 0;}\n',
    );
    const start = performance.now();
    const wall = Date.now();
    const progress = [];
    const r = await adapter.buildFirmware(
      { app: 'demo', board, onLog: (s) => progress.push(s) },
      files,
    );
    if (mode === 'full' && r.success && !progress.some((s) => /\[1\/\d+\]/.test(s)))
      throw Error('Missing live Ninja output');
    const elapsed = Math.round(performance.now() - start);
    console.log('LAB clocks', mode, elapsed, Date.now() - wall);
    if (!r.success || !r.stdout.includes('[sdk] ' + mode))
      throw Error(r.stdout);
    if (mode !== 'unchanged' && !r.diagnostics.some(d => d.severity === 'warning' &&
        d.file === 'demo/src/main.c' && d.line === 2 && d.message.includes('hajimi-problems-check')))
      throw Error('Missing successful build warning: ' + JSON.stringify(r.diagnostics.slice(0, 5)));
    if (
      !new TextDecoder().decode(r.binBytes).includes('BOARD-' + v) ||
      !outputs.get('/mambo/build/compile_commands.json')?.length ||
      !new TextDecoder().decode(outputs.get('/mambo/build/zephyr/zephyr.elf')).startsWith('\x7fELF') ||
      !outputs.get('/mambo/build/zephyr/zephyr.map')?.length
    )
      throw Error('invalid ' + Array.from(outputs.keys()));
    console.log('LAB adapter measured', board, r.durationMs, r.binBytes.length);
  }
  return { isolated: crossOriginIsolated };
}
