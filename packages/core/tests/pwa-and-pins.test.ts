// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { ZephyrTreeOverlay } from '../src/zephyr-tree-overlay.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const IDE_ROOT = path.resolve(__dirname, '..', '..', '..');
const REPO_ROOT = fs.existsSync(path.join(IDE_ROOT, '.github'))
  ? IDE_ROOT
  : path.resolve(IDE_ROOT, '..', '..');
const PINS_PATH = path.join(IDE_ROOT, 'upstream-pins.json');
const SCRIPTS_DIR = path.join(IDE_ROOT, 'scripts');

const SHA256_RE = /^[0-9a-f]{64}$/;
const COMMIT40_RE = /^[0-9a-f]{40}$/;

type ReleasePin = {
  repo: string;
  version: string;
  asset: string;
  url: string;
  sha256: string;
};

type UpstreamPins = {
  schemaVersion: number;
  llvmArm: {
    package: string;
    version: string;
    upstream: string;
    files: Record<string, { sha256: string }>;
  };
  gdbWasm: {
    package: string;
    version: string;
    upstream: string;
    files: Record<string, { sha256: string }>;
  };
  vscodeWeb: {
    channel: string;
    version: string;
    commit: string;
    sha256: string;
  };
  plotter: {
    repo: string;
    branch: string;
    commit: string;
  };
  perfettoUi: ReleasePin;
  webTreeSitter: ReleasePin;
  treeSitterC: ReleasePin;
  clangFormatWasm: ReleasePin;
};

test('upstream-pins.json: 完整 schema、64 位 SHA-256 与 40 位 commit 校验', () => {
  const pins = JSON.parse(fs.readFileSync(PINS_PATH, 'utf8')) as UpstreamPins;
  assert.equal(pins.schemaVersion, 1);

  for (const key of ['llvmArm', 'gdbWasm'] as const) {
    const entry = pins[key];
    assert.ok(entry.package && entry.version && entry.upstream, `${key} 缺少元信息`);
    const fileEntries = Object.entries(entry.files);
    assert.ok(fileEntries.length > 0, `${key}.files 不能为空`);
    for (const [relFile, meta] of fileEntries) {
      assert.match(meta.sha256, SHA256_RE, `${key}.files[${relFile}] 必须是 64 位小写 hex SHA-256`);
    }
  }

  assert.match(pins.vscodeWeb.commit, COMMIT40_RE, 'vscodeWeb.commit 必须是 40 位 commit SHA');
  assert.match(pins.vscodeWeb.sha256, SHA256_RE, 'vscodeWeb.sha256 必须是 64 位 SHA-256');
  assert.match(pins.plotter.commit, COMMIT40_RE, 'plotter.commit 必须是 40 位 commit SHA');

  for (const key of ['perfettoUi', 'webTreeSitter', 'treeSitterC', 'clangFormatWasm'] as const) {
    const entry = pins[key];
    assert.ok(entry, `缺少 ${key} 锁定项`);
    assert.match(entry.repo, /^[^/\s]+\/[^/\s]+$/, `${key}.repo 格式非法`);
    assert.ok(entry.version.length > 0, `${key}.version 不能为空`);
    assert.ok(entry.asset.length > 0, `${key}.asset 不能为空`);
    assert.ok(
      entry.url.startsWith(`https://github.com/${entry.repo}/releases/download/`),
      `${key}.url 必须指向官方 GitHub Release 下载地址`,
    );
    assert.match(entry.sha256, SHA256_RE, `${key}.sha256 必须是 64 位 SHA-256`);
  }

  // 核对新增 3 项已验证的官方 Release 锁清单
  assert.equal(pins.webTreeSitter.version, 'v0.27.3');
  assert.equal(
    pins.webTreeSitter.sha256,
    'd243969e5b80ac43f98b73a755dc89fe16398b71d3528fd5b2f77e4051b5184c',
  );
  assert.equal(pins.treeSitterC.version, 'v0.24.2');
  assert.equal(
    pins.treeSitterC.sha256,
    '83e8d7902b9d7f8c7c5cd4bd9acb5c7eb5faf42c09f85546b183964d3b5f48f9',
  );
  assert.equal(pins.clangFormatWasm.version, 'v23.1.7');
  assert.equal(pins.clangFormatWasm.asset, 'clang-format.wasm');
  assert.equal(
    pins.clangFormatWasm.sha256,
    'aa52737876be0e76c2820c2b4365c4738287481add8fefada362cb84ece5bb3f',
  );
  assert.equal(pins.stm32OpenPinData.repo, 'STMicroelectronics/STM32_open_pin_data');
  assert.equal(pins.stm32OpenPinData.license, 'BSD-3-Clause');
  assert.match(pins.stm32OpenPinData.commit, /^[0-9a-f]{40}$/i);
  assert.equal(pins.pyodideCore.repo, 'pyodide/pyodide');
  assert.equal(pins.pyodideCore.version, '0.26.4');
  assert.equal(
    pins.pyodideCore.sha256,
    '70dba93432f3653155998cc9001f9c200182343c2f95165a2f9e9e4673fa35e8',
  );
});

