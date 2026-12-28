// SPDX-License-Identifier: Apache-2.0
import { build } from './board-c.js';
import { pythonSession } from './python-session.js';
import { hotObjects } from './hot-objects.js';
import { llvmModule } from './arm.js';

let state;
function validate(path) {
  if (
    !path ||
    path
      .split('/')
      .some(
        (p) =>
          !p ||
          ['.', '..', '__proto__', 'prototype', 'constructor'].includes(p),
      ) ||
    /[\\\x00-\x1f]/.test(path)
  )
    throw Error('Invalid workspace path ' + path);
}
function edits(old, project) {
  if (!old || project.pristine || old.id !== project.id) return;
  const files = Object.keys(project.files);
  if (files.length !== Object.keys(old.files).length) return;
  const changed = new Set();
  for (const path of files) {
    if (!Object.hasOwn(old.files, path)) return;
    if (old.files[path] === project.files[path]) continue;
    if (!/\.(c|S)$/.test(path)) return;
    changed.add(path);
  }
  return changed;
}
// Persist application inputs, dependency paths and generated files. The SDK
// itself is fetched again by revision when a reopened project changes.
async function checkpoint(project, value) {
  if (!project.revision) return;
  let db;
  try {
    db = await new Promise((ok, no) => {
      const req = indexedDB.open('hajimi-ninja', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('projects');
      req.onsuccess = () => ok(req.result);
      req.onerror = () => no(req.error);
    });
    const key = [project.board, project.app];
    return await new Promise((ok, no) => {
      const tx = db.transaction('projects', value ? 'readwrite' : 'readonly');
      const store = tx.objectStore('projects');
      const op = value ? store.put(value, key) : store.get(key);
      tx.oncomplete = () => ok(op.result);
      tx.onabort = () => no(tx.error);
    });
  } catch (error) {
    console.warn('Ninja cache unavailable', String(error));
  } finally {
    db?.close();
  }
}
async function run(project) {
  const start = performance.now();
  if (!project.files['CMakeLists.txt'])
    throw Error('Missing application CMakeLists.txt');
  for (const path of Object.keys(project.files)) validate(path);
  for (const path of Object.keys(project.overrides ?? {})) {
    validate(path);
    if (!/^(mambo|zephyr|modules)\//.test(path))
      throw Error('Invalid SDK override ' + path);
  }
  project.root = '/work/mambo/hajimi_app';
  project.id = JSON.stringify([
    project.board,
    project.app,
    project.revision,
    project.family,
    project.sysbuild,
    project.flags,
    project.overrides,
  ]);
  project.progress = (message) => postMessage({ progress: message });
  project.progress('检查 Ninja 快照');
  const saved =
    !project.pristine && state?.id !== project.id
      ? await checkpoint(project)
      : undefined;
  const old = saved ?? state;
  const changed = project.dryRun ? undefined : edits(old, project);
  if (changed && changed.size === 0) {
    return {
      outputs: old.outputs,
      mode: saved ? 'prewarmed' : 'unchanged',
      hits: old.entries.size,
      compiled: 0,
      ms: performance.now() - start,
    };
  }
  const base = changed ? old : undefined;
  if (state && base !== state) {
    state.python?.close();
    state = undefined;
  }
  const python = base?.python ?? pythonSession();
  const cache = hotObjects(base?.entries);
  llvmModule().catch(() => {});
  try {
    const jobs = navigator.hardwareConcurrency >= 16 ? 16 : 8;
    const { outputs, configured, plan } = await build(true, jobs, python, false, {
      ...project,
      previous: base?.configured,
      snapshot: base?.snapshot,
      dirs: base?.dirs,
      plan: base?.plan,
      changed,
      cache,
    });
    if (project.dryRun) {
      python.close();
      return { mode: 'dry-run', plan, outputs, hits: 0, compiled: 0, ms: performance.now() - start };
    }
    const data = {
      outputs,
      snapshot: cache.snapshot,
      entries: cache.entries,
      files: project.files,
      id: project.id,
      dirs: configured.r.dirs,
      plan: configured.plan,
    };
    project.progress('保存构建快照');
    await checkpoint(project, data);
    state = { ...data, configured, python };
    return {
      outputs,
      mode: changed ? 'incremental' : 'full',
      ...cache.stats(),
      ms: performance.now() - start,
    };
  } catch (e) {
    python.close();
    if (state) state.python = undefined;
    throw e;
  }
}
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue
    .then(() => navigator.locks
      ? navigator.locks.request('hajimi-ninja:' + JSON.stringify([data.board, data.app]), () => run(data))
      : run(data))
    .then(
      (result) => postMessage(result),
      (e) => postMessage({ error: String(e) }),
    );
};
