// SPDX-License-Identifier: Apache-2.0
import { DefaultMamboCoreAdapter } from './adapter.js';

// Changing the real West extension must affect configuration before any
// Zephyr generators run. A second request checks generator diagnostics.
export async function test() {
  const writes = [];
  let patches;
  const adapter = new DefaultMamboCoreAdapter({
    assetsBaseUrl: new URL('./assets/', location.href).href,
    fs: {
      getDirtyFiles: () => [],
      getZephyrOverlay: () => ({
        getSdkOverridesMap: () => patches,
      }),
      writeFile: async (u) => writes.push(u.path),
    },
  });
  const build = () =>
    adapter.buildFirmware(
      { app: 'demo', board: 'robomaster_board_c' },
      new Map([
        [
          'demo/CMakeLists.txt',
          'cmake_minimum_required(VERSION 3.20.0)\nif(WEST_ENTRY_PROBE)\nmessage(FATAL_ERROR "WEST_ENTRY_REACHED")\nendif()\nfind_package(Zephyr REQUIRED HINTS $ENV{ZEPHYR_BASE})\nproject(demo)\ntarget_sources(app PRIVATE src/main.c)\n',
        ],
        ['demo/src/main.c', 'int main(void){return 0;}'],
        ['demo/prj.conf', ''],
      ]),
    );
  const path = 'zephyr/scripts/west_commands/build.py';
  const response = await fetch('./assets/west-wasm/zeph.json.gz');
  const src = await new Response(
    response.body.pipeThrough(new DecompressionStream('gzip')),
  ).json();
  const original = src['/work/' + path];
  const hook = 'run_cmake(final_cmake_args,';
  if (!original.includes(hook)) throw Error('Zephyr West call site changed');
  patches = {
    [path]: original.replace(
      hook,
      "run_cmake(final_cmake_args + ['-DWEST_ENTRY_PROBE=1'],",
    ),
  };
  const first = await build();
  if (
    first.success ||
    writes.length ||
    !first.stdout.includes('WEST_ENTRY_REACHED')
  )
    throw Error(first.stdout);
  patches = {
    'sdk/zephyr/scripts/dts/gen_edt.py':
      'raise RuntimeError("DTS_GENERATOR_PROBE")',
  };
  const second = await build();
  if (
    second.success ||
    writes.length ||
    !second.stdout.includes('DTS_GENERATOR_PROBE')
  )
    throw Error(second.stdout);
  return { isolated: crossOriginIsolated, west: true, generator: true };
}
