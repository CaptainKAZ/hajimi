// SPDX-License-Identifier: Apache-2.0
import { configure } from './west.js';
import { ninja } from './ninja.js';
export async function test() {
  const text = new TextEncoder();
  const input = {
    '/work/toolchain.cmake': text.encode(`
set(CMAKE_SYSTEM_NAME Generic)
set(CMAKE_C_COMPILER /usr/bin/clang)
set(CMAKE_C_COMPILER_TARGET thumbv7em-none-eabi)
set(CMAKE_C_FLAGS_INIT "-ffreestanding")
set(CMAKE_C_LINK_EXECUTABLE "/usr/bin/ld.lld -e main <OBJECTS> -o <TARGET>")
`),
    '/work/CMakeLists.txt': text.encode(`cmake_minimum_required(VERSION 3.20)
project(arm C)
set(CMAKE_SUPPRESS_REGENERATION ON)
try_compile(OK SOURCE_FROM_CONTENT probe.c "int main(void){return 0;}")
if(NOT OK)
  message(FATAL_ERROR "valid probe failed")
endif()
try_compile(BAD SOURCE_FROM_CONTENT broken.c "#error expected_failure" OUTPUT_VARIABLE LOG)
if(BAD OR NOT LOG MATCHES "expected_failure")
  message(FATAL_ERROR "missing negative probe diagnostic")
endif()
add_executable(app main.c other.c)
`),
    '/work/main.c': text.encode(
      'int other(void); int main(void){return other();}',
    ),
    '/work/other.c': text.encode('int other(void){return 33;}'),
  };
  const r = await configure(input);
  console.log('LAB project', r.code, r.stdout, r.stderr.slice(-900));
  if (
    r.code ||
    !r.stdout.includes('identification is Clang') ||
    !r.stdout.includes('ABI info - done')
  )
    throw Error(r.stderr || r.stdout);
  const run = (files) =>
    ninja(['ninja', '-j1', 'app'], [], '/work/build', { ...files });
  const ok = await run(r.files);
  if (ok.code) throw Error(ok.stdout + ok.stderr);
  const elf = ok.files['/work/build/app'];
  const view = new DataView(elf.buffer, elf.byteOffset);
  if (
    view.getUint32(0) !== 0x7f454c46 ||
    view.getUint16(18, true) !== 40 ||
    view.getUint16(16, true) !== 2 ||
    !(view.getUint32(24, true) & 1)
  )
    throw Error('invalid ARM ELF');
  const bad = await run({
    ...r.files,
    '/work/other.c': text.encode('int wrong(void){return 33;}'),
  });
  if (!bad.code || !bad.stdout.includes('undefined symbol: other'))
    throw Error('link failure not propagated ' + bad.stdout);
  return {
    elf: elf.length,
    entry: view.getUint32(24, true),
    negativeLink: bad.code,
  };
}
