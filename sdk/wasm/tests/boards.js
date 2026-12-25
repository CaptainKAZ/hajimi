// SPDX-License-Identifier: Apache-2.0
import { cmake } from './process-host.js';
export async function test() {
  const text = new TextEncoder();
  const src = await (await fetch('./board-inputs.json')).json();
  src['/work/CMakeLists.txt'] = `cmake_minimum_required(VERSION 3.20)
find_package(Zephyr REQUIRED COMPONENTS zephyr_default:boards)
project(board_test NONE)
message(STATUS "DISCOVERED=${'\${BOARD}'}/${'\${BOARD_QUALIFIERS}'}")
`;
  const files = Object.fromEntries(
    Object.entries(src).map(([p, s]) => [p, text.encode(s)]),
  );
  const r = await cmake(
    [
      '-S',
      '/work',
      '-B',
      '/work/build',
      '-G',
      'Ninja',
      '-DCMAKE_MAKE_PROGRAM=/usr/bin/ninja',
      '-DBOARD=nucleo_f401re',
      '-DZEPHYR_BASE=/work/zephyr',
      '-DZephyr_DIR=/work/zephyr/share/zephyr-package/cmake',
      '-DPython3_EXECUTABLE=/usr/bin/python3',
    ],
    { ZEPHYR_BASE: '/work/zephyr' },
    '/work',
    files,
  );
  console.log('LAB boards', r.code, r.stdout, r.stderr.slice(-800));
  if (r.code || !r.stdout.includes('DISCOVERED=nucleo_f401re/stm32f401xe'))
    throw Error(r.stderr);
  return { board: 'nucleo_f401re', configure: r.code };
}
