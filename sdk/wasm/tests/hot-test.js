// SPDX-License-Identifier: Apache-2.0
export async function test() {
  const staged = location.search === '?staged';
  const url = staged ? './assets/west-wasm/ide-worker.js' : './ide-worker.js';
  const open = () =>
    new Worker(new URL(url, import.meta.url), { type: 'module' });
  let worker = open();
  const project = {
    board: 'robomaster_board_c',
    app: 'sample',
    family: true,
    compressed: staged,
    revision: 'test-v1',
    files: {
      'CMakeLists.txt':
        'cmake_minimum_required(VERSION 3.20.0)\nfind_package(Zephyr REQUIRED HINTS $ENV{ZEPHYR_BASE})\nproject(app)\ntarget_sources(app PRIVATE src/main.c)\n',
      'prj.conf': '',
      'src/main.c':
        '#include <stdio.h>\nint main(void){puts("HOT-A");return 0;}\n',
    },
  };
  async function run(tag, mode) {
    const r = await new Promise((ok, no) => {
      worker.onmessage = ({ data }) => {
        if (!('progress' in data)) ok(data);
      };
      worker.onerror = (e) => no(Error(e.message));
      worker.postMessage(project);
    });
    if (mode === 'failed' && r.error) return;
    if (r.error) throw Error(r.error);
    if (r.mode !== mode || !r.outputs['build/compile_commands.json']?.length)
      throw Error('Unexpected result ' + r.mode + ' ' + mode);
    if (mode === 'incremental' && (r.compiled < 1 || r.compiled > 4))
      throw Error('Unexpected compilation count ' + r.compiled);
    const bin = r.outputs['build/zephyr/zephyr.bin'];
    if (!new TextDecoder().decode(bin).includes(tag))
      throw Error('stale ' + tag);
    console.log(
      'LAB measured',
      r.mode,
      r.hits,
      r.compiled,
      Math.round(r.ms),
      tag,
      bin.length,
    );
    if (
      project.files['prj.conf'] &&
      !new TextDecoder()
        .decode(r.outputs['build/zephyr/.config'])
        .includes('CONFIG_MAIN_STACK_SIZE=4096')
    )
      throw Error('stale config');
    return bin;
  }
  await run('HOT-A', 'full');
  const src = 'src/main.c',
    initial = project.files[src];
  project.files[src] = initial.replace('HOT-A', 'HOT-B');
  await run('HOT-B', 'incremental');
  await run('HOT-B', 'unchanged');
  worker.terminate();
  worker = open();
  await run('HOT-B', 'prewarmed');
  project.files[src] = initial.replace('HOT-A', 'HOT-C');
  await run('HOT-C', 'incremental');
  project.files[src] = 'invalid syntax';
  await run('', 'failed');
  project.files[src] = initial.replace('HOT-A', 'HOT-D');
  const hot = await run('HOT-D', 'incremental');
  project.pristine = true;
  const clean = await run('HOT-D', 'full');
  if (clean.length !== hot.length || clean.some((b, i) => b !== hot[i]))
    throw Error('pristine mismatch');
  project.pristine = false;
  project.files['prj.conf'] = 'CONFIG_MAIN_STACK_SIZE=4096\n';
  await run('HOT-D', 'full');
  worker.terminate();
  return { isolated: crossOriginIsolated };
}
