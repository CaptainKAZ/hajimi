#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * Build a same-origin, chunked offline Zephyr STM32/ARM source archive
 * (`assets/zephyr-offline/index.json` + `part-01.json.gz`, ...) from the exact
 * Zephyr commit pinned in `mambo/west.yml`.
 *
 * Every output chunk is kept strictly below 25 MB (GitHub Pages single-file limit)
 * so the PWA Service Worker can cache the full STM32/ARM Zephyr source tree in
 * just a few Cache Storage entries rather than tens of thousands of IndexedDB rows.
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const DEFAULT_ZEPHYR_REPO = 'zephyrproject-rtos/zephyr';
const MAX_STATIC_FILE_BYTES = 25 * 1024 * 1024;
const DEFAULT_MAX_CHUNK_RAW_BYTES = 14 * 1024 * 1024;
const MAX_SINGLE_SOURCE_BYTES = 512 * 1024;

const INCLUDED_TOP_PREFIXES = [
  'include/',
  'kernel/',
  'lib/',
  'subsys/',
  'arch/arm/',
  'arch/common/',
  'soc/st/stm32/',
  'dts/arm/st/',
  'dts/common/',
  'boards/st/',
  'boards/dji/',
];

const INCLUDED_DRIVER_SUBDIRS = new Set([
  'adc',
  'can',
  'clock_control',
  'console',
  'counter',
  'dac',
  'dma',
  'entropy',
  'flash',
  'gpio',
  'i2c',
  'interrupt_controller',
  'led',
  'mbox',
  'misc',
  'pinctrl',
  'pwm',
  'reset',
  'rtc',
  'sensor',
  'serial',
  'spi',
  'timer',
  'usb',
  'watchdog',
]);

const ALLOWED_TEXT_EXTS = new Set([
  '.c',
  '.h',
  '.s',
  '.S',
  '.ld',
  '.dts',
  '.dtsi',
  '.overlay',
  '.conf',
  '.defconfig',
  '.yaml',
  '.yml',
  '.cmake',
  '.txt',
  '.py',
  '.inc',
  '.in',
  '.rst',
  '.md',
]);

const ALLOWED_BASENAMES = new Set(['Kconfig', 'CMakeLists.txt', 'VERSION', 'LICENSE']);

export function parseZephyrCommitFromWestYml(westYmlText) {
  const lines = String(westYmlText || '').split(/\r?\n/);
  let inZephyrProject = false;
  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, '');
    if (/^\s*-\s*name:\s*zephyr\s*$/.test(line)) {
      inZephyrProject = true;
      continue;
    }
    if (inZephyrProject && /^\s*-\s*name:\s*\S+/.test(line)) {
      inZephyrProject = false;
      continue;
    }
    if (inZephyrProject) {
      const m = /^\s*revision:\s*['"]?([0-9a-fA-F]{7,40}|[A-Za-z0-9._/-]+)['"]?\s*$/.exec(line);
      if (m) return m[1];
    }
  }
  return '';
}

