// SPDX-License-Identifier: Apache-2.0
// Scoped to one successful configuration and one immutable source bundle.
function absolute(cwd, path) {
  const parts = [];
  for (const p of (path.startsWith('/') ? path : cwd + '/' + path).split('/')) {
    if (!p || p === '.') continue;
    if (p === '..') parts.pop();
    else parts.push(p);
  }
  return '/' + parts.join('/');
}
export function hotObjects(previous = new Map(), actions, seed) {
  const entries = new Map();
  const compared = new Map();
  function matches(path, files) {
    // SDK sources are immutable within a verified pack. Generated files must
    // match byte for byte. Never trust the seed application's own inputs.
    if (path.startsWith('/work/mambo/hajimi_app/') || !files[path]) return false;
    if (!path.startsWith('/work/build/')) return true;
    const a = seed.snapshot[path], b = files[path];
    if (compared.get(path) === b) return true;
    if (!a || a.length !== b.length || !a.every((v, i) => v === b[i])) return false;
    compared.set(path, b);
    return true;
  }
  let compiled = 0,
    hits = 0;
  return {
    entries,
    warm: previous.size > 0,
    restore(snapshot, files, changed) {
      Object.assign(files, snapshot);
      // WASI timestamps cannot distinguish edits. Drop untracked objects and
      // ELF-derived sources so Ninja reruns both links and ISR generation.
      for (const path of Object.keys(snapshot)) {
        if (path.endsWith('/isr_tables.c') || path.endsWith('/linker.cmd'))
          delete files[path];
        if (!path.endsWith('.obj')) continue;
        const inputs = previous.get(path);
        if (
          !inputs ||
          inputs.some(
            (p) =>
              changed.has(p) || !files[p] || p.endsWith('/zephyr/isr_tables.c'),
          )
        ) {
          delete files[path];
        } else {
          entries.set(path, inputs);
          hits++;
        }
      }
    },
    lookup: seed ? (cwd, words, files) => {
      const obj = absolute(cwd, words[words.indexOf('-o') + 1]);
      const dep = absolute(cwd, words[words.indexOf('-MF') + 1]);
      const inputs = seed.entries.get(obj);
      // Restrict cross-graph reuse to SDK-owned Picolibc translation units.
      if (!obj.startsWith('/work/build/modules/picolibc/') ||
          !words.at(-1).startsWith('/work/modules/lib/picolibc/') ||
          seed.actions[obj] !== JSON.stringify([cwd, words]) ||
          !inputs?.every((p) => matches(p, files)) ||
          !seed.snapshot[obj] || !seed.snapshot[dep]) return;
      entries.set(obj, inputs);
      hits++;
      return { code: 0, stdout: '', stderr: '',
        files: { [obj]: seed.snapshot[obj], [dep]: seed.snapshot[dep] } };
    } : undefined,
    stats() {
      return { hits, compiled };
    },
    record(cwd, words, files, outputs) {
      compiled++;
      const dep = outputs[absolute(cwd, words[words.indexOf('-MF') + 1])];
      if (!dep || !outputs[absolute(cwd, words[words.indexOf('-o') + 1])])
        return;
      const rule = new TextDecoder().decode(dep).replace(/\\\r?\n/g, ' ');
      const colon = rule.indexOf(':');
      if (colon < 0) return;
      const rhs = rule.slice(colon + 1).trim();
      // Unrecognized Make syntax falls back to an ordinary compile.
      if (!rhs || /[\\$#:\n]/.test(rhs)) return;
      const paths = rhs.split(/\s+/).map((p) => absolute(cwd, p));
      if (
        !paths.includes(absolute(cwd, words.at(-1))) ||
        paths.some((p) => !files[p])
      )
        return;
      const obj = absolute(cwd, words[words.indexOf('-o') + 1]);
      entries.set(obj, paths);
      if (actions) actions[obj] = JSON.stringify([cwd, words]);
    },
  };
}
