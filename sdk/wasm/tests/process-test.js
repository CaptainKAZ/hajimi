// SPDX-License-Identifier: Apache-2.0
import { cmake } from './process-host.js';
export async function test() {
  const src = await (await fetch('./process-test.cmake')).text();
  console.log('LAB COI', crossOriginIsolated);
  const run = async (text) =>
    cmake(
      [
        '-S',
        '/work',
        '-B',
        '/work/build',
        '-G',
        'Ninja',
        '-DCMAKE_MAKE_PROGRAM=/usr/bin/ninja',
      ],
      {},
      '/work',
      { '/work/CMakeLists.txt': new TextEncoder().encode(text) },
    );
  const r = await run(src);
  console.log('LAB cmake', r.code, r.stdout, r.stderr);
  if (
    r.code !== 0 ||
    !r.files['/work/build/build.ninja'] ||
    r.stdout.split('PASS').length !== 6
  )
    throw Error(r.stderr || 'missing graph or assertions');
  const bad = await run(
    'cmake_minimum_required(VERSION 3.20)\nproject(bad NONE)\nexecute_process(COMMAND /no/such/tool COMMAND_ERROR_IS_FATAL ANY)\n',
  );
  if (!bad.code || !bad.stderr.includes('No such file'))
    throw Error('fatal not propagated ' + bad.stderr);
  return {
    configure: r.code,
    graphBytes: r.files['/work/build/build.ninja'].length,
    fatal: bad.code,
  };
}