export function isIncludedZephyrOfflinePath(relPosixPath) {
  const clean = String(relPosixPath || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  if (!clean || clean.includes('/.git/')) return false;

  if (clean === 'Kconfig' || clean === 'Kconfig.zephyr' || clean === 'VERSION' || clean === 'CMakeLists.txt') {
    return true;
  }

  let prefixAllowed = INCLUDED_TOP_PREFIXES.some((prefix) => clean.startsWith(prefix));
  if (!prefixAllowed && clean.startsWith('drivers/')) {
    const parts = clean.split('/');
    if (parts.length === 2) {
      prefixAllowed = true;
    } else if (parts.length >= 3 && INCLUDED_DRIVER_SUBDIRS.has(parts[1])) {
      prefixAllowed = true;
    }
  }
  if (!prefixAllowed) return false;

  const base = path.posix.basename(clean);
  if (ALLOWED_BASENAMES.has(base) || base.startsWith('Kconfig.')) return true;
  const ext = path.posix.extname(base);
  return ALLOWED_TEXT_EXTS.has(ext);
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function isLikelyTextBuffer(buf) {
  const probeLen = Math.min(buf.byteLength, 2048);
  for (let i = 0; i < probeLen; i++) {
    if (buf[i] === 0) return false;
  }
  return true;
}

export function packZephyrDirectoryToChunks({
  zephyrDir,
  outDir,
  commit,
  repo = DEFAULT_ZEPHYR_REPO,
  maxChunkRawBytes = DEFAULT_MAX_CHUNK_RAW_BYTES,
}) {
  if (!zephyrDir || !fs.existsSync(zephyrDir)) {
    throw new Error(`Zephyr source directory does not exist: ${zephyrDir}`);
  }
  if (!commit) {
    throw new Error('Missing Zephyr commit identifier for offline pack');
  }

  const candidatePaths = [];
  (function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === '.git' || ent.name === 'tests' || ent.name === 'samples' || ent.name === 'doc') {
          continue;
        }
        walk(full);
      } else if (ent.isFile()) {
        const rel = path.relative(zephyrDir, full).split(path.sep).join('/');
        if (!isIncludedZephyrOfflinePath(rel)) continue;
        const stat = fs.statSync(full);
        if (stat.size <= 0 || stat.size > MAX_SINGLE_SOURCE_BYTES) continue;
        candidatePaths.push({ rel, full, size: stat.size });
      }
    }
  })(zephyrDir);

  candidatePaths.sort((a, b) => a.rel.localeCompare(b.rel));

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const parts = [];
  const entries = [];
  let currentFiles = {};
  let currentRawBytes = 0;
  let currentCount = 0;
  let totalGzBytes = 0;
  let totalRawBytes = 0;

  const flushPart = () => {
    if (currentCount === 0) return;
    const partIndex = parts.length;
    const fileName = `part-${String(partIndex + 1).padStart(2, '0')}.json.gz`;
    const payload = {
      schemaVersion: 1,
      repo,
      commit,
      part: partIndex,
      files: currentFiles,
    };
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'), { level: 9, mtime: 0 });
    if (gz.byteLength >= MAX_STATIC_FILE_BYTES) {
      throw new Error(
        `Zephyr offline pack chunk ${fileName} exceeds 25 MB static limit (${(gz.byteLength / 1024 / 1024).toFixed(2)} MB)`
      );
    }
    fs.writeFileSync(path.join(outDir, fileName), gz);
    parts.push({
      file: fileName,
      fileCount: currentCount,
      rawBytes: currentRawBytes,
      bytes: gz.byteLength,
      sha256: sha256Buffer(gz),
    });
    totalGzBytes += gz.byteLength;
    currentFiles = {};
    currentRawBytes = 0;
    currentCount = 0;
  };

  for (const item of candidatePaths) {
    const rawBuf = fs.readFileSync(item.full);
    if (!isLikelyTextBuffer(rawBuf)) continue;
    const text = rawBuf.toString('utf8');
    const approxBytes = Buffer.byteLength(text, 'utf8') + item.rel.length + 16;
    if (currentCount > 0 && currentRawBytes + approxBytes > maxChunkRawBytes) {
      flushPart();
    }
    const targetPartIdx = parts.length;
    currentFiles[item.rel] = text;
    currentRawBytes += approxBytes;
    currentCount++;
    totalRawBytes += rawBuf.byteLength;
    entries.push([item.rel, targetPartIdx, rawBuf.byteLength]);
  }
  flushPart();

  const index = {
    schemaVersion: 1,
    repo,
    commit,
    totalFiles: entries.length,
    totalRawBytes,
    totalGzBytes,
    parts,
    entries,
  };
  const indexText = JSON.stringify(index) + '\n';
  if (Buffer.byteLength(indexText, 'utf8') >= MAX_STATIC_FILE_BYTES) {
    throw new Error('Zephyr offline pack index.json exceeds 25 MB static limit');
  }
  fs.writeFileSync(path.join(outDir, 'index.json'), indexText, 'utf8');

  return index;
}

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