test('verify_clean_provenance.mjs: 当前仓库供应链干净且 0 违规', () => {
  const verifyScript = path.join(SCRIPTS_DIR, 'verify_clean_provenance.mjs');

  const outWithRepo = execFileSync(process.execPath, [verifyScript, '--repo', REPO_ROOT], {
    encoding: 'utf8',
  });
  assert.match(outWithRepo, /\[verify_clean_provenance\] PASSED/);

  // 从仓库根目录直接执行且不传 --repo 也应自动定位仓库并通过
  const outFromIdeDir = execFileSync(process.execPath, [verifyScript], {
    cwd: IDE_ROOT,
    encoding: 'utf8',
  });
  assert.match(outFromIdeDir, /\[verify_clean_provenance\] PASSED/);
});

test('PWA 离线壳 (sw-offline.js / manifest.webmanifest / HTML): 绝不注入 COOP/COEP 且保留旧 COI SW 清理', async () => {
  const pagesMod = await import(pathToFileURL(path.join(SCRIPTS_DIR, 'build_gh_pages.mjs')).href);

  // 1. manifest.webmanifest 模板校验
  const manifest = pagesMod.buildPwaManifest(null);
  assert.equal(manifest.name, 'HAJIMI Web IDE');
  assert.equal(manifest.short_name, 'HAJIMI');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.theme_color, '#1e1e1e');
  assert.equal(manifest.background_color, '#1e1e1e');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 1);
  assert.ok(
    manifest.icons.some((icon: { src: string }) => icon.src.includes('assets/icon.svg')),
    'manifest.webmanifest 应引用 assets/icon.svg 图标',
  );

  // 2. sw-offline.js 模板校验（最高铁律：绝不含 COOP/COEP 响应头）
  const swCode: string = pagesMod.renderOfflineServiceWorkerJs('abc123456789-test');
  assert.doesNotMatch(swCode, /Cross-Origin-Opener-Policy/i, 'sw-offline.js 严禁注入 COOP 响应头');
  assert.doesNotMatch(swCode, /Cross-Origin-Embedder-Policy/i, 'sw-offline.js 严禁注入 COEP 响应头');
  assert.doesNotMatch(swCode, /require-corp/i, 'sw-offline.js 严禁注入 require-corp');
  assert.match(swCode, /hajimi-ide-offline-/);
  assert.match(swCode, /addEventListener\("install"/);
  assert.match(swCode, /addEventListener\("activate"/);
  assert.match(swCode, /caches\.delete\(/);
  assert.match(swCode, /hajimi\.pwa\.precacheAll/);
  assert.match(swCode, /hajimi\.pwa\.precacheProgress/);
  // 验证生成的 SW 语法合法
  assert.doesNotThrow(() => new Function(swCode));

  // 3. renderStandaloneIndexHtml & renderIndexHtml 校验
  const standaloneHtml: string = pagesMod.renderStandaloneIndexHtml({
    mamboId: 'captainkaz.hajimi-vscode',
    plotterId: 'captainkaz.serial-plotter-vscode',
    vscodeVersion: '1.151.1',
  });
  const fallbackHtml: string = pagesMod.renderIndexHtml(
    '<!DOCTYPE html><html><head><link rel="manifest" href="./manifest.json" /></head><body></body></html>',
    {
      mamboId: 'captainkaz.hajimi-vscode',
      plotterId: 'captainkaz.serial-plotter-vscode',
    },
  );

  for (const [label, html] of [
    ['renderStandaloneIndexHtml', standaloneHtml],
    ['renderIndexHtml', fallbackHtml],
  ] as const) {
    assert.match(html, /<link\s+rel="manifest"\s+href="\.\/manifest\.webmanifest"/i, `${label} 缺少 manifest.webmanifest 链接`);
    assert.match(html, /\/coi-serviceworker\.js/, `${label} 必须保留清理历史 coi-serviceworker.js 的逻辑`);
    assert.match(html, /reg\.unregister\(\)/, `${label} 必须注销历史 COI service worker`);
    assert.match(html, /serviceWorker\.register\(["']\.\/sw-offline\.js["']/, `${label} 必须注册 ./sw-offline.js`);
    // 验证清理历史 COI SW 的代码出现在注册 sw-offline.js 之前
    assert.ok(
      html.indexOf('/coi-serviceworker.js') < html.search(/serviceWorker\.register\(["']\.\/sw-offline\.js["']/),
      `${label} 必须先清理历史 coi-serviceworker.js 再注册 ./sw-offline.js`,
    );
    // 验证绝不注入 COOP/COEP 头
    assert.doesNotMatch(html, /Cross-Origin-Opener-Policy/i);
    assert.doesNotMatch(html, /Cross-Origin-Embedder-Policy/i);
  }
});

test('hajimi-hw-bridge.js: 多探针列表/选择器、URL 透传与 PWA 桥接能力完整', async () => {
  const pagesMod = await import(pathToFileURL(path.join(SCRIPTS_DIR, 'build_gh_pages.mjs')).href);
  const bridgeJs: string = pagesMod.HAJIMI_HW_BRIDGE_JS;

  assert.doesNotThrow(() => new Function(bridgeJs), 'hajimi-hw-bridge.js 必须通过 JS 语法校验');

  for (const requiredToken of [
    'usb.list',
    'usb.listed',
    'hid.list',
    'hid.listed',
    'hid.open',
    'forceChooser',
    'preferredIndex',
    'preferredProductName',
    'host.getUrlSearch',
    'host.urlSearch',
    'window.location.search',
    'offlineReady',
    'host.pwaStatus',
    'host.pwaStatusResult',
    'host.pwaPrecache',
    'host.pwaPrecacheProgress',
    'host.pwaPrecacheResult',
    'hajimi.pwa.precacheAll',
  ]) {
    assert.ok(bridgeJs.includes(requiredToken), `hajimi-hw-bridge.js 缺少关键桥接协议字段: ${requiredToken}`);
  }
});

test('writeAssetsManifest: 按存在性收录 web-tree-sitter.js 与 LSP/formatter Wasm 资产', async () => {
  const pagesMod = await import(pathToFileURL(path.join(SCRIPTS_DIR, 'build_gh_pages.mjs')).href);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mambo-manifest-test-'));

  try {
    const outDir = path.join(tmpDir, 'dist');
    const outAssetsDir = path.join(outDir, 'assets');
    const tcDir = path.join(outAssetsDir, 'toolchain');
    fs.mkdirSync(tcDir, { recursive: true });

    const baseMeta = {
      seedMeta: { commit: '0123456789abcdef0123456789abcdef01234567' },
      gdbMeta: { available: false, gdbWasm: null, gdbJs: null, gdbLicenses: null, gdbManifest: null },
      svdResult: { svdPaths: {}, svdMeta: {} },
      perfettoMeta: { available: false, path: null },
    };

    // 1. 不存在新 Wasm 资产时不写出 lsp/formatter 字段
    pagesMod.writeAssetsManifest(outDir, outAssetsDir, baseMeta);
    const rootEmpty = JSON.parse(fs.readFileSync(path.join(outDir, 'assets-manifest.json'), 'utf8'));
    const assetsEmpty = JSON.parse(fs.readFileSync(path.join(outAssetsDir, 'assets-manifest.json'), 'utf8'));
    assert.equal(rootEmpty.lsp, undefined);
    assert.equal(rootEmpty.formatter, undefined);
    assert.equal(assetsEmpty.lsp, undefined);
    assert.equal(assetsEmpty.formatter, undefined);

    // 2. 放入新 Wasm/JS 资产后，自动收录进 fileHashes 与 lsp/formatter 字段
    const minimalWasm = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    const gzWasm = zlib.gzipSync(minimalWasm, { level: 9, mtime: 0 });
    fs.writeFileSync(path.join(tcDir, 'web-tree-sitter.js'), 'export const Parser = {};\n', 'utf8');
    fs.writeFileSync(path.join(tcDir, 'tree-sitter.wasm.gz'), gzWasm);
    fs.writeFileSync(path.join(tcDir, 'tree-sitter-c.wasm.gz'), gzWasm);
    fs.writeFileSync(path.join(tcDir, 'clang-format.wasm.gz'), gzWasm);

    pagesMod.writeAssetsManifest(outDir, outAssetsDir, baseMeta);
    const rootFull = JSON.parse(fs.readFileSync(path.join(outDir, 'assets-manifest.json'), 'utf8'));
    const assetsFull = JSON.parse(fs.readFileSync(path.join(outAssetsDir, 'assets-manifest.json'), 'utf8'));

    assert.deepEqual(rootFull.lsp, {
      webTreeSitterJs: 'assets/toolchain/web-tree-sitter.js',
      treeSitterWasmGz: 'assets/toolchain/tree-sitter.wasm.gz',
      treeSitterCWasmGz: 'assets/toolchain/tree-sitter-c.wasm.gz',
    });
    assert.deepEqual(rootFull.formatter, {
      clangFormatWasmGz: 'assets/toolchain/clang-format.wasm.gz',
    });
    assert.deepEqual(assetsFull.lsp, {
      webTreeSitterJs: 'toolchain/web-tree-sitter.js',
      treeSitterWasmGz: 'toolchain/tree-sitter.wasm.gz',
      treeSitterCWasmGz: 'toolchain/tree-sitter-c.wasm.gz',
    });
    assert.deepEqual(assetsFull.formatter, {
      clangFormatWasmGz: 'toolchain/clang-format.wasm.gz',
    });

    for (const rel of [
      'toolchain/web-tree-sitter.js',
      'toolchain/tree-sitter.wasm.gz',
      'toolchain/tree-sitter-c.wasm.gz',
      'toolchain/clang-format.wasm.gz',
    ]) {
      assert.match(assetsFull.fileHashes[rel]?.sha256 || '', SHA256_RE, `fileHashes 缺少 ${rel}`);
    }

    // 3. #1/#4/#5: 放入 /out、/extensions、/perfetto 后，应被收录进 precacheShellFiles 且 manifestHash 两次生成完全确定
    fs.mkdirSync(path.join(outDir, 'out', 'vs'), { recursive: true });
    fs.mkdirSync(path.join(outDir, 'extensions', 'hajimi-vscode'), { recursive: true });
    fs.mkdirSync(path.join(outDir, 'perfetto'), { recursive: true });
    fs.writeFileSync(path.join(outDir, 'out', 'vs', 'workbench.js'), '// wb\n', 'utf8');
    fs.writeFileSync(path.join(outDir, 'out', 'vs', 'workbench.js.map'), '{}', 'utf8');
    fs.writeFileSync(path.join(outDir, 'extensions', 'hajimi-vscode', 'package.json'), '{}', 'utf8');
    fs.writeFileSync(path.join(outDir, 'perfetto', 'index.html'), '<html></html>', 'utf8');

    const r1 = pagesMod.writeAssetsManifest(outDir, outAssetsDir, baseMeta);
    const r2 = pagesMod.writeAssetsManifest(outDir, outAssetsDir, baseMeta);
    assert.equal(r1.manifestHash, r2.manifestHash, '相同资产重生成 manifestHash 必须 100% 确定（不含时间戳）');
    assert.ok(r1.assetsManifest.precacheShellFiles.includes('out/vs/workbench.js'));
    assert.ok(!r1.assetsManifest.precacheShellFiles.includes('out/vs/workbench.js.map'), '不应预缓存 sourcemap');
    assert.ok(r1.assetsManifest.precacheShellFiles.includes('extensions/hajimi-vscode/package.json'));
    assert.ok(r1.assetsManifest.precacheShellFiles.includes('perfetto/index.html'));
    assert.match(r1.assetsManifest.precacheFileMeta['out/vs/workbench.js']?.sha256 || '', SHA256_RE);
    assert.equal(r1.assetsManifest.precacheFileMeta['out/vs/workbench.js']?.size, 6);
    assert.equal(r1.assetsManifest.precacheFileMeta['out/vs/workbench.js.map'], undefined);
    assert.ok(r1.precacheTargetCount >= r1.assetsManifest.precacheShellFiles.length + 4);
    assert.ok(Array.isArray(r1.assetsManifest.precacheTargets));
    assert.equal(r1.assetsManifest.precacheTargets.length, r1.assetsManifest.precacheTargetCount);
    assert.equal(new Set(r1.assetsManifest.precacheTargets).size, r1.assetsManifest.precacheTargets.length);
    assert.ok(r1.assetsManifest.precacheTargets.includes('./out/vs/workbench.js'));
    assert.deepEqual(r1.rootManifest.precacheTargets, r1.assetsManifest.precacheTargets);

    // Regression: gdb-manifest.json was fetched by the SW fallback but omitted
    // from the old declared count, producing 1707/1706 in production.
    fs.writeFileSync(path.join(outAssetsDir, 'toolchain', 'gdb-manifest.json'), '{}\n');
    const withGdb = pagesMod.writeAssetsManifest(outDir, outAssetsDir, {
      ...baseMeta,
      gdbMeta: {
        available: true,
        gdbWasm: null,
        gdbJs: null,
        gdbLicenses: null,
        gdbManifest: 'toolchain/gdb-manifest.json',
      },
    });
    assert.ok(withGdb.assetsManifest.precacheTargets.includes('./assets/toolchain/gdb-manifest.json'));
    assert.equal(withGdb.precacheTargetCount, withGdb.assetsManifest.precacheTargets.length);
    assert.equal(withGdb.assetsManifest.basePrecacheTargetCount, withGdb.precacheTargetCount);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PWA 离线治理: 可续传任务、单任务归属、逐文件校验、持久化状态与客户端更新提示', async () => {
  const pagesMod = await import(pathToFileURL(path.join(SCRIPTS_DIR, 'build_gh_pages.mjs')).href);
  const swCode: string = pagesMod.renderOfflineServiceWorkerJs('abc123456789-deadbeef1234');
  const bridgeJs: string = pagesMod.HAJIMI_HW_BRIDGE_JS;
  const html: string = pagesMod.renderStandaloneIndexHtml({
    mamboId: 'captainkaz.hajimi-vscode',
    plotterId: 'captainkaz.serial-plotter-vscode',
    vscodeVersion: '1.151.1',
    buildCommit: '0123456789abcdef',
  });

  // 首次安装自动接管；升级保持 waiting。旧页面无 protocolVersion 的消息由兼容桥 navigate 一次。
  assert.match(swCode, /if \(!isUpgrade\) await self\.skipWaiting\(\);/);
  assert.match(swCode, /await self\.skipWaiting\(\);/);
  assert.match(swCode, /hajimi\.pwa\.skipWaiting/);
  assert.match(swCode, /protocolVersion === 2/);
  assert.match(swCode, /source\.navigate\(source\.url\)/);
  assert.match(swCode, /hajimi\.pwa\.warmup/);
  assert.match(swCode, /const currentHit =\s*\(await cache\.match\(req\)\)/);
  assert.match(swCode, /const staleFallback =\s*\(await caches\.match\(req\)\)/);
  // #4 & #5: 预缓存收录 precacheShellFiles，不重复拉取根镜像 ./toolchain/gdb.* 与 ./svd/
  assert.match(swCode, /manifest\.precacheShellFiles/);
  assert.doesNotMatch(swCode, /add\("\.\/"\s*\+\s*String\(manifest\.gdbWasm\)/);
  assert.doesNotMatch(swCode, /add\("\.\/"\s*\+\s*String\(svdRel\)/);
  // 重试只补缺失项：不再接受 force 绕过缓存；任务按缓存代去重且可附加到同一 owner。
  assert.doesNotMatch(swCode, /msg\.force/);
  assert.match(swCode, /const activePrecacheJobs = new Map\(\)/);
  assert.match(swCode, /PRECACHE_OPTIONS_BUSY/);
  assert.match(swCode, /CACHE_GENERATION_MISMATCH/);
  assert.match(swCode, /precacheFileMeta/);
  assert.match(swCode, /manifest\.precacheTargets/);
  assert.match(swCode, /sha256Hex\(/);
  assert.match(swCode, /cachedEntryIsValid\(/);
  assert.match(swCode, /hajimi-pwa-cache-jobs/);
  assert.match(swCode, /itemTimeoutMs/);
  assert.match(swCode, /maxAttempts/);
  assert.match(swCode, /maintenanceInProgress/);
  assert.match(swCode, /PRECACHE_BUSY/);
  assert.match(swCode, /CACHE_MAINTENANCE_BUSY/);
  assert.match(swCode, /hajimi\.pwa\.clearCacheResult/);
  // 成功预缓存不再直接删旧代：旧窗口可能仍依赖它懒加载旧 chunk。
  assert.match(swCode, /another window may/);
  // 持久化存储申请、逐文件故障详情与 SW 缓存清理通道
  assert.match(bridgeJs, /navigator\.storage\.persist/);
  assert.match(bridgeJs, /host\.pwaClearCache/);
  assert.match(bridgeJs, /host\.pwaClearCacheResult/);
  assert.match(bridgeJs, /host\.pwaApplyUpdate/);
  assert.match(bridgeJs, /failedItems/);
  assert.match(bridgeJs, /resetPrecacheWatchdog/);
  assert.match(bridgeJs, /navigator\.locks/);
  assert.match(bridgeJs, /hardware-owner/);
  assert.match(bridgeJs, /HARDWARE_BUSY/);
  assert.match(bridgeJs, /withExclusiveLockUnless/);
  assert.match(bridgeJs, /m\.precacheTargets/);
  assert.match(bridgeJs, /extraCachedEntries/);
  assert.match(bridgeJs, /missingEntriesCount/);
  // #2: failed > 0 时 ok 不得为 true
  assert.match(bridgeJs, /const allOk = failedCount === 0 && totalCount > 0 && cachedCount >= totalCount/);
  // #7: 宿主页注入构建 commit，监听 updatefound/controllerchange/visibilitychange 与 channel.json
  assert.match(html, /window\.__HAJIMI_BUILD_COMMIT__\s*=\s*"0123456789abcdef"/);
  assert.match(html, /updatefound/);
  assert.match(html, /controllerchange/);
  assert.match(html, /visibilitychange/);
  assert.match(html, /channel\.json/);
  assert.match(html, /hajimiUpdateState/);
  assert.match(html, /重试更新/);
  assert.match(html, /protocolVersion: 2/);
  assert.doesNotMatch(html, /reloadScheduled\s*=\s*true;\s*window\.location\.reload\(\)/);
  // #1: build_gh_pages.mjs 不再用 Date.now() 构造 pwaBuildVersion
  const scriptSrc = fs.readFileSync(path.join(SCRIPTS_DIR, 'build_gh_pages.mjs'), 'utf8');
  assert.doesNotMatch(scriptSrc, /pwaBuildVersion\s*=\s*`[^`]*Date\.now\(\)/);

  // 文档防漂移：PWA 行为已改为导航 network-first、失败后只补缺失项、按预期目标覆盖率显示状态。
  const webIdeDoc = fs.readFileSync(path.join(IDE_ROOT, 'docs', 'web-ide.md'), 'utf8');
  const tutorialDoc = fs.readFileSync(path.join(IDE_ROOT, 'docs', 'web-ide-tutorial.md'), 'utf8');
  const mcpDoc = fs.readFileSync(path.join(IDE_ROOT, 'docs', 'web-ide-mcp.md'), 'utf8');
  for (const [name, doc] of [
    ['web-ide.md', webIdeDoc],
    ['web-ide-tutorial.md', tutorialDoc],
    ['web-ide-mcp.md', mcpDoc],
  ] as const) {
    assert.doesNotMatch(doc, /强制重试/, `${name} 不应再描述已移除的强制全量重试`);
  }
  assert.match(webIdeDoc, /network-first/);
  assert.match(webIdeDoc, /precacheTargets/);
  assert.match(webIdeDoc, /extraCachedEntries/);
  assert.match(webIdeDoc, /继续补齐/);
  assert.doesNotMatch(webIdeDoc, /对 HTML 与 Manifest 采用 Stale-While-Revalidate/);
  assert.match(tutorialDoc, /预期预缓存目标的命中覆盖率/);
  assert.match(tutorialDoc, /继续补齐/);
  assert.match(mcpDoc, /precacheTargets/);
  const contributingDoc = fs.readFileSync(path.join(IDE_ROOT, 'CONTRIBUTING.md'), 'utf8');
  assert.match(contributingDoc, /PWA Browser End-to-End Tests/);
  assert.match(contributingDoc, /npm run test:e2e/);
});

test('PWA 离线 query 回退 (Plotter ?v=...)、完整 SDK 可选预缓存与 Zephyr 离线分片端到端', async () => {
  const pagesMod = await import(pathToFileURL(path.join(SCRIPTS_DIR, 'build_gh_pages.mjs')).href);
  const zephyrPackMod = await import(pathToFileURL(path.join(SCRIPTS_DIR, 'build_zephyr_offline_pack.mjs')).href);

  // 1. SW Cache-First 与 SWR 必须具备 ignoreSearch: true 回退（解决 Plotter webview.js?v=... 首次离线 Cache Miss）
  const swCode: string = pagesMod.renderOfflineServiceWorkerJs('abc123456789-querytest');
  assert.match(swCode, /cache\.match\(req,\s*\{\s*ignoreSearch:\s*true\s*\}\)/);
  assert.match(swCode, /caches\.match\(req,\s*\{\s*ignoreSearch:\s*true\s*\}\)/);
  assert.match(swCode, /manifest\.fullSdkAssetFiles/);
  assert.doesNotMatch(swCode, /zephyr-offline\//, 'SW 不应写死可选离线包目录名，必须消费 manifest.fullSdkAssetFiles');
  assert.match(swCode, /includeFullSdk/);

  // 2. writeAssetsManifest 正确统计基础预缓存数与完整 SDK 源码/Pyodide 清单
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hajimi-full-sdk-pwa-'));
  try {
    const outDir = path.join(tmpDir, 'dist');
    const outAssetsDir = path.join(outDir, 'assets');
    fs.mkdirSync(path.join(outAssetsDir, 'pyodide'), { recursive: true });
    fs.mkdirSync(path.join(outAssetsDir, 'zephyr-offline'), { recursive: true });
    fs.mkdirSync(path.join(outDir, 'extensions', 'serial-plotter-vscode', 'media', 'plotter', 'assets'), {
      recursive: true,
    });
    fs.writeFileSync(path.join(outAssetsDir, 'workspace-seed.json.gz'), Buffer.from([0x1f, 0x8b, 0x08]), 'binary');
    fs.writeFileSync(path.join(outAssetsDir, 'pyodide', 'pyodide.js'), '/* pyodide */', 'utf8');
    fs.writeFileSync(path.join(outAssetsDir, 'pyodide', 'pyodide.asm.wasm'), Buffer.from([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
    fs.writeFileSync(
      path.join(outDir, 'extensions', 'serial-plotter-vscode', 'media', 'plotter', 'assets', 'webview.js'),
      '/* plotter */',
      'utf8',
    );

    // 3. build_zephyr_offline_pack.mjs 打包测试树并交由 ZephyrTreeOverlay 100% 离线读取
    const fakeZephyrDir = path.join(tmpDir, 'fake-zephyr');
    fs.mkdirSync(path.join(fakeZephyrDir, 'drivers', 'can'), { recursive: true });
    fs.mkdirSync(path.join(fakeZephyrDir, 'include', 'zephyr'), { recursive: true });
    fs.mkdirSync(path.join(fakeZephyrDir, 'arch', 'x86'), { recursive: true });
    fs.writeFileSync(path.join(fakeZephyrDir, 'drivers', 'can', 'can_stm32.c'), 'int can_stm32_init(void) { return 0; }\n', 'utf8');
    fs.writeFileSync(path.join(fakeZephyrDir, 'include', 'zephyr', 'kernel.h'), '#pragma once\nvoid k_msleep(int ms);\n', 'utf8');
    fs.writeFileSync(path.join(fakeZephyrDir, 'arch', 'x86', 'ignored.c'), '// x86 should be excluded\n', 'utf8');

    const commit = '4e66dbffab0d56bca34990519c5d1cdcc98dcf36';
    assert.equal(
      zephyrPackMod.parseZephyrCommitFromWestYml(`manifest:\n  projects:\n    - name: zephyr\n      revision: ${commit}\n`),
      commit,
    );

    const packedIndex = zephyrPackMod.packZephyrDirectoryToChunks({
      zephyrDir: fakeZephyrDir,
      outDir: path.join(outAssetsDir, 'zephyr-offline'),
      commit,
    });
    assert.equal(packedIndex.totalFiles, 2);
    assert.equal(packedIndex.parts.length, 1);

    const manifestRes = pagesMod.writeAssetsManifest(outDir, outAssetsDir, {
      seedMeta: { commit: 'deadbeef' },
      gdbMeta: { gdbWasm: null, gdbJs: null, gdbLicenses: null, gdbManifest: null },
      svdResult: { svdPaths: {}, svdMeta: {} },
      perfettoMeta: { available: false, path: null },
    });
    assert.equal(manifestRes.assetsManifest.pyodideBase, 'pyodide/');
    assert.equal(manifestRes.assetsManifest.zephyrOfflineIndex, 'zephyr-offline/index.json');
    assert.ok(manifestRes.assetsManifest.fullSdkAssetFiles.includes('pyodide/pyodide.js'));
    assert.ok(manifestRes.assetsManifest.fullSdkAssetFiles.includes('zephyr-offline/index.json'));
    assert.ok(manifestRes.assetsManifest.fullSdkAssetFiles.includes('zephyr-offline/part-01.json.gz'));
    assert.equal(
      manifestRes.assetsManifest.precacheTargetCount - manifestRes.assetsManifest.basePrecacheTargetCount,
      manifestRes.assetsManifest.fullSdkAssetFiles.length,
    );

    // 4. 彻底断网（任何外部 github URL 直接抛错），验证 ZephyrTreeOverlay 从同源分片完整加载目录与文件
    const offlineBase = 'https://captainkaz.github.io/hajimi/assets/zephyr-offline/';
    const mockFetch: typeof fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (!url.startsWith(offlineBase)) {
        throw new Error(`Offline mode must not call external network: ${url}`);
      }
      const rel = url.slice(offlineBase.length);
      const abs = path.join(outAssetsDir, 'zephyr-offline', rel);
      const buf = fs.readFileSync(abs);
      return {
        ok: true,
        status: 200,
        json: async () => JSON.parse(buf.toString('utf8')),
        arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
      } as unknown as Response;
    }) as typeof fetch;

    const overlay = new ZephyrTreeOverlay(undefined, offlineBase);
    overlay.mountSdkSources('robomaster_board_c', {}, commit);
    const loadRes = await overlay.ensureUpstreamTreeLoaded({ fetchImpl: mockFetch });
    assert.equal(loadRes.loaded, true);
    assert.equal(loadRes.source, 'offline-pack');
    assert.equal(loadRes.addedCount, 2);

    const canSrc = await overlay.readText('zephyr/drivers/can/can_stm32.c', { fetchImpl: mockFetch });
    assert.ok(canSrc?.includes('can_stm32_init'), '应从同源离线分片完整读出未参编 STM32 驱动源码');
    const excluded = await overlay.readText('zephyr/arch/x86/ignored.c', { fetchImpl: mockFetch });
    assert.equal(excluded, null, '非 STM32/ARM 架构文件不应打入离线包');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('所有供应链与导出脚本通过 node --check 语法检查且包含关键扩展点', () => {
  for (const scriptName of [
    'fetch_upstream_toolchains.mjs',
    'check_upstream_updates.mjs',
    'verify_clean_provenance.mjs',
    'export_board_sdk.mjs',
    'build_gh_pages.mjs',
    'build_zephyr_offline_pack.mjs',
  ]) {
    const scriptPath = path.join(SCRIPTS_DIR, scriptName);
    assert.doesNotThrow(
      () => execFileSync(process.execPath, ['--check', scriptPath], { stdio: 'pipe' }),
      `${scriptName} 存在语法错误`,
    );
  }

  const exportSdkSrc = fs.readFileSync(path.join(SCRIPTS_DIR, 'export_board_sdk.mjs'), 'utf8');
  assert.ok(exportSdkSrc.includes('detectKconfiglibPythonDir'));
  assert.ok(exportSdkSrc.includes('/sdk/python/kconfiglib'));
  for (const bindingDir of ['gpio', 'spi', 'i2c', 'can', 'serial', 'pwm', 'adc', 'clock', 'pinctrl', 'dma', 'arm', 'st']) {
    assert.ok(exportSdkSrc.includes(`'${bindingDir}'`), `export_board_sdk.mjs 缺少核心 DTS binding 目录: ${bindingDir}`);
  }
});
