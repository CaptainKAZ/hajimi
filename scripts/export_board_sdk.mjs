#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * Export optional editor metadata from a standard Zephyr/Mambo west workspace.
 *
 * Usage:
 *   node export_board_sdk.mjs --workspace <dir> --board <board> --out <dir>
 *     [--build-dir <dir>]
 *
 * Outputs (each gzipped artifact strictly < 25 MB for Cloudflare Pages & GitHub Pages):
 *   - manifest.json
 *   - sdk-sources.json.gz     (Tier-2: headers, generated headers, linker.cmd, low-level .c/.S)
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';


const MAX_ARTIFACT_BYTES = 25 * 1024 * 1024;

const HEADER_EXTS = new Set(['.h', '.hpp', '.inc', '.def', '.inl']);
const SOURCE_EXTS = new Set(['.c', '.S', '.s']);
const LOW_LEVEL_SEGMENTS = [
  '/zephyr/',
  '/modules/',
  '/mambo/drivers/',
  '/mambo/lib/',
  '/mambo/boards/',
];

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const eq = token.indexOf('=');
    if (eq !== -1) {
      args[token.slice(2, eq)] = token.slice(eq + 1);
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      args[token.slice(2)] = argv[++i];
    } else {
      args[token.slice(2)] = 'true';
    }
  }
  return args;
}

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function assertUnderLimit(filePath, bytes) {
  if (bytes >= MAX_ARTIFACT_BYTES) {
    throw new Error(
      `Artifact exceeds 25 MB platform limit: ${filePath} (${(bytes / 1024 / 1024).toFixed(2)} MB)`,
    );
  }
}

function writeGzipDeterministic(filePath, data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const gz = zlib.gzipSync(buf, { level: 9, mtime: 0 });
  assertUnderLimit(filePath, gz.length);
  fs.writeFileSync(filePath, gz);
  return { size: gz.length, rawSize: buf.length, sha256: sha256Hex(gz) };
}

function splitCommandLine(cmd) {
  const tokens = [];
  let current = '';
  let quote = null;
  let escape = false;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (escape) {
      current += ch;
      escape = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escape = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

function findBoardYml(workspace, board) {
  const roots = [path.join(workspace, 'mambo', 'boards'), path.join(workspace, 'boards')];
  const stack = roots.filter((r) => fs.existsSync(r));
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        stack.push(full);
      } else if (ent.name === 'board.yml' && path.basename(dir) === board) {
        return full;
      }
    }
  }
  return null;
}

