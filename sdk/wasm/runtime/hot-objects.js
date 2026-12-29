// SPDX-License-Identifier: Apache-2.0
// Scoped to one successful configuration and one immutable source bundle.
const decoder = new TextDecoder();

function absolute(cwd, path) {
  const parts = [];
  for (const p of (path.startsWith('/') ? path : cwd + '/' + path).split('/')) {
    if (!p || p === '.') continue;
    if (p === '..') parts.pop();
    else parts.push(p);
  }
  return '/' + parts.join('/');
}

function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, ' ');
}

function parseAutoconfMacros(bytes) {
  if (!(bytes instanceof Uint8Array)) return null;
  const clean = stripComments(decoder.decode(bytes));
  const macros = new Map();
  let sawLine = false;
  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = /^#define\s+(CONFIG_[A-Za-z0-9_]+)(?:\s+(.*))?$/.exec(line);
    if (!m) return null;
    sawLine = true;
    macros.set(m[1], (m[2] ?? '').trim());
  }
  return sawLine ? macros : null;
}

function computeAutoconfDelta(oldBytes, newBytes) {
  const oldMap = parseAutoconfMacros(oldBytes);
  const newMap = parseAutoconfMacros(newBytes);
  if (!oldMap || !newMap) return null;
  const delta = new Set();
  for (const [k, v] of oldMap) {
    if (!newMap.has(k) || newMap.get(k) !== v) delta.add(k);
  }
  for (const [k] of newMap) {
    if (!oldMap.has(k)) delta.add(k);
  }
  return delta;
}

function extractConfigUsageFromText(rawText) {
  const text = stripComments(rawText);
  if (!text.includes('CONFIG')) {
    return { wildcard: false, exact: null, prefixes: null };
  }
  if (/\bC(?:O(?:N(?:F(?:I(?:G)?)?)?)?)?\s*##/.test(text)) {
    return { wildcard: true, exact: null, prefixes: null };
  }
  const exact = new Set();
  const prefixes = [];
  const re = /\b(CONFIG_[A-Za-z0-9_]*)(\s*##)?/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const tok = m[1];
    const hasPaste = Boolean(m[2]);
    if (tok === 'CONFIG_') {
      return { wildcard: true, exact: null, prefixes: null };
    }
    if (hasPaste || tok.endsWith('_')) {
      prefixes.push(tok);
    } else {
      exact.add(tok);
    }
  }
  return {
    wildcard: false,
    exact: exact.size > 0 ? exact : null,
    prefixes: prefixes.length > 0 ? prefixes : null,
  };
}

function usageTouchesDelta(usage, delta) {
  if (usage.wildcard) return true;
  if (!usage.exact && !usage.prefixes) return false;
  for (const macro of delta) {
    if (usage.exact?.has(macro)) return true;
    if (usage.prefixes?.some((pre) => macro.startsWith(pre))) return true;
  }
  return false;
}

export function hotObjects(previous = new Map(), actions, seed, overrides) {
  const entries = new Map();
  const compared = new Map();
  const autoconfDeltas = new Map();
  const configUsageByFile = new Map();
  const overriddenPaths = new Set(
    Object.keys(overrides ?? {}).map((k) => '/work/' + k.replace(/^\/+/, ''))
  );

  function getFileConfigUsage(path, bytes) {
    const cached = configUsageByFile.get(path);
    if (cached && cached.bytes === bytes) return cached.usage;
    const rawText = typeof bytes === 'string' ? bytes : decoder.decode(bytes);
    const usage = extractConfigUsageFromText(rawText);
    configUsageByFile.set(path, { bytes, usage });
    return usage;
  }

  function getAutoconfDelta(path, b) {
    const cached = autoconfDeltas.get(path);
    if (cached && cached.bytes === b) return cached.delta;
    const delta = computeAutoconfDelta(seed.snapshot[path], b);
    autoconfDeltas.set(path, { bytes: b, delta });
    return delta;
  }

  function matches(path, files, allInputs, words) {
    // SDK sources are immutable within a verified pack. Generated files must
    // match byte for byte unless an autoconf.h diff only touches unreferenced
    // CONFIG_* symbols. Never trust the seed application's or overridden inputs.
    if (
      path.startsWith('/work/mambo/hajimi_app/') ||
      overriddenPaths.has(path) ||
      !files[path]
    ) {
      return false;
    }
    if (!path.startsWith('/work/build/')) return true;
    const a = seed.snapshot[path], b = files[path];
    if (compared.get(path) === b) return true;
    if (a && a.length === b.length && a.every((v, i) => v === b[i])) {
      compared.set(path, b);
      return true;
    }
    if (!path.endsWith('/autoconf.h') || !a) return false;
    const delta = getAutoconfDelta(path, b);
    if (!delta) return false;
    if (delta.size === 0) {
      compared.set(path, b);
      return true;
    }
    const cmdUsage = extractConfigUsageFromText(words.join(' '));
    if (usageTouchesDelta(cmdUsage, delta)) return false;
    for (const dep of allInputs) {
      if (dep === path) continue;
      const depBytes = files[dep];
      if (!depBytes) return false;
      if (usageTouchesDelta(getFileConfigUsage(dep, depBytes), delta)) {
        return false;
      }
    }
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
      const oIdx = words.indexOf('-o');
      const mfIdx = words.indexOf('-MF');
      const srcRaw = words.at(-1);
      if (oIdx < 0 || mfIdx < 0 || !srcRaw) return;
      const obj = absolute(cwd, words[oIdx + 1]);
      const dep = absolute(cwd, words[mfIdx + 1]);
      const src = absolute(cwd, srcRaw);
      const inputs = seed.entries.get(obj);
      // Reuse any verified non-application SDK translation unit whose command
      // and effective preprocessor/header inputs match.
      if (
        obj.startsWith('/work/build/CMakeFiles/app.dir/') ||
        src.startsWith('/work/mambo/hajimi_app/') ||
        obj.endsWith('/isr_tables.c.obj') ||
        src.endsWith('/isr_tables.c') ||
        overriddenPaths.has(src) ||
        seed.actions[obj] !== JSON.stringify([cwd, words]) ||
        !inputs?.length ||
        inputs.some((p) => p.endsWith('/isr_tables.c')) ||
        !inputs.every((p) => matches(p, files, inputs, words)) ||
        !seed.snapshot[obj] ||
        !seed.snapshot[dep]
      ) {
        return;
      }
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
      const rule = decoder.decode(dep).replace(/\\\r?\n/g, ' ');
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
