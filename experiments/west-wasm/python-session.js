// SPDX-License-Identifier: Apache-2.0
// Only used by the fixed Board C fixture. Source inputs are immutable and
// generated files live under /work/build. Serialize access to the interpreter.
export function pythonSession() {
  const child = new Worker('./process-child.js', { type: 'module' });
  let pending = new Promise((resolve, reject) => {
    child.onmessage = ({ data }) =>
      data.error ? reject(Error(data.error)) : resolve();
    child.onerror = (e) => reject(Error(e.message));
    child.postMessage({ tool: 'preload', env: [], persistent: true });
  });
  // Startup can fail before CMake makes its first request.
  pending.catch(() => {});
  let started = false;
  function run(request, files, dirs) {
    pending = pending.then(
      () =>
        new Promise((resolve, reject) => {
          const inputs = {};
          for (const path in files) {
            if (path.startsWith(started ? '/work/build/' : '/work/'))
              inputs[path] = files[path];
          }
          child.onmessage = ({ data }) =>
            data.error ? reject(Error(data.error)) : resolve(data);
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
    get started() {
      return started;
    },
    close: () => child.terminate(),
  };
}
