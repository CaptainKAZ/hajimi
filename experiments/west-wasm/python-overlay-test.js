// SPDX-License-Identifier: Apache-2.0
import { DefaultMamboCoreAdapter } from './adapter.js';

// A west command override cannot intercept the direct CMake entry. The
// downstream Zephyr generator must run, fail and publish no firmware.
export async function test() {
  const writes = [];
  const adapter = new DefaultMamboCoreAdapter({
    assetsBaseUrl: new URL('./assets/', location.href).href,
    fs: {
      getDirtyFiles: () => [],
      getZephyrOverlay: () => ({
        getSdkOverridesMap: () => ({
          'zephyr/scripts/west_commands/build.py': 'raise RuntimeError("WEST_ENTRY_PROBE")',
          'sdk/zephyr/scripts/dts/gen_edt.py': 'raise RuntimeError("DTS_GENERATOR_PROBE")',
        }),
      }),
      writeFile: async (u) => writes.push(u.path),
    },
  });
  const r = await adapter.buildFirmware(
    { app: 'demo', board: 'robomaster_board_c' },
    new Map([
      ['demo/CMakeLists.txt', 'cmake_minimum_required(VERSION 3.20.0)\nfind_package(Zephyr REQUIRED HINTS $ENV{ZEPHYR_BASE})\nproject(demo)\ntarget_sources(app PRIVATE src/main.c)\n'],
      ['demo/src/main.c', 'int main(void){return 0;}'],
      ['demo/prj.conf', ''],
    ]),
  );
  if (r.success || writes.length || !r.stdout.includes('DTS_GENERATOR_PROBE') ||
      r.stdout.includes('WEST_ENTRY_PROBE')) throw Error(r.stdout);
  return { isolated: crossOriginIsolated, stoppedAt: 'gen_edt.py' };
}
