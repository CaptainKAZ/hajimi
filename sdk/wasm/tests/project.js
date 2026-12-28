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
set(CMAKE_USER_MAKE_RULES_OVERRIDE_C /work/archives.cmake)
set(CMAKE_C_LINK_EXECUTABLE "<CMAKE_C_COMPILER> -nostdlib -fuse-ld=lld -Wl,-e,main -Wl,--gc-sections <OBJECTS> <LINK_LIBRARIES> -o <TARGET>")
`),
    '/work/archives.cmake': text.encode(
      'set(CMAKE_C_CREATE_STATIC_LIBRARY "/usr/bin/llvm-ar rcs <TARGET> <OBJECTS>")',
    ),
    '/work/simple-main.c': text.encode('int main(void) { return 0; }'),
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
set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)
try_compile(ARCHIVE_OK "/work/build/libtest" "/work/simple-main.c" COMPILE_DEFINITIONS "-Werror=attributes" OUTPUT_VARIABLE ARCHIVE_LOG)
if(NOT ARCHIVE_OK)
  message(FATAL_ERROR "static library probe failed: \${ARCHIVE_LOG}")
endif()
add_library(other STATIC other.c)
target_include_directories(other PRIVATE "headers with spaces")
add_executable(app main.c)
target_link_libraries(app PRIVATE other)
add_custom_command(TARGET app POST_BUILD COMMAND /usr/bin/llvm-objcopy -O binary app app.bin VERBATIM)
`),
    '/work/main.c': text.encode(
      'int other(void); int main(void){return other();}',
    ),
    '/work/other.c': text.encode(
      '#include "value.h"\nint other(void){return VALUE;}',
    ),
    '/work/headers with spaces/value.h': text.encode('#define VALUE 33\n'),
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
  const archive = ok.files['/work/build/libother.a'];
  if (!archive || new TextDecoder().decode(archive.slice(0, 8)) !== '!<arch>\n')
    throw Error('invalid archive');
  const bin = ok.files['/work/build/app.bin'];
  if (!bin?.length) throw Error('missing binary');
  const bad = await run({
    ...r.files,
    '/work/other.c': text.encode('int wrong(void){return 33;}'),
  });
  if (!bad.code || !bad.stdout.includes('undefined symbol: other'))
    throw Error('link failure not propagated ' + bad.stdout);
  return {
    archive: archive.length,
    bin: bin.length,
    elf: elf.length,
    entry: view.getUint32(24, true),
    negativeLink: bad.code,
  };
}