function parseBoardInfo(workspace, buildDir, board) {
  let fullName = board;
  let vendor = 'unknown';
  let soc = 'unknown';
  const boardYml = findBoardYml(workspace, board);
  if (boardYml) {
    const text = fs.readFileSync(boardYml, 'utf8');
    const fnMatch = text.match(/^\s*full_name:\s*(.+)$/m);
    const vendorMatch = text.match(/^\s*vendor:\s*(.+)$/m);
    const socMatch = text.match(/^\s*-\s*name:\s*(.+)$/m);
    if (fnMatch) fullName = fnMatch[1].trim().replace(/^['"]|['"]$/g, '');
    if (vendorMatch) vendor = vendorMatch[1].trim().replace(/^['"]|['"]$/g, '');
    if (socMatch) soc = socMatch[1].trim().replace(/^['"]|['"]$/g, '');
  }

  let flashBase = '0x08000000';
  const dotConfig = path.join(buildDir, 'zephyr', '.config');
  if (fs.existsSync(dotConfig)) {
    const cfg = fs.readFileSync(dotConfig, 'utf8');
    const baseMatch = cfg.match(/^CONFIG_FLASH_BASE_ADDRESS=(0x[0-9a-fA-F]+)/m);
    if (baseMatch) flashBase = baseMatch[1];
  }

  return { board, fullName, vendor, mcu: soc, flashBase };
}

function makeVirtualPathMapper(workspace, buildDir, externalIncMappings = []) {
  const wsPosix = toPosix(path.resolve(workspace)).replace(/\/+$/, '');
  const buildPosix = toPosix(path.resolve(buildDir)).replace(/\/+$/, '');
  const extNormalized = externalIncMappings.map((m) => ({
    real: toPosix(path.resolve(m.real)).replace(/\/+$/, ''),
    virtual: m.virtual.replace(/\/+$/, ''),
  }));

  return function toVirtual(rawPath) {
    if (!rawPath) return rawPath;
    const resolved = toPosix(path.resolve(rawPath));
    if (resolved === buildPosix || resolved.startsWith(`${buildPosix}/`)) {
      return `/sdk/build${resolved.slice(buildPosix.length)}`;
    }
    if (resolved === wsPosix || resolved.startsWith(`${wsPosix}/`)) {
      return `/workspace${resolved.slice(wsPosix.length)}`;
    }
    for (const m of extNormalized) {
      if (resolved === m.real || resolved.startsWith(`${m.real}/`)) {
        return `${m.virtual}${resolved.slice(m.real.length)}`;
      }
    }
    return null;
  };
}

function isConfigPicolibc(buildDir, compileEntries) {
  const dotConfig = path.join(buildDir, 'zephyr', '.config');
  if (fs.existsSync(dotConfig)) {
    const cfg = fs.readFileSync(dotConfig, 'utf8');
    if (/^CONFIG_PICOLIBC=y\b/m.test(cfg)) return true;
  }
  return compileEntries.some((e) => {
    const cmd = Array.isArray(e?.arguments) ? e.arguments.join(' ') : (e?.command || '');
    return cmd.includes('picolibc');
  });
}

function safeRealpath(dirPath) {
  try {
    return fs.realpathSync(dirPath);
  } catch {
    return path.resolve(dirPath);
  }
}

function isInsideDir(targetPath, rootDir) {
  const t = toPosix(path.resolve(targetPath)).replace(/\/+$/, '');
  const r = toPosix(path.resolve(rootDir)).replace(/\/+$/, '');
  return t === r || t.startsWith(`${r}/`);
}

function isGccPrivateIncludeDir(dirPath) {
  return toPosix(dirPath).includes('/lib/gcc/');
}

function dirHasAnyFile(dirPath) {
  try {
    return fs.statSync(dirPath).isDirectory() && fs.readdirSync(dirPath).length > 0;
  } catch {
    return false;
  }
}

function discoverExternalLibcIncludeDirs(buildDir, compileEntries, workspace) {
  const seenReal = new Set();
  const discovered = [];
  const wsAbs = path.resolve(workspace);
  const buildAbs = path.resolve(buildDir);
  const usePicolibc = isConfigPicolibc(buildDir, compileEntries);

  const firstCompiler = compileEntries[0]?.arguments?.[0] || splitCommandLine(compileEntries[0]?.command || '')[0];
  const toolchainRoot =
    firstCompiler && path.isAbsolute(firstCompiler)
      ? path.resolve(path.dirname(firstCompiler), '..')
      : null;

  const tryAdd = (rawDir) => {
    if (!rawDir) return;
    const abs = path.resolve(rawDir);
    if (isGccPrivateIncludeDir(abs)) return;
    if (isInsideDir(abs, wsAbs) || isInsideDir(abs, buildAbs)) return;
    if (!dirHasAnyFile(abs)) return;
    const canon = safeRealpath(abs);
    if (isGccPrivateIncludeDir(canon) || seenReal.has(canon)) return;
    seenReal.add(canon);
    discovered.push({
      real: abs,
      virtual: `/sdk/libc/inc${discovered.length}`,
    });
  };

  // 1. External -isystem / -I directories appearing in compile_commands.json
  for (const entry of compileEntries) {
    const baseDir = entry.directory || process.cwd();
    const tokens = Array.isArray(entry.arguments) ? entry.arguments : splitCommandLine(entry.command || '');
    for (let i = 1; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok === '-isystem' && i + 1 < tokens.length) {
        tryAdd(path.resolve(baseDir, tokens[++i]));
      } else if (tok.startsWith('-isystem') && tok.length > 8) {
        tryAdd(path.resolve(baseDir, tok.slice(8)));
      } else if (tok === '-I' && i + 1 < tokens.length) {
        tryAdd(path.resolve(baseDir, tokens[++i]));
      } else if (tok.startsWith('-I') && tok.length > 2) {
        tryAdd(path.resolve(baseDir, tok.slice(2)));
      }
    }
  }

  // 2. Zephyr SDK built-in picolibc headers (skip sys-include duplicate if picolibc/include already has string.h)
  const hasStringHInDiscovered = () =>
    fs.existsSync(path.join(buildDir, 'modules', 'picolibc', 'picolibc', 'include', 'string.h')) ||
    discovered.some((m) => fs.existsSync(path.join(m.real, 'string.h')));

  if (usePicolibc && toolchainRoot) {
    tryAdd(path.join(toolchainRoot, 'picolibc', 'include'));
    if (!hasStringHInDiscovered()) {
      tryAdd(path.join(toolchainRoot, 'picolibc', 'arm-zephyr-eabi', 'sys-include'));
    }
  }

  // 3. Probe --sysroot=<dir> candidates only if string.h is still missing
  if (!hasStringHInDiscovered()) {
    for (const entry of compileEntries) {
      const tokens = Array.isArray(entry.arguments) ? entry.arguments : splitCommandLine(entry.command || '');
      for (const tok of tokens) {
        if (tok.startsWith('--sysroot=')) {
          const sysroot = tok.slice('--sysroot='.length);
          if (usePicolibc) tryAdd(path.join(sysroot, 'picolibc', 'include'));
          if (!usePicolibc) tryAdd(path.join(sysroot, 'include'));
        }
      }
    }
  }

  // 4. Fallback to toolchain arm-zephyr-eabi/include if no string.h found anywhere yet
  if (!hasStringHInDiscovered() && toolchainRoot) {
    tryAdd(path.join(toolchainRoot, 'arm-zephyr-eabi', 'include'));
  }

  return discovered;
}

function normalizeFlagToken(token, baseDir, mapToVirtual) {
  const resolveAndMap = (p) => {
    const abs = path.isAbsolute(p) ? p : path.resolve(baseDir, p);
    return mapToVirtual(abs) || toPosix(abs);
  };

  if (token.startsWith('-I') && token.length > 2) {
    return `-I${resolveAndMap(token.slice(2))}`;
  }
  if (token.startsWith('-isystem') && token.length > 8) {
    return `-isystem${resolveAndMap(token.slice(8))}`;
  }
  if (token.startsWith('-imacros') && token.length > 8) {
    return `-imacros${resolveAndMap(token.slice(8))}`;
  }
  if (token.startsWith('-include') && token.length > 8) {
    return `-include${resolveAndMap(token.slice(8))}`;
  }
  return token;
}

function parseCompileEntry(entry, mapToVirtual) {
  const baseDir = entry.directory || process.cwd();
  const tokens = Array.isArray(entry.arguments)
    ? entry.arguments
    : splitCommandLine(entry.command || '');

  const flags = [];
  const defines = [];
  const includes = [];
  const forceIncludes = [];
  const sourceAbs = path.resolve(baseDir, entry.file);

  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === '-c' || tok === '-o' || tok === '-MF' || tok === '-MT' || tok === '-MQ') {
      if (tok !== '-c') i++;
      continue;
    }
    if (tok === '-MD' || tok === '-MMD' || tok === '-MP') continue;
    if (tok === sourceAbs || path.resolve(baseDir, tok) === sourceAbs) continue;
    if (tok === '-D' && i + 1 < tokens.length) {
      defines.push(`-D${tokens[++i]}`);
      continue;
    }
    if (tok.startsWith('-D')) {
      defines.push(tok);
      continue;
    }
    if (tok === '-I' && i + 1 < tokens.length) {
      const incPath = path.resolve(baseDir, tokens[++i]);
      includes.push({ real: incPath, virtual: mapToVirtual(incPath) });
      continue;
    }
    if (tok.startsWith('-I') && tok.length > 2) {
      const incPath = path.resolve(baseDir, tok.slice(2));
      includes.push({ real: incPath, virtual: mapToVirtual(incPath) });
      continue;
    }
    if (tok === '-isystem' && i + 1 < tokens.length) {
      const incPath = path.resolve(baseDir, tokens[++i]);
      includes.push({ real: incPath, virtual: mapToVirtual(incPath), system: true });
      continue;
    }
    if ((tok === '-imacros' || tok === '-include') && i + 1 < tokens.length) {
      const hdrPath = path.resolve(baseDir, tokens[++i]);
      forceIncludes.push({ flag: tok, real: hdrPath, virtual: mapToVirtual(hdrPath) });
      continue;
    }
    if (tok.startsWith('-imacros') || tok.startsWith('-include')) {
      const flag = tok.startsWith('-imacros') ? '-imacros' : '-include';
      const hdrPath = path.resolve(baseDir, tok.slice(flag.length));
      forceIncludes.push({ flag, real: hdrPath, virtual: mapToVirtual(hdrPath) });
      continue;
    }
    if (tok.startsWith('--sysroot=') || tok.startsWith('-fmacro-prefix-map=')) continue;
    if (tok.startsWith('-specs=') || tok.startsWith('-param')) continue;
    // Guard against unquoted spaces in CMake `-o` paths (e.g. "modules/ARES framework/.../foo.c.obj")
    if (/\.(obj|o)$/i.test(tok) && !tok.startsWith('-')) continue;
    if (entry.output && tok.includes('/') && entry.output.includes(tok) && !tok.startsWith('-')) continue;
    flags.push(normalizeFlagToken(tok, baseDir, mapToVirtual));
  }


  return {
    rawOutput: entry.output || '',
    sourceReal: sourceAbs,
    sourceVirtual: mapToVirtual(sourceAbs),
    flags,
    defines,
    includes,
    forceIncludes,
  };
}

function intersectOrdered(lists) {
  if (lists.length === 0) return [];
  const sets = lists.slice(1).map((list) => new Set(list));
  const seen = new Set();
  const out = [];
  for (const item of lists[0]) {
    if (seen.has(item)) continue;
    seen.add(item);
    if (sets.every((s) => s.has(item))) out.push(item);
  }
  return out;
}

function isLowLevelSource(virtualPath) {
  if (!virtualPath) return false;
  if (virtualPath.includes('/samples/') || virtualPath.includes('/tests/')) return false;
  if (virtualPath.endsWith('/main.c')) return false;
  if (virtualPath.startsWith('/sdk/build/')) return true;
  return LOW_LEVEL_SEGMENTS.some((seg) => virtualPath.includes(seg));
}

function sanitizeFlagsForClang(flags) {
  const out = [];
  const skipExact = new Set([
    '-mfp16-format=ieee',
    '-fno-printf-return-value',
    '-fno-reorder-functions',
    '-fconserve-stack',
    '-fno-freestanding',
    '-mthumb-interwork',
    '-fno-defer-pop',
    '-fno-ipa-sra',
    '-fno-tree-scev-cprop',
    '-fno-tree-loop-distribute-patterns',
    '-fno-reorder-blocks',
    '-fno-check-new',
    '-fno-threadsafe-statics',
    '-Werror=implicit-int',
    '-save-temps',
  ]);
  const skipPrefixes = [
    '-save-temps=',
    '--param=',
    '-mfp16-format=',
    '-specs=',
    '--sysroot=',
    '-fmacro-prefix-map=',
    '-ffile-prefix-map=',
    '-fdebug-prefix-map=',
    '-Wlogical-op',
    '-Wduplicated-cond',
    '-Wno-unused-but-set-variable',
    '-falign-functions=',
    '-falign-jumps=',
    '-falign-loops=',
    '-falign-labels=',
    '-fconcepts-diagnostics-depth=',
  ];
  const seenForceInc = new Set();
  for (let i = 0; i < flags.length; i++) {
    const tok = flags[i];
    if (tok === '--param' && i + 1 < flags.length) {
      i++;
      continue;
    }
    if (skipExact.has(tok)) continue;
    if (skipPrefixes.some((p) => tok.startsWith(p))) continue;
    if (tok.startsWith('-imacros') || tok.startsWith('-include')) {
      if (seenForceInc.has(tok)) continue;
      seenForceInc.add(tok);
    }
    out.push(tok);
  }
  return out;
}

function getGitHead(repoDir) {
  if (!repoDir || !fs.existsSync(path.join(repoDir, '.git'))) return null;
  try {
    return execFileSync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

function detectWestPythonDir() {
  for (const py of ['python3', 'python']) {
    try {
      const out = execFileSync(
        py,
        ['-c', 'import os, west; print(os.path.dirname(west.__file__))'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      ).trim();
      if (out && fs.existsSync(out)) return out;
    } catch {
      // try next interpreter
    }
  }
  return null;
}

function detectKconfiglibPythonDir() {
  for (const py of ['python3', 'python']) {
    try {
      const out = execFileSync(
        py,
        ['-c', 'import os, kconfiglib; print(os.path.abspath(kconfiglib.__file__))'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      ).trim();
      if (out && fs.existsSync(out)) {
        if (path.basename(out) === '__init__.py') {
          return { kind: 'dir', path: path.dirname(out) };
        }
        return { kind: 'file', path: out };
      }
    } catch {
      // try next interpreter
    }
  }
  return null;
}

const CORE_DTS_BINDING_SUBDIRS = [
  'base',
  'gpio',
  'spi',
  'i2c',
  'can',
  'serial',
  'pwm',
  'adc',
  'clock',
  'pinctrl',
  'dma',
  'arm',
  'st',
];

function collectPythonInternals(workspace) {
  const pyFiles = {};
  const MAX_PY_FILE_BYTES = 512 * 1024;
  let totalBytes = 0;
  const MAX_TOTAL_BYTES = 8 * 1024 * 1024;

  function addPyFile(realPath, virtualPath) {
    if (totalBytes >= MAX_TOTAL_BYTES) return;
    if (!fs.existsSync(realPath) || pyFiles[virtualPath] !== undefined) return;
    let stat;
    try {
      stat = fs.statSync(realPath);
    } catch {
      return;
    }
    if (!stat.isFile() || stat.size > MAX_PY_FILE_BYTES) return;
    const text = fs.readFileSync(realPath, 'utf8');
    pyFiles[virtualPath] = text;
    totalBytes += stat.size;
  }

  function scanTree(rootDir, virtualPrefix, allowedExts) {
    if (!rootDir || !fs.existsSync(rootDir)) return;
    const stack = [rootDir];
    while (stack.length > 0 && totalBytes < MAX_TOTAL_BYTES) {
      const cur = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(cur, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        const full = path.join(cur, ent.name);
        if (ent.isDirectory()) {
          if (ent.name === '__pycache__' || ent.name === '.git' || ent.name === 'tests') continue;
          stack.push(full);
        } else if (allowedExts.has(path.extname(ent.name))) {
          const rel = toPosix(path.relative(rootDir, full));
          addPyFile(full, `${virtualPrefix}/${rel}`);
        }
      }
    }
  }

  const pyExts = new Set(['.py', '.yml', '.yaml']);
  const westDir = detectWestPythonDir();
  if (westDir) {
    scanTree(westDir, '/sdk/python/west', new Set(['.py']));
  }

  const kconfiglibLoc = detectKconfiglibPythonDir();
  if (kconfiglibLoc) {
    if (kconfiglibLoc.kind === 'dir') {
      scanTree(kconfiglibLoc.path, '/sdk/python/kconfiglib', new Set(['.py']));
    } else {
      addPyFile(kconfiglibLoc.path, '/sdk/python/kconfiglib/kconfiglib.py');
      addPyFile(kconfiglibLoc.path, '/sdk/python/kconfiglib.py');
    }
  }

  const zephyrScripts = path.join(workspace, 'zephyr', 'scripts');
  if (fs.existsSync(zephyrScripts)) {
    scanTree(path.join(zephyrScripts, 'west_commands'), '/sdk/python/zephyr/scripts/west_commands', pyExts);
    scanTree(
      path.join(zephyrScripts, 'dts', 'python-devicetree', 'src', 'devicetree'),
      '/sdk/python/zephyr/scripts/dts/python-devicetree/src/devicetree',
      new Set(['.py']),
    );
    addPyFile(path.join(zephyrScripts, 'dts', 'gen_defines.py'), '/sdk/python/zephyr/scripts/dts/gen_defines.py');
    scanTree(path.join(zephyrScripts, 'kconfig'), '/sdk/python/zephyr/scripts/kconfig', new Set(['.py']));
    addPyFile(
      path.join(zephyrScripts, 'build', 'gen_isr_tables.py'),
      '/sdk/python/zephyr/scripts/build/gen_isr_tables.py',
    );
    addPyFile(path.join(zephyrScripts, 'west-commands.yml'), '/sdk/python/zephyr/scripts/west-commands.yml');
  }

  const mamboDir = fs.existsSync(path.join(workspace, 'mambo')) ? path.join(workspace, 'mambo') : workspace;
  scanTree(path.join(mamboDir, 'scripts'), '/sdk/python/mambo/scripts', pyExts);
  addPyFile(path.join(mamboDir, 'west.yml'), '/sdk/python/mambo/west.yml');

  // Within remaining budget (< MAX_TOTAL_BYTES, strictly under 25 MB compressed SDK limit),
  // export core Zephyr & Mambo Devicetree YAML bindings so browser Pyodide edtlib can regenerate headers.
  const yamlExts = new Set(['.yaml', '.yml']);
  const zephyrBindingsDir = path.join(workspace, 'zephyr', 'dts', 'bindings');
  if (fs.existsSync(zephyrBindingsDir) && totalBytes < MAX_TOTAL_BYTES) {
    let rootEntries = [];
    try {
      rootEntries = fs.readdirSync(zephyrBindingsDir, { withFileTypes: true });
    } catch {
      rootEntries = [];
    }
    for (const ent of rootEntries) {
      if (totalBytes >= MAX_TOTAL_BYTES) break;
      if (ent.isFile() && yamlExts.has(path.extname(ent.name))) {
        addPyFile(
          path.join(zephyrBindingsDir, ent.name),
          `/sdk/python/zephyr/dts/bindings/${ent.name}`,
        );
      }
    }
    for (const sub of CORE_DTS_BINDING_SUBDIRS) {
      if (totalBytes >= MAX_TOTAL_BYTES) break;
      const subDir = path.join(zephyrBindingsDir, sub);
      if (fs.existsSync(subDir)) {
        scanTree(subDir, `/sdk/python/zephyr/dts/bindings/${sub}`, yamlExts);
      }
    }
  }

  const mamboBindingsDir = path.join(mamboDir, 'dts', 'bindings');
  if (fs.existsSync(mamboBindingsDir) && totalBytes < MAX_TOTAL_BYTES) {
    scanTree(mamboBindingsDir, '/sdk/python/mambo/dts/bindings', yamlExts);
  }

  return pyFiles;
}

function collectGeneratedDir(files, dirPath, virtualPrefix) {
  if (!fs.existsSync(dirPath)) return;
  const stack = [dirPath];
  while (stack.length > 0) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        stack.push(full);
      } else {
        const stat = fs.statSync(full);
        if (stat.isFile() && stat.size <= 12 * 1024 * 1024) {
          const ext = path.extname(ent.name);
          if (['.h', '.inc', '.c', '.dts', '.cmd', '.conf', '.json', '.py', '.txt'].includes(ext) || ent.name === '.config') {
            const rel = toPosix(path.relative(dirPath, full));
            const vPath = `${virtualPrefix}/${rel}`;
            if (files[vPath] === undefined) {
              files[vPath] = fs.readFileSync(full, 'utf8');
            }
          }
        }
      }
    }
  }
}

function collectSdkSources(workspace, parsedEntries, buildDir, mapToVirtual, externalIncMappings = []) {
  const files = {};
  const scannedDirs = new Set();

  function addFile(realPath, virtualPath) {
    if (!virtualPath || files[virtualPath] !== undefined) return;
    if (!fs.existsSync(realPath)) return;
    const stat = fs.statSync(realPath);
    if (!stat.isFile() || stat.size > 12 * 1024 * 1024) return;
    files[virtualPath] = fs.readFileSync(realPath, 'utf8');
  }

  function scanHeaderDir(dirPath) {
    if (!fs.existsSync(dirPath) || scannedDirs.has(dirPath)) return;
    scannedDirs.add(dirPath);
    const stack = [dirPath];
    while (stack.length > 0) {
      const cur = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(cur, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        const full = path.join(cur, ent.name);
        if (ent.isDirectory()) {
          if (ent.name === '.git' || ent.name === 'node_modules') continue;
          stack.push(full);
        } else if (HEADER_EXTS.has(path.extname(ent.name))) {
          addFile(full, mapToVirtual(full));
        }
      }
    }
  }

  for (const m of externalIncMappings) {
    scanHeaderDir(m.real);
  }

  for (const entry of parsedEntries) {
    for (const inc of entry.includes) {
      if (inc.virtual) scanHeaderDir(inc.real);
    }
    for (const fi of entry.forceIncludes) {
      if (fi.virtual) addFile(fi.real, fi.virtual);
    }
    if (isLowLevelSource(entry.sourceVirtual) && SOURCE_EXTS.has(path.extname(entry.sourceReal))) {
      addFile(entry.sourceReal, entry.sourceVirtual);
      // Scan sibling local headers (e.g., zephyr/lib/heap/heap.h)
      scanHeaderDir(path.dirname(entry.sourceReal));
    }
  }

  // Export baseline config/DTS/generated artifacts so browser builds can inspect & merge deterministically
  addFile(path.join(buildDir, 'zephyr', '.config'), '/sdk/build/zephyr/.config');
  addFile(path.join(buildDir, 'zephyr', 'zephyr.dts'), '/sdk/build/zephyr/zephyr.dts');
  addFile(path.join(buildDir, 'zephyr', 'linker.cmd'), '/sdk/build/zephyr/linker.cmd');
  collectGeneratedDir(files, path.join(buildDir, 'zephyr', 'include', 'generated'), '/sdk/build/zephyr/include/generated');
  collectGeneratedDir(files, path.join(buildDir, 'zephyr', 'misc', 'generated'), '/sdk/build/zephyr/misc/generated');

  // Export west, Zephyr west_commands/dts/kconfig, and Mambo scripts for transparent inspection & Pyodide execution
  const pythonFiles = collectPythonInternals(workspace);
  Object.assign(files, pythonFiles);

  const sorted = {};
  for (const key of Object.keys(files).sort()) {
    sorted[key] = files[key];
  }
  return { files: sorted, pythonFileCount: Object.keys(pythonFiles).length };
}

function inferOptionalWhenAll(sourceVirtual) {
  if (/\/zephyr\/(?:lib\/net_buf|subsys\/net)\/buf(?:_simple)?\.c$/.test(sourceVirtual)) {
    return ['CONFIG_NET_BUF'];
  }
  if (/\/zephyr\/lib\/os\/ring_buffer\.c$/.test(sourceVirtual)) {
    return ['CONFIG_RING_BUFFER'];
  }
  if (/\/zephyr\/lib\/crc\/[^/]+\.c$/.test(sourceVirtual)) {
    return ['CONFIG_CRC'];
  }
  return undefined;
}

async function main() {
  const args = parseArgs(process.argv);
  const workspace = path.resolve(args.workspace || '');
  const board = args.board;
  const outDir = path.resolve(args.out || '');
  const buildDir = path.resolve(args['build-dir'] || path.join(workspace, 'build'));

  if (!args.workspace || !board || !args.out) {
    throw new Error(
      'Usage: export_board_sdk.mjs --workspace <dir> --board <board> --out <dir> [--build-dir <dir>]',
    );
  }

  const compileCommandsPath = path.join(buildDir, 'compile_commands.json');
  if (!fs.existsSync(compileCommandsPath)) {
    throw new Error(`Missing compile_commands.json: ${compileCommandsPath}`);
  }

  fs.mkdirSync(outDir, { recursive: true });
  const compileCommands = JSON.parse(fs.readFileSync(compileCommandsPath, 'utf8'));
  const externalIncMappings = discoverExternalLibcIncludeDirs(buildDir, compileCommands, workspace);
  if (externalIncMappings.length > 0) {
    console.log(
      `[export_board_sdk] External libc include mappings: ${externalIncMappings.map((m) => `${m.real} -> ${m.virtual}`).join(', ')}`,
    );
  }
  const mapToVirtual = makeVirtualPathMapper(workspace, buildDir, externalIncMappings);
  const boardInfo = parseBoardInfo(workspace, buildDir, board);
  const parsedEntries = compileCommands.map((e) => parseCompileEntry(e, mapToVirtual));
  // Filter out zephyr_pre0.dir placeholders and deduplicate by sourceVirtual (preferring zephyr_final.dir)
  const lowLevelBySource = new Map();
  for (const e of parsedEntries) {
    if (!isLowLevelSource(e.sourceVirtual)) continue;
    if (e.rawOutput.includes('zephyr_pre0.dir')) continue;
    if (e.sourceVirtual.endsWith('/empty_file.c')) continue;
    // Exclude Zephyr pre-link stub isr_tables.c; keep generated /sdk/build/zephyr/isr_tables.c for zephyr_final
    if (e.sourceVirtual.endsWith('/zephyr/arch/common/isr_tables.c')) continue;
    const prev = lowLevelBySource.get(e.sourceVirtual);
    if (!prev || (!prev.rawOutput.includes('zephyr_final.dir') && e.rawOutput.includes('zephyr_final.dir'))) {
      lowLevelBySource.set(e.sourceVirtual, e);
    }
  }
  const lowLevelEntries = Array.from(lowLevelBySource.values());

  const externalVirtualSet = new Set(externalIncMappings.map((m) => m.virtual));
  const commonFlags = sanitizeFlagsForClang(intersectOrdered(lowLevelEntries.map((e) => e.flags)));
  for (const m of externalIncMappings) {
    // Keep external libc headers strictly as -isystem after /clang/<ver>/include so #include_next works
    commonFlags.push('-isystem', m.virtual);
  }
  const commonDefines = intersectOrdered(lowLevelEntries.map((e) => e.defines));
  const rawCommonIncludes = intersectOrdered(
    lowLevelEntries.map((e) => e.includes.map((i) => i.virtual).filter(Boolean)),
  );
  const commonIncludes = rawCommonIncludes.filter((inc) => !externalVirtualSet.has(inc));
  const commonFlagSet = new Set(intersectOrdered(lowLevelEntries.map((e) => e.flags)));
  const commonDefSet = new Set(commonDefines);
  const commonIncSet = new Set(rawCommonIncludes);

  const sourceRules = lowLevelEntries.map((e) => {
    const flags = sanitizeFlagsForClang(e.flags.filter((f) => !commonFlagSet.has(f)));
    const defines = e.defines.filter((d) => !commonDefSet.has(d));
    const includes = e.includes
      .map((i) => i.virtual)
      .filter((p) => p && !commonIncSet.has(p) && !externalVirtualSet.has(p));
    const forceIncludes = e.forceIncludes
      .filter((fi) => fi.virtual)
      .map((fi) => `${fi.flag}${fi.virtual}`);
    const flagsHash = sha256Hex(
      Buffer.from(JSON.stringify({ flags, defines, includes, forceIncludes })),
    ).slice(0, 16);
    const whenAll = inferOptionalWhenAll(e.sourceVirtual);
    return {
      source: e.sourceVirtual,
      objName: `${sha256Hex(Buffer.from(e.sourceVirtual)).slice(0, 16)}.o`,
      flags: [...flags, ...forceIncludes],
      defines,
      includes,
      ...(whenAll ? { whenAll } : {}),
      flagsHash,
    };
  });
  // Tier 2: Transparent SDK headers + generated headers + .config/zephyr.dts/linker.cmd + low-level sources + west/Zephyr Python internals
  const { files: sdkFiles, pythonFileCount } = collectSdkSources(
    workspace,
    parsedEntries,
    buildDir,
    mapToVirtual,
    externalIncMappings,
  );
  const tier2Meta = writeGzipDeterministic(
    path.join(outDir, 'sdk-sources.json.gz'),
    JSON.stringify({ schemaVersion: 1, board, fileCount: Object.keys(sdkFiles).length, pythonFileCount, files: sdkFiles }),
  );


  const mamboRepoDir = fs.existsSync(path.join(workspace, 'mambo', '.git')) ? path.join(workspace, 'mambo') : workspace;
  const manifest = {
    schemaVersion: 1,
    board: boardInfo.board,
    fullName: boardInfo.fullName,
    vendor: boardInfo.vendor,
    mcu: boardInfo.mcu,
    flashBase: boardInfo.flashBase,
    mamboCommit: getGitHead(mamboRepoDir),
    zephyrCommit: getGitHead(path.join(workspace, 'zephyr')),
    linkerScript: '/sdk/build/zephyr/linker.cmd',
    linkerFlags: [
      '--gc-sections',
      '--build-id=none',
      '-u',
      '_OffsetAbsSyms',
      '-u',
      '_ConfigAbsSyms',
      '-u',
      '_sw_isr_table',
      '-u',
      '_irq_vector_table',
      '-Map=build/zephyr/zephyr.map',
    ],
    baselineConfig: {
      dotConfig: '/sdk/build/zephyr/.config',
      zephyrDts: '/sdk/build/zephyr/zephyr.dts',
      autoconfH: '/sdk/build/zephyr/include/generated/zephyr/autoconf.h',
      devicetreeGeneratedH: '/sdk/build/zephyr/include/generated/zephyr/devicetree_generated.h',
    },
    pythonFileCount,
    commonFlags,
    commonDefines,
    commonIncludes,
    sourceRules,
    tiers: {
      sdkSources: {
        file: 'sdk-sources.json.gz',
        fileCount: Object.keys(sdkFiles).length,
        pythonFileCount,
        ...tier2Meta,
      },
    },
  };

  fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(
    `[export_board_sdk] Exported ${board}: ${Object.keys(sdkFiles).length} editor files (py=${pythonFileCount})`,
  );
}

main().catch((err) => {
  console.error(`[export_board_sdk] ERROR: ${err?.stack || err}`);
  process.exit(1);
});
