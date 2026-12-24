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
export function hotObjects(previous = new Map()) {
  const entries = new Map();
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
              changed.has(p) ||
              !files[p] ||
              p === '/work/build/zephyr/isr_tables.c',
          )
        ) {
          delete files[path];
        } else {
          entries.set(path, inputs);
          hits++;
        }
      }
    },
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
      entries.set(absolute(cwd, words[words.indexOf('-o') + 1]), paths);
    },
  };
}
