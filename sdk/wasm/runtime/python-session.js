// SPDX-License-Identifier: Apache-2.0
// One interpreter per configuration. SDK sources are immutable and
// generated files live under /work/build. Serialize access to the interpreter.
export function pythonSession() {
  const child = new Worker(new URL('./process-child.js', import.meta.url), {
    type: 'module',
  });
  let pending = new Promise((resolve, reject) => {
    child.onmessage = ({ data }) =>
      data.error ? reject(Error(data.error)) : resolve();
    child.onerror = (e) => reject(Error(e.message));
    child.postMessage({ tool: 'preload', env: [], persistent: true });
  });
  // Startup can fail before CMake makes its first request.
  pending.catch(() => {});
  let started = false;
  let lastError = '';
  function run(request, files, dirs) {
    pending = pending.then(
      () =>
        new Promise((resolve, reject) => {
          const inputs = {};
          const isr =
            request.argv[1] === '/work/zephyr/scripts/build/gen_isr_tables.py';
          const priority =
            request.argv[1] ===
            '/work/zephyr/scripts/build/check_init_priorities.py';
          for (const path in files) {
            if (
              priority &&
              path.startsWith('/work/build/') &&
              !path.endsWith('/zephyr.elf') &&
              !path.endsWith('/edt.pickle')
            )
              continue;
            if (
              isr &&
              path.startsWith('/work/build/') &&
              !path.endsWith('/zephyr_pre0.elf')
            )
              continue;
            if (path.startsWith(started ? '/work/build/' : '/work/'))
              inputs[path] = files[path];
          }
          child.onmessage = ({ data }) => {
            if (data.error) return reject(Error(data.error));
            if (data.code && data.stderr) lastError = data.stderr.slice(-3000);
            resolve(data);
          };
          child.onerror = (e) => reject(Error(e.message));
          child.postMessage({
            ...request,
            tool: 'python3',
            files: inputs,
            dirs,
            persistent: true,
          });
          started = true;
        }),
    );
    return pending;
  }
  return {
    run,
    get lastError() {
      return lastError;
    },
    get started() {
      return started;
    },
    close: () => child.terminate(),
  };
}