function tryReuseFromReleaseCache({ releaseCacheDir, commit, outDir }) {
  if (!releaseCacheDir || !fs.existsSync(releaseCacheDir) || !commit) return null;
  const archiveName = `zephyr-offline-${commit.slice(0, 12)}.tar.gz`;
  const archivePath = path.join(releaseCacheDir, archiveName);
  if (!fs.existsSync(archivePath)) return null;

  try {
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });
    execFileSync('tar', ['-xzf', archivePath, '-C', outDir]);
    const indexPath = path.join(outDir, 'index.json');
    if (!fs.existsSync(indexPath)) return null;
    const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    if (index?.commit !== commit || !Array.isArray(index.parts) || index.parts.length === 0) {
      return null;
    }
    for (const part of index.parts) {
      const pPath = path.join(outDir, part.file);
      if (!fs.existsSync(pPath)) return null;
      if (part.sha256 && sha256Buffer(fs.readFileSync(pPath)) !== part.sha256) return null;
    }
    console.log(
      `[build_zephyr_offline_pack] Reused verified release cache ${archiveName}: ${index.totalFiles} files across ${index.parts.length} chunks (${(index.totalGzBytes / 1024 / 1024).toFixed(2)} MB)`
    );
    return { index, archiveName };
  } catch (err) {
    console.warn(
      `[build_zephyr_offline_pack] Release cache ${archiveName} unreadable (${err instanceof Error ? err.message : err}); rebuilding from upstream.`
    );
    return null;
  }
}

function main() {
  const args = parseArgs(process.argv);
  const outDir = path.resolve(args['out-dir'] || './assets/zephyr-offline');
  const westYmlPath = args['west-yml'] ? path.resolve(args['west-yml']) : null;
  const repo = args.repo || DEFAULT_ZEPHYR_REPO;
  const releaseCacheDir = args['release-cache-dir'] ? path.resolve(args['release-cache-dir']) : null;
  const mirrorArchiveOutDir = args['mirror-archive-out'] ? path.resolve(args['mirror-archive-out']) : null;
  const localZephyrDir = args['zephyr-dir'] ? path.resolve(args['zephyr-dir']) : null;

  let commit = String(args.commit || '').trim();
  if (!commit && westYmlPath && fs.existsSync(westYmlPath)) {
    commit = parseZephyrCommitFromWestYml(fs.readFileSync(westYmlPath, 'utf8'));
  }
  if (!commit) {
    throw new Error('Could not resolve Zephyr commit (pass --commit <sha> or --west-yml <path>)');
  }

  const reused = !localZephyrDir ? tryReuseFromReleaseCache({ releaseCacheDir, commit, outDir }) : null;
  let index = reused?.index ?? null;

  if (!index) {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hajimi-zephyr-offline-'));
    try {
      let zephyrSrcDir = localZephyrDir;
      if (!zephyrSrcDir) {
        const tarPath = path.join(tmpRoot, `zephyr-${commit.slice(0, 12)}.tar.gz`);
        const url = `https://github.com/${repo}/archive/${encodeURIComponent(commit)}.tar.gz`;
        console.log(`[build_zephyr_offline_pack] Downloading Zephyr ${commit.slice(0, 12)} from ${url}...`);
        execFileSync('curl', ['-fsSL', '--retry', '3', '-o', tarPath, url]);
        const extractDir = path.join(tmpRoot, 'src');
        fs.mkdirSync(extractDir, { recursive: true });
        execFileSync('tar', ['-xzf', tarPath, '-C', extractDir]);
        const dirs = fs.readdirSync(extractDir, { withFileTypes: true }).filter((d) => d.isDirectory());
        if (dirs.length === 0) {
          throw new Error('Extracted Zephyr archive contains no root directory');
        }
        zephyrSrcDir = path.join(extractDir, dirs[0].name);
      }

      index = packZephyrDirectoryToChunks({
        zephyrDir: zephyrSrcDir,
        outDir,
        commit,
        repo,
      });
      console.log(
        `[build_zephyr_offline_pack] Packed Zephyr ${commit.slice(0, 12)}: ${index.totalFiles} files -> ${index.parts.length} chunks, gz=${(index.totalGzBytes / 1024 / 1024).toFixed(2)} MB (raw=${(index.totalRawBytes / 1024 / 1024).toFixed(2)} MB)`
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }

  if (mirrorArchiveOutDir) {
    fs.mkdirSync(mirrorArchiveOutDir, { recursive: true });
    const archiveName = `zephyr-offline-${commit.slice(0, 12)}.tar.gz`;
    const archivePath = path.join(mirrorArchiveOutDir, archiveName);
    execFileSync('tar', ['-C', outDir, '-czf', archivePath, '.']);
    console.log(`[build_zephyr_offline_pack] Mirrored offline archive -> ${archivePath}`);
  }
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  try {
    main();
  } catch (err) {
    console.error('[build_zephyr_offline_pack] ERROR:', err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
