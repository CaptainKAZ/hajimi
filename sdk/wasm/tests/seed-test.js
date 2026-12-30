// SPDX-License-Identifier: Apache-2.0
import { DefaultMamboCoreAdapter } from './adapter.js';

export async function test() {
  const board = location.search.slice(1) || 'robomaster_board_c';
  const adapter = new DefaultMamboCoreAdapter({
    assetsBaseUrl: new URL('./assets/', location.href).href,
    fs: { getDirtyFiles: () => [], writeFile: async () => {} },
  });
  const { template } = await (await fetch('./mambo.json')).json();
  const files = new Map(Object.entries(template).map(([p, value]) => ['new-app/' + p, value]));
  const run = async (mode, tag, pristine = false) => {
    const log = [];
    const r = await adapter.buildFirmware({
      board, app: 'new-app', pristine, jobs: mode === 'incremental' ? 8 : undefined, onLog: line => log.push(line),
    }, files);
    console.log('LAB seed', board, r.durationMs, r.stdout.slice(0, 230));
    if (log.some(line => line.includes("unknown attribute 'optimize'")))
      throw Error('H7 GCC attribute leaked into Clang build');
    const jobs = mode === 'incremental' ? 8 : Math.min(navigator.hardwareConcurrency || 1, 16);
    if (!log.some(line => line.includes('Ninja -j' + jobs + ' '))) throw Error('Unexpected job count');
    if (!r.success || !r.stdout.includes('[sdk] ' + mode) ||
        !new TextDecoder().decode(r.binBytes).includes(tag))
      throw Error(log.join('\n').slice(-1600) + r.stdout.slice(-500));
    if (!pristine && Number(/reused (\d+)/.exec(r.stdout)[1]) < 500)
      throw Error('Low hit count ' + r.stdout);
    if (/dtcm_bss.*being placed|argument unused during compilation|<internal>:\(\.(symtab|strtab|shstrtab)\)/.test(log.join('\n')))
      throw Error('Toolchain warning regression');
    return r.binBytes;
  };
  const src = 'new-app/src/main.c';
  files.set(src, '#include <stdio.h>\nint main(void){puts("SEED-A");return 0;}\n');
  await run('seeded', 'SEED-A');
  if (board !== 'robomaster_board_c') return { isolated: crossOriginIsolated };
  files.set(src, '#include <stdio.h>\n#include "tag.h"\nint main(void){puts(TAG);return 0;}\n');
  files.set('new-app/src/tag.h', '#define TAG "SEED-B"\n');
  await run('full', 'SEED-B');
  files.set('new-app/src/tag.h', '#define TAG "SEED-C"\n');
  const hot = await run('incremental', 'SEED-C');
  const clean = await run('full', 'SEED-C', true);
  if (clean.length !== hot.length || clean.some((b, i) => b !== hot[i]))
    throw Error('Header incremental result differs from pristine');
  return { isolated: crossOriginIsolated };
}
