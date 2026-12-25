// SPDX-License-Identifier: Apache-2.0
import { DefaultMamboCoreAdapter } from './adapter.js';

export async function test() {
  const outputs = new Map();
  const adapter = new DefaultMamboCoreAdapter({
    assetsBaseUrl: new URL('./assets/', location.href).href,
    fs: {
      getDirtyFiles: () => [],
      writeFile: async (u, bytes) =>
        outputs.set(u.path.replace('/mambo/build/', ''), bytes),
    },
  });
  const files = new Map([
    [
      'demo/sysbuild.cmake',
      'ExternalZephyrProject_Add(APPLICATION companion SOURCE_DIR ${APP_DIR}/companion)\n',
    ],
  ]);
  const main = (tag) =>
    '#include <stdio.h>\nint main(void){puts("' + tag + '");return 0;}\n';
  for (const [dir, tag] of [
    ['demo', 'PRIMARY'],
    ['demo/companion', 'SECONDARY'],
  ]) {
    files.set(
      dir + '/CMakeLists.txt',
      'cmake_minimum_required(VERSION 3.20.0)\nfind_package(Zephyr REQUIRED HINTS $ENV{ZEPHYR_BASE})\nproject(image)\ntarget_sources(app PRIVATE src/main.c)\n',
    );
    files.set(dir + '/src/main.c', main(tag));
    files.set(dir + '/prj.conf', '');
  }
  const text = (path) => new TextDecoder().decode(outputs.get(path));
  for (const [mode, tag] of [
    ['full', 'SECONDARY'],
    ['incremental', 'UPDATED'],
  ]) {
    outputs.clear();
    files.set('demo/companion/src/main.c', main(tag));
    const r = await adapter.buildFirmware(
      { app: 'demo', board: 'robomaster_board_c', sysbuild: true },
      files,
    );
    if (!r.success || !r.stdout.includes('[sdk] ' + mode))
      throw Error(r.stdout);
    const yaml = text('domains.yaml');
    const primary = yaml.match(/^default: ([\w.-]+)$/m)?.[1];
    if (
      !primary ||
      !yaml.includes('name: companion') ||
      !text('zephyr/zephyr.bin').includes('PRIMARY')
    )
      throw Error('Bad primary ' + yaml);
    for (const [name, marker] of [
      [primary, 'PRIMARY'],
      ['companion', tag],
    ]) {
      const path = name + '/zephyr/zephyr.';
      if (
        !text(path + 'bin').includes(marker) ||
        !text(path + 'elf').startsWith('\x7fELF') ||
        !outputs.get(path + 'hex')?.length
      )
        throw Error('Invalid firmware ' + name);
    }
    console.log('LAB sysbuild test', r.stdout, tag);
  }
  return { isolated: crossOriginIsolated, images: 2 };
}
