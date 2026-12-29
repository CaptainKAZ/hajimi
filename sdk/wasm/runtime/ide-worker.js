// SPDX-License-Identifier: Apache-2.0
import { build } from './board-c.js';
import { pythonSession } from './python-session.js';
import { hotObjects } from './hot-objects.js';
import { llvmModule } from './arm.js';

let state;
let cachedSeed;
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
    if (!/\.(c|S|h|hpp|inc|inl)$/.test(path)) return;
    // Config and generated headers may be inputs to Python or CMake too.
    if (!/\.(c|S)$/.test(path) && (!/^(src|include)\//.test(path) ||
        ![...old.entries.values()].some((deps) => deps.includes(project.root + '/' + path)))) return;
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
async function readSeed(project) {
  if (!project.seedHash || project.pristine || project.sysbuild || project.dryRun ||
      !/^[a-z0-9_-]+$/i.test(project.board)) return;
  const cacheKey = project.board + ':' + project.seedHash;
  if (cachedSeed?.key === cacheKey && cachedSeed.seed.revision === project.revision) {
    return { ...cachedSeed.seed, id: project.id };
  }
  try {
    const url = new URL('./seed-' + project.board + '.json.gz', import.meta.url);
    const response = await fetch(url, { cache: 'force-cache', signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw Error('HTTP ' + response.status);
    const bytes = await response.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hex = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    if (hex !== project.seedHash) throw Error('SHA-256 mismatch');
    const seed = await new Response(new Blob([bytes]).stream()
      .pipeThrough(new DecompressionStream('gzip'))).json();
    if (!project.revision || seed.revision !== project.revision) throw Error('SDK revision mismatch');
    if (seed.board !== project.board) throw Error('Board mismatch');
    for (const [p, value] of Object.entries(seed.snapshot)) {
      if (!p.startsWith('/work/build/')) throw Error('Invalid seed path');
      seed.snapshot[p] = Uint8Array.fromBase64
        ? Uint8Array.fromBase64(value)
        : Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
    }
    seed.entries = new Map(seed.entries);
    cachedSeed = { key: cacheKey, seed };
    return { ...seed, id: project.id };
  } catch (err) {
    project.progress('预热包不可用，执行正常构建: ' + err);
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
  let changed = project.dryRun ? undefined : edits(old, project);
  if (changed && changed.size === 0) {
    return {
      outputs: old.outputs,
      mode: saved ? 'prewarmed' : 'unchanged',
      hits: old.entries.size,
      compiled: 0,
      ms: performance.now() - start,
    };
  }
  let base = changed ? old : undefined;
  const seed = !base && await readSeed(project);
  if (seed) {
    const canAdoptSeedGraph = !project.flags?.length && !Object.keys(project.overrides ?? {}).length;
    changed = canAdoptSeedGraph ? edits(seed, project) : undefined;
    if (changed) {
      // Never ship a sample application's firmware. Recompile application sources,
      // regenerate ISR tables and link, even for an unmodified stock template.
      for (const path of Object.keys(project.files))
        if (/\.(c|S)$/.test(path)) changed.add(path);
      base = seed;
      project.progress('复用板卡 Ninja 预热快照');
    } else project.progress('重新配置，按编译命令与依赖验证预热对象');
  }
  if (state && base !== state) {
    state.python?.close();
    state = undefined;
  }
  const python = base?.python ?? pythonSession();
  const actions = project.exportSeed ? {} : undefined;
  const cache = hotObjects(base?.entries, actions, !base && seed, project.overrides);
  llvmModule().catch(() => {});
  try {
    const cores = navigator.hardwareConcurrency || 1;
    const jobs = project.jobs ?? Math.min(cores, 12);
    if (!Number.isInteger(jobs) || jobs < 1 || jobs > 32) throw Error('Invalid Ninja parallelism');
    project.progress('Ninja -j' + jobs + ' · 浏览器报告 ' + cores + ' 个逻辑线程');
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
    if (actions) {
      python.close();
      return { seed: { ...data, outputs: undefined, id: undefined, actions, board: project.board, revision: project.revision } };
    }
    await checkpoint(project, data);
    state = { ...data, configured, python };
    return {
      outputs,
      mode: seed && base === seed ? 'seeded' : changed ? 'incremental' : 'full',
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
