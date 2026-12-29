// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { MAMBO_CLI_TOOLS } from '../../cli/src/tool-catalog.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ideRoot = path.resolve(__dirname, '../../..');
const extRoot = path.resolve(__dirname, '..');
const packageJsonPath = path.join(extRoot, 'package.json');
const extensionSourcePath = path.join(extRoot, 'src', 'extension.ts');

// ==================== 内存构造最小合法 ARM ELF32（零磁盘二进制文件） ====================

function buildMinimalElf32(symbols: Array<{ name: string; addr: number; size: number; shndx: number; type: number }>): Uint8Array {
  const enc = new TextEncoder();
  const shstrtabChunks: number[] = [0];
  const addStr = (table: number[], s: string): number => {
    const off = table.length;
    for (const b of enc.encode(s)) table.push(b);
    table.push(0);
    return off;
  };

  const nameText = addStr(shstrtabChunks, '.text');
  const nameData = addStr(shstrtabChunks, '.data');
  const nameSymtab = addStr(shstrtabChunks, '.symtab');
  const nameStrtab = addStr(shstrtabChunks, '.strtab');
  const nameShstrtab = addStr(shstrtabChunks, '.shstrtab');

  const strtabChunks: number[] = [0];
  const symEntries: Array<{ stName: number; stValue: number; stSize: number; stInfo: number; stShndx: number }> = [
    { stName: 0, stValue: 0, stSize: 0, stInfo: 0, stShndx: 0 },
  ];
  for (const s of symbols) {
    symEntries.push({
      stName: addStr(strtabChunks, s.name),
      stValue: s.addr >>> 0,
      stSize: s.size >>> 0,
      stInfo: (1 << 4) | (s.type & 0x0f), // STB_GLOBAL
      stShndx: s.shndx,
    });
  }

  const textBytes = new Uint8Array(64);
  const dataBytes = new Uint8Array(32);
  const symtabBytes = new Uint8Array(symEntries.length * 16);
  const symView = new DataView(symtabBytes.buffer);
  for (let i = 0; i < symEntries.length; i++) {
    const e = symEntries[i];
    const base = i * 16;
    symView.setUint32(base + 0, e.stName, true);
    symView.setUint32(base + 4, e.stValue, true);
    symView.setUint32(base + 8, e.stSize, true);
    symtabBytes[base + 12] = e.stInfo;
    symtabBytes[base + 13] = 0;
    symView.setUint16(base + 14, e.stShndx, true);
  }

  const strtabBytes = new Uint8Array(strtabChunks);
  const shstrtabBytes = new Uint8Array(shstrtabChunks);

  const align4 = (n: number) => (n + 3) & ~3;
  const ehdrSize = 52;
  const offText = align4(ehdrSize);
  const offData = align4(offText + textBytes.byteLength);
  const offSymtab = align4(offData + dataBytes.byteLength);
  const offStrtab = align4(offSymtab + symtabBytes.byteLength);
  const offShstrtab = align4(offStrtab + strtabBytes.byteLength);
  const offShdrs = align4(offShstrtab + shstrtabBytes.byteLength);
  const shnum = 6; // null, .text, .data, .symtab, .strtab, .shstrtab
  const totalSize = offShdrs + shnum * 40;

  const out = new Uint8Array(totalSize);
  const dv = new DataView(out.buffer);

  // ELF32 Header (ARM LE)
  out.set([0x7f, 0x45, 0x4c, 0x46, 1, 1, 1, 0], 0);
  dv.setUint16(16, 2, true); // ET_EXEC
  dv.setUint16(18, 40, true); // EM_ARM
  dv.setUint32(20, 1, true); // EV_CURRENT
  dv.setUint32(24, 0x08000000, true); // e_entry
  dv.setUint32(32, offShdrs, true); // e_shoff
  dv.setUint16(40, ehdrSize, true); // e_ehsize
  dv.setUint16(46, 40, true); // e_shentsize
  dv.setUint16(48, shnum, true); // e_shnum
  dv.setUint16(50, 5, true); // e_shstrndx

  out.set(textBytes, offText);
  out.set(dataBytes, offData);
  out.set(symtabBytes, offSymtab);
  out.set(strtabBytes, offStrtab);
  out.set(shstrtabBytes, offShstrtab);

  const writeShdr = (
    idx: number,
    shName: number,
    shType: number,
    shFlags: number,
    shAddr: number,
    shOffset: number,
    shSize: number,
    shLink = 0,
    shInfo = 0,
    shEntsize = 0
  ) => {
    const b = offShdrs + idx * 40;
    dv.setUint32(b + 0, shName, true);
    dv.setUint32(b + 4, shType, true);
    dv.setUint32(b + 8, shFlags, true);
    dv.setUint32(b + 12, shAddr >>> 0, true);
    dv.setUint32(b + 16, shOffset, true);
    dv.setUint32(b + 20, shSize, true);
    dv.setUint32(b + 24, shLink, true);
    dv.setUint32(b + 28, shInfo, true);
    dv.setUint32(b + 32, 4, true);
    dv.setUint32(b + 36, shEntsize, true);
  };

  writeShdr(0, 0, 0, 0, 0, 0, 0);
  writeShdr(1, nameText, 1 /* SHT_PROGBITS */, 0x6 /* ALLOC|EXEC */, 0x08000000, offText, textBytes.byteLength);
  writeShdr(2, nameData, 1 /* SHT_PROGBITS */, 0x3 /* ALLOC|WRITE */, 0x20000100, offData, dataBytes.byteLength);
  writeShdr(3, nameSymtab, 2 /* SHT_SYMTAB */, 0, 0, offSymtab, symtabBytes.byteLength, 4, 1, 16);
  writeShdr(4, nameStrtab, 3 /* SHT_STRTAB */, 0, 0, offStrtab, strtabBytes.byteLength);
  writeShdr(5, nameShstrtab, 3 /* SHT_STRTAB */, 0, 0, offShstrtab, shstrtabBytes.byteLength);

  return out;
}

// ==================== 完整可控 vscode 宿主 Mock ====================

interface MockUri {
  scheme: string;
  path: string;
  fsPath: string;
  toString(): string;
}

function makeUri(raw: string): MockUri {
  const m = /^([^:]+):(.*)$/.exec(raw);
  const scheme = m ? m[1] : 'file';
  const p = m ? m[2] : raw;
  return {
    scheme,
    path: p,
    fsPath: p,
    toString: () => `${scheme}:${p}`,
  };
}

class MockEventEmitter<T> {
  private readonly listeners = new Set<(e: T) => void>();
  readonly event = (listener: (e: T) => void) => {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  };
  fire(data: T): void {
    for (const l of [...this.listeners]) {
      l(data);
    }
  }
  dispose(): void {
    this.listeners.clear();
  }
}

class MockDisposable {
  private readonly fn?: () => void;
  constructor(fn?: () => void) {
    this.fn = fn;
  }
  static from(...items: Array<{ dispose(): unknown }>): MockDisposable {
    return new MockDisposable(() => {
      for (const item of items) {
        item?.dispose?.();
      }
    });
  }
  dispose(): void {
    this.fn?.();
  }
}

class MockPosition {
  readonly line: number;
  readonly character: number;
  constructor(line: number, character: number) {
    this.line = line;
    this.character = character;
  }
}

class MockRange {
  readonly start: MockPosition;
  readonly end: MockPosition;
  constructor(a: number | MockPosition, b: number | MockPosition, c?: number, d?: number) {
    if (typeof a === 'number' && typeof b === 'number') {
      this.start = new MockPosition(a, b);
      this.end = new MockPosition(c ?? a, d ?? b);
    } else {
      this.start = a as MockPosition;
      this.end = b as MockPosition;
    }
  }
}

class MockLocation {
  readonly uri: MockUri;
  readonly range: MockRange | MockPosition;
  constructor(uri: MockUri, range: MockRange | MockPosition) {
    this.uri = uri;
    this.range = range;
  }
}

class MockDiagnostic {
  readonly range: MockRange;
  readonly message: string;
  readonly severity: number;
  source?: string;
  relatedInformation?: unknown[];
  constructor(range: MockRange, message: string, severity: number) {
    this.range = range;
    this.message = message;
    this.severity = severity;
  }
}

class MockMarkdownString {
  isTrusted = false;
  value: string;
  constructor(value = '') {
    this.value = value;
  }
  appendCodeblock(code: string): this {
    this.value += `\n\`\`\`\n${code}\n\`\`\`\n`;
    return this;
  }
  appendMarkdown(md: string): this {
    this.value += md;
    return this;
  }
}

function createVscodeHarness() {
  const registeredCommands = new Map<string, (...args: unknown[]) => unknown>();
  const registeredWebviewViews = new Map<string, unknown>();
  const retainedViews = new Set<string>();
  const registeredTreeViews = new Map<string, unknown>();
  const contextValues = new Map<string, unknown>();
  const warningPrompts: Array<{ message: string; items: string[] }> = [];
  const infoMessages: string[] = [];
  let nextWarningChoice: string | undefined;
  let nextInfoChoice: string | undefined;

  const mockVscode = {
    EventEmitter: MockEventEmitter,
    Disposable: MockDisposable,
    Position: MockPosition,
    Range: MockRange,
    Location: MockLocation,
    Diagnostic: MockDiagnostic,
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
    FileChangeType: { Changed: 1, Created: 2, Deleted: 3 },
    FilePermission: { Readonly: 1 },
    ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2 },
    StatusBarAlignment: { Left: 1, Right: 2 },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    MarkdownString: MockMarkdownString,
    Hover: class {
      readonly contents: unknown;
      readonly range?: unknown;
      constructor(contents: unknown, range?: unknown) {
        this.contents = contents;
        this.range = range;
      }
    },
    ThemeColor: class {
      readonly id: string;
      constructor(id: string) {
        this.id = id;
      }
    },
    ThemeIcon: class {
      readonly id: string;
      constructor(id: string) {
        this.id = id;
      }
    },
    TreeItem: class {
      label: string;
      collapsibleState?: number;
      constructor(label: string, collapsibleState?: number) {
        this.label = label;
        this.collapsibleState = collapsibleState;
      }
    },
    FileDecoration: class {
      propagate?: boolean;
      badge?: string;
      tooltip?: string;
      color?: unknown;
      constructor(badge?: string, tooltip?: string, color?: unknown) {
        this.badge = badge;
        this.tooltip = tooltip;
        this.color = color;
      }
    },
    FileSystemError: {
      FileNotFound: (uri?: unknown) => new Error(`FileNotFound: ${String(uri)}`),
      FileExists: (uri?: unknown) => new Error(`FileExists: ${String(uri)}`),
      FileIsADirectory: (uri?: unknown) => new Error(`FileIsADirectory: ${String(uri)}`),
      FileNotADirectory: (uri?: unknown) => new Error(`FileNotADirectory: ${String(uri)}`),
      NoPermissions: (msg?: unknown) => new Error(`NoPermissions: ${String(msg)}`),
    },
    Uri: {
      parse: (raw: string) => makeUri(raw),
      file: (fsPath: string) => makeUri(`file://${fsPath.startsWith('/') ? '' : '/'}${fsPath}`),
      joinPath: (base: MockUri, ...parts: string[]) => {
        const joined = path.posix.join(base.path || '/', ...parts);
        return makeUri(`${base.scheme}:${joined}`);
      },
    },
    env: {
      language: 'zh-cn',
      clipboard: {
        text: '',
        async readText() {
          return this.text;
        },
        async writeText(val: string) {
          this.text = val;
        },
      },
    },
    extensions: {
      getExtension: () => undefined,
    },
    commands: {
      registerCommand(id: string, cb: (...args: unknown[]) => unknown) {
        registeredCommands.set(id, cb);
        return new MockDisposable(() => {
          registeredCommands.delete(id);
        });
      },
      async executeCommand(id: string, ...args: unknown[]) {
        if (id === 'setContext' && typeof args[0] === 'string') {
          contextValues.set(args[0], args[1]);
          return undefined;
        }
        const fn = registeredCommands.get(id);
        return fn ? fn(...args) : undefined;
      },
    },
    workspace: {
      workspaceFolders: [],
      textDocuments: [],
      getConfiguration: () => ({
        get: <T>(_key: string, def?: T) => def,
      }),
      registerFileSystemProvider: () => new MockDisposable(),
      onDidSaveTextDocument: () => new MockDisposable(),
      onDidOpenTextDocument: () => new MockDisposable(),
      async openTextDocument(arg: unknown) {
        const content =
          arg && typeof arg === 'object' && 'content' in arg
            ? String((arg as { content?: string }).content ?? '')
            : '';
        return {
          uri: typeof arg === 'object' && arg && 'scheme' in arg ? arg : makeUri('untitled:doc'),
          getText: () => content,
          lineCount: content.split('\n').length,
          lineAt: (n: number) => ({ text: content.split('\n')[n] ?? '' }),
        };
      },
    },
    languages: {
      createDiagnosticCollection(name: string) {
        const map = new Map<string, unknown[]>();
        return {
          name,
          set: (uri: MockUri, diags: unknown[]) => map.set(uri.toString(), diags),
          delete: (uri: MockUri) => map.delete(uri.toString()),
          clear: () => map.clear(),
          dispose: () => map.clear(),
        };
      },
      getDiagnostics: () => [],
    },
    window: {
      activeTextEditor: undefined as unknown,
      terminals: [] as unknown[],
      createTerminal(opts: { name?: string }) {
        return {
          name: opts.name ?? 'HAJIMI West',
          show: () => {},
          dispose: () => {},
        };
      },
      onDidCloseTerminal: () => new MockDisposable(),
      onDidChangeActiveTextEditor: () => new MockDisposable(),
      registerWebviewViewProvider(viewType: string, provider: unknown, options?: { webviewOptions?: { retainContextWhenHidden?: boolean } }) {
        if (options?.webviewOptions?.retainContextWhenHidden) retainedViews.add(viewType);
        registeredWebviewViews.set(viewType, provider);
        return new MockDisposable(() => {
          registeredWebviewViews.delete(viewType);
        });
      },
      createTreeView(viewType: string, opts: unknown) {
        registeredTreeViews.set(viewType, opts);
        return {
          description: '',
          onDidExpandElement: () => new MockDisposable(),
          onDidCollapseElement: () => new MockDisposable(),
          onDidChangeVisibility: () => new MockDisposable(),
          dispose: () => {
            registeredTreeViews.delete(viewType);
          },
        };
      },
      createWebviewPanel(_viewType: string, title: string) {
        const disposeEmitter = new MockEventEmitter<void>();
        const msgEmitter = new MockEventEmitter<unknown>();
        return {
          title,
          webview: {
            html: '',
            cspSource: 'https://mock.csp',
            postMessage: async () => true,
            onDidReceiveMessage: msgEmitter.event,
            asWebviewUri: (u: unknown) => u,
          },
          reveal: () => {},
          onDidDispose: disposeEmitter.event,
          dispose: () => disposeEmitter.fire(),
        };
      },
      createStatusBarItem() {
        return {
          text: '',
          tooltip: '',
          command: '',
          backgroundColor: undefined,
          show: () => {},
          dispose: () => {},
        };
      },
      setStatusBarMessage: () => new MockDisposable(),
      async showInformationMessage(message: string, ...rest: unknown[]) {
        infoMessages.push(message);
        const buttons = rest.filter((x): x is string => typeof x === 'string');
        if (nextInfoChoice !== undefined) {
          const v = nextInfoChoice;
          nextInfoChoice = undefined;
          return v;
        }
        return buttons[0];
      },
      async showWarningMessage(message: string, ...rest: unknown[]) {
        const items = rest.filter((x): x is string => typeof x === 'string');
        warningPrompts.push({ message, items });
        return nextWarningChoice;
      },
      async showErrorMessage(message: string) {
        infoMessages.push(`ERR:${message}`);
        return undefined;
      },
      async showQuickPick() {
        return undefined;
      },
      async showInputBox() {
        return undefined;
      },
      async showTextDocument() {
        return undefined;
      },
    },
    debug: {
      registerDebugAdapterDescriptorFactory: () => new MockDisposable(),
      registerDebugConfigurationProvider: () => new MockDisposable(),
      onDidTerminateDebugSession: () => new MockDisposable(),
    },
  };

  return {
    mockVscode,
    registeredCommands,
    registeredWebviewViews,
    retainedViews,
    registeredTreeViews,
    contextValues,
    warningPrompts,
    infoMessages,
    setNextWarningChoice(v: string | undefined) {
      nextWarningChoice = v;
    },
    setNextInfoChoice(v: string | undefined) {
      nextInfoChoice = v;
    },
  };
}

function loadBundledModule<T>(entryRelPath: string, mockVscode: unknown): T {
  const entryAbs = path.resolve(ideRoot, entryRelPath);
  const result = esbuild.buildSync({
    entryPoints: [entryAbs],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    write: false,
    external: ['vscode'],
    alias: {
      'sql.js': path.resolve(ideRoot, 'packages/vscode-ext/src/just-bash-stubs/sql-js.ts'),
    },
  });
  const code = result.outputFiles[0].text;
  const nodeRequire = createRequire(import.meta.url);
  const customRequire = (id: string) => {
    if (id === 'vscode') return mockVscode;
    return nodeRequire(id);
  };
  const mod = { exports: {} as T };
  const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', code);
  fn(customRequire, mod, mod.exports, entryAbs, path.dirname(entryAbs));
  return mod.exports;
}

// ==================== 测试 1：三处 MCP 37 工具清单 100% 对齐 ====================

test('1. 三处 MCP 工具清单 (MAMBO_MCP_TOOLS / MAMBO_CLI_TOOLS / package.json) 精确为 37 项且名称、顺序、安全等级 100% 一致', () => {
  const harness = createVscodeHarness();
  const agentBridgeMod = loadBundledModule<typeof import('../src/agent-bridge.ts')>(
    'packages/vscode-ext/src/agent-bridge.ts',
    harness.mockVscode
  );
  const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')) as {
    contributes: {
      languageModelTools: Array<{ name: string; displayName: string; modelDescription: string }>;
    };
  };

  const extTools = agentBridgeMod.MAMBO_MCP_TOOLS;
  const cliTools = MAMBO_CLI_TOOLS;
  const pkgTools = pkg.contributes.languageModelTools;

  assert.equal(extTools.length, 37, 'MAMBO_MCP_TOOLS 必须精确为 37 个工具');
  assert.equal(cliTools.length, 37, 'MAMBO_CLI_TOOLS 必须精确为 37 个工具');
  assert.equal(pkgTools.length, 37, 'package.json#languageModelTools 必须精确为 37 个工具');

  const seenNames = new Set<string>();
  for (let i = 0; i < 37; i++) {
    const ext = extTools[i];
    const cli = cliTools[i];
    const lm = pkgTools[i];

    assert.ok(!seenNames.has(ext.name), `MCP 工具名重复: ${ext.name}`);
    seenNames.add(ext.name);

    assert.equal(
      cli.name,
      ext.name,
      `第 ${i + 1} 项工具名称不一致: CLI="${cli.name}" vs EXT="${ext.name}"`
    );
    assert.equal(
      lm.name,
      ext.name,
      `第 ${i + 1} 项工具名称不一致: package.json="${lm.name}" vs EXT="${ext.name}"`
    );
    assert.equal(
      cli.safetyLevel,
      ext.safetyLevel,
      `工具 "${ext.name}" 安全等级不一致: CLI=${cli.safetyLevel} vs EXT=${ext.safetyLevel}`
    );
  }

  // 确认扩展 MCP 工具均存在且安全等级准确
  const requiredNewTools: Array<[string, 0 | 1 | 2]> = [
    ['hajimi_lsp_query', 0],
    ['hajimi_build_analyze', 0],
    ['hajimi_dts_pinout', 0],
    ['hajimi_kconfig_edit', 0],
    ['hajimi_live_watch', 2],
    ['hajimi_probe_manage', 0],
    ['hajimi_repro_bundle', 0],
    ['hajimi_debug_session', 2],
    ['hajimi_trace_query', 0],
  ];
  for (const [name, level] of requiredNewTools) {
    const hit = extTools.find((t) => t.name === name);
    assert.ok(hit, `缺少新增 MCP 工具: ${name}`);
    assert.equal(hit.safetyLevel, level, `工具 ${name} 安全等级应为 Level ${level}`);
  }
});

// ==================== 测试 2：package.json 全部命令/视图在 extension.ts 注册 ====================

test('2. package.json 声明的全部命令与 7 个视图均在 extension.ts 源码中存在注册', () => {
  const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')) as {
    contributes: {
      commands: Array<{ command: string }>;
      views: Record<string, Array<{ id: string }>>;
    };
  };
  const src = fs.readFileSync(extensionSourcePath, 'utf8');

  assert.ok(pkg.contributes.commands.length >= 38, 'package.json 应声明至少 38 个命令');
  for (const cmd of pkg.contributes.commands) {
    const hasLiteral = src.includes(`'${cmd.command}'`) || src.includes(`"${cmd.command}"`);
    assert.ok(hasLiteral, `extension.ts 缺少命令注册: ${cmd.command}`);
  }

  const allViewIds = Object.values(pkg.contributes.views).flatMap((list) => list.map((v) => v.id));
  assert.deepEqual(
    allViewIds.sort(),
    ['hajimi.hexMemory', 'hajimi.liveWatch', 'hajimi.memorySystem', 'hajimi.peripherals', 'hajimi.registers', 'hajimi.rtosThreads', 'hajimi.sidebar'],
    'package.json 应声明全部 7 个核心视图'
  );
  assert.ok(
    src.includes('registerWebviewViewProvider(MamboSidebarViewProvider.viewType'),
    'extension.ts 必须注册 hajimi.sidebar 视图'
  );
  assert.ok(
    src.includes('registerWebviewViewProvider(MamboLiveWatchViewProvider.viewType'),
    'extension.ts 必须注册 hajimi.liveWatch 视图'
  );
  assert.ok(
    src.includes('registerWebviewViewProvider(MamboHexMemoryPanel.viewType'),
    'extension.ts 必须注册下边栏 hajimi.hexMemory 视图'
  );
  assert.ok(
    src.includes('registerWebviewViewProvider(MamboRtosThreadsViewProvider.viewType'),
    'extension.ts 必须注册下边栏 hajimi.rtosThreads 视图'
  );
  assert.ok(
    src.includes('registerWebviewViewProvider(MamboRegistersViewProvider.viewType'),
    'extension.ts 必须注册侧边栏 hajimi.registers 视图'
  );
  assert.ok(
    src.includes('createTreeView(SvdPeripheralViewProvider.viewType'),
    'extension.ts 必须注册 hajimi.peripherals 视图'
  );
  // 确认三处硬件写入（SVD / Live Watch / Hex Memory）全部走 enforceHardwareWriteGate
  const writeGateCount = (src.match(/arbiter\.enforceHardwareWriteGate\(/g) ?? []).length;
  assert.ok(
    writeGateCount >= 3,
    `SVD / Live Watch / Hex Memory 硬件写入必须全部走 arbiter.enforceHardwareWriteGate（当前匹配 ${writeGateCount} 处）`
  );
});

// ==================== 测试 3：sidebar-view.ts 全部 SIDEBAR_ACTIONS 均被处理 ====================

test('3. sidebar-view.ts 全部 28 个 SIDEBAR_ACTIONS 均在 extension.ts 的 runAction() 中完整处理', () => {
  const harness = createVscodeHarness();
  const sidebarMod = loadBundledModule<typeof import('../src/sidebar-view.ts')>(
    'packages/vscode-ext/src/sidebar-view.ts',
    harness.mockVscode
  );
  const src = fs.readFileSync(extensionSourcePath, 'utf8');
  const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
  assert.equal(pkg.contributes.views['hajimi-ide'][0].name, 'Control Panel');

  assert.equal(sidebarMod.SIDEBAR_ACTIONS.length, 28, 'SIDEBAR_ACTIONS 应为 14 legacy + 14 extra = 28 项');
  const llmPrompt = sidebarMod.buildLlmAgentConnectPrompt();
  assert.ok(llmPrompt.includes('https://captainkaz.github.io/hajimi/ai-connect.txt'));
  assert.ok(llmPrompt.includes('https://raw.githubusercontent.com/ttwards/mambo/master/skills/mambo/SKILL.md'));
  for (const action of sidebarMod.SIDEBAR_ACTIONS) {
    const re = new RegExp(`case\\s+['"]${action}['"]\\s*:`);
    assert.ok(re.test(src), `extension.ts 的 runAction() 缺少对 SidebarAction "${action}" 的处理分支`);
  }

  // 校验 West Terminal 全部新回调均已接线
  for (const hookName of [
    'onCreateAppRepo',
    'onOpenBuildAnalyzer',
    'onOpenPinoutInspector',
    'onOpenMenuconfig',
    'onOpenTargetConsole',
    'onManageProbes',
    'onReproBundle',
    'onFormatFile',
    'onManageOverrides',
  ]) {
    assert.ok(src.includes(`${hookName}:`), `extension.ts 缺少 West Terminal 回调接线: ${hookName}`);
  }
});

// ==================== 测试 4：端到端激活 extension.ts 并验证全部 7 个新 MCP 工具 ====================

test('4. 端到端激活 extension.ts：全量命令/视图注册 + 7 个新 MCP 工具真实调用（含 Live Watch Level 2 拦截与放行）', async () => {
  const harness = createVscodeHarness();
  const extMod = loadBundledModule<typeof import('../src/extension.ts')>(
    'packages/vscode-ext/src/extension.ts',
    harness.mockVscode
  );

  // 屏蔽网络 fetch 与 WebSocket，确保单测完全离线确定性
  const origFetch = globalThis.fetch;
  const origWebSocket = (globalThis as { WebSocket?: unknown }).WebSocket;
  const origBroadcastChannel = (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
  (globalThis as { fetch?: unknown }).fetch = undefined;
  (globalThis as { WebSocket?: unknown }).WebSocket = undefined;
  (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = undefined;

  const globalStateStore = new Map<string, unknown>();
  const subscriptions: Array<{ dispose(): void }> = [];
  const mockContext = {
    extensionUri: harness.mockVscode.Uri.parse('file:///hajimi-ide/packages/vscode-ext'),
    subscriptions,
    secrets: {
      get: async () => undefined,
      store: async () => {},
    },
    globalState: {
      get: <T>(key: string) => globalStateStore.get(key) as T | undefined,
      update: async (key: string, val: unknown) => {
        globalStateStore.set(key, val);
      },
    },
  };

  try {
    const exportsObj = await extMod.activate(mockContext as never);
    assert.equal(exportsObj.toolCount, 37, 'activate 导出 toolCount 必须为 37');

    // 验证 package.json 全部 38 个命令均已真实注册
    const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')) as {
      contributes: { commands: Array<{ command: string }> };
    };
    for (const cmd of pkg.contributes.commands) {
      assert.ok(
        harness.registeredCommands.has(cmd.command),
        `激活后命令未注册到 VS Code: ${cmd.command}`
      );
    }
    assert.ok(harness.registeredWebviewViews.has('hajimi.sidebar'), '激活后应注册 hajimi.sidebar');
    assert.ok(harness.retainedViews.has('hajimi.sidebar'));
    assert.ok(harness.registeredWebviewViews.has('hajimi.liveWatch'), '激活后应注册 hajimi.liveWatch');
    assert.ok(harness.registeredTreeViews.has('hajimi.memorySystem'));
    assert.ok(harness.registeredTreeViews.has('hajimi.peripherals'), '激活后应注册 hajimi.peripherals');

    // 准备真实工作区源码、prj.conf、zephyr.dts、zephyr.map 与最小合法 ELF32
    await exportsObj.fs.writeTextFile(
      'apps/chassis/CMakeLists.txt',
      'cmake_minimum_required(VERSION 3.20.0)\nfind_package(Zephyr)\nproject(chassis)\ntarget_sources(app PRIVATE src/main.c)\n'
    );
    await exportsObj.fs.writeTextFile(
      'apps/chassis/src/main.c',
      [
        '#include <stdint.h>',
        'float g_yaw_angle = 1.25f;',
        'int chassis_step(int speed) {',
        '    return speed * 2;',
        '}',
        'int main(void) {',
        '    return chassis_step(10);',
        '}',
        '',
      ].join('\n')
    );
    await exportsObj.fs.writeTextFile(
      'apps/chassis/prj.conf',
      'CONFIG_LOG=y\nCONFIG_LOG_DEFAULT_LEVEL=2\n'
    );
    const sampleDts = [
      '/ {',
      '  soc {',
      '    pinctrl: pin-controller@40020000 {',
      '      spi1_sck_pa5: spi1_sck_pa5 { pinmux = <STM32_PINMUX(\'A\', 5, AF5)>; };',
      '      spi1_miso_pa6: spi1_miso_pa6 { pinmux = <STM32_PINMUX(\'A\', 6, AF5)>; };',
      '    };',
      '    spi1: spi@40013000 {',
      '      compatible = "st,stm32-spi";',
      '      status = "okay";',
      '      pinctrl-0 = <&spi1_sck_pa5 &spi1_miso_pa6>;',
      '      clock-frequency = <8000000>;',
      '    };',
      '  };',
      '};',
    ].join('\n');
    await exportsObj.fs.writeTextFile('build/zephyr/zephyr.dts', sampleDts);

    const elfBytes = buildMinimalElf32([
      { name: 'chassis_step', addr: 0x08000000, size: 32, shndx: 1, type: 2 },
      { name: 'g_yaw_angle', addr: 0x20000100, size: 4, shndx: 2, type: 1 },
    ]);
    await exportsObj.fs.writeFile(exportsObj.fs.toUri('build/zephyr/zephyr.elf'), elfBytes, {
      create: true,
      overwrite: true,
    });
    exportsObj.indexer.rebuildIndex();

    // 模拟 SRAM 内存、SWD 传输、探针列表与 Pyodide 热重生成
    const sramBase = 0x20000000;
    const sramMem = new Uint8Array(0x400);
    new DataView(sramMem.buffer).setFloat32(0x100, 1.25, true); // g_yaw_angle @ 0x20000100
    let swdOpenCount = 0;
    let swdCloseCount = 0;
    let regenCalled = 0;
    const preferredSerials: Record<string, string | undefined> = {};

    exportsObj.setCoreAdapter({
      getSdkOverlayBundle: async () => ({
        sdkFiles: {
          'sdk/build/zephyr/zephyr.dts': sampleDts,
          'sdk/build/zephyr/.config': 'CONFIG_LOG=y\nCONFIG_LOG_DEFAULT_LEVEL=2\n',
        },
        zephyrCommit: '0123456789abcdef0123456789abcdef01234567',
        includeDirs: [],
        defines: [],
      }),
      setPreferredProbeSerial: (kind, serial) => {
        preferredSerials[kind] = serial;
      },
      listConnectedProbes: async () => [
        {
          kind: 'stlink',
          vendorId: 0x0483,
          productId: 0x3748,
          serialNumber: 'ST-GIMBAL-001',
          productName: 'ST-LINK/V2',
        },
        {
          kind: 'cmsis-dap',
          vendorId: 0x0d28,
          productId: 0x0204,
          serialNumber: 'DAP-CHASSIS-002',
          productName: 'CMSIS-DAP v2',
        },
      ],
      regenerateConfigWithPyodide: async (_board, _app, prjConfText) => {
        regenCalled++;
        await exportsObj.fs.writeTextFile('build/zephyr/.config', prjConfText);
        return {
          engine: 'pyodide-real',
          durationMs: 12,
          warnings: [],
          dotConfig: prjConfText,
          autoconfH: '#define CONFIG_LOG 1\n#define CONFIG_LOG_DEFAULT_LEVEL 3\n',
          zephyrDts: sampleDts,
          devicetreeGeneratedH: '',
        };
      },
      openSwdTraceTransport: async () => {
        swdOpenCount++;
        return {
          probeName: 'Mock-STLink',
          readMemory: async (addr: number, length: number) => {
            const off = (addr >>> 0) - sramBase;
            assert.ok(off >= 0 && off + length <= sramMem.byteLength, `SWD 读越界: 0x${addr.toString(16)}`);
            return sramMem.slice(off, off + length);
          },
          readMem32: async (addr: number) => {
            const off = (addr >>> 0) - sramBase;
            return new DataView(sramMem.buffer).getUint32(off, true);
          },
          writeMem32: async (addr: number, value: number) => {
            const off = (addr >>> 0) - sramBase;
            new DataView(sramMem.buffer).setUint32(off, value >>> 0, true);
          },
          close: async () => {
            swdCloseCount++;
          },
        };
      },
    });

    const callJson = async (toolName: string, args: Record<string, unknown>) => {
      const res = await exportsObj.mcpRouter.invokeTool(toolName, args);
      const parsed = JSON.parse(res.content[0].text) as Record<string, unknown>;
      return { isError: Boolean(res.isError), data: parsed };
    };

    // 4.1 hajimi_lsp_query
    const lspRes = await callJson('hajimi_lsp_query', {
      action: 'documentSymbols',
      path: 'apps/chassis/src/main.c',
    });
    assert.equal(lspRes.isError, false);
    const docSyms = lspRes.data.documentSymbols as Array<{ name: string }>;
    assert.ok(docSyms.some((s) => s.name === 'chassis_step'), 'hajimi_lsp_query 应解析出 chassis_step 函数');

    // 4.2 hajimi_build_analyze
    const buildRes = await callJson('hajimi_build_analyze', {
      board: 'robomaster_board_c',
      topN: 10,
    });
    assert.equal(buildRes.isError, false);
    assert.equal(buildRes.data.ok, true);
    const topSyms = buildRes.data.topSymbols as Array<{ name: string; size: number }>;
    assert.ok(topSyms.some((s) => s.name === 'chassis_step' && s.size === 32), 'hajimi_build_analyze 应解析出 ELF 符号体积');

    // 4.3 hajimi_dts_pinout（含删除 build/zephyr/zephyr.dts 后回退 sdk/generated/zephyr.dts）
    const pinRes1 = await callJson('hajimi_dts_pinout', { board: 'robomaster_board_c' });
    assert.equal(pinRes1.isError, false);
    assert.equal(pinRes1.data.dtsPath, 'build/zephyr/zephyr.dts');
    const pins1 = pinRes1.data.pins as Array<{ pin: string }>;
    assert.ok(pins1.some((p) => p.pin === 'PA5'), 'hajimi_dts_pinout 应提取出 PA5 引脚');

    await exportsObj.fs.delete(exportsObj.fs.toUri('build/zephyr/zephyr.dts'), { recursive: false });
    const pinRes2 = await callJson('hajimi_dts_pinout', { board: 'robomaster_board_c' });
    assert.equal(pinRes2.isError, false);
    assert.equal(pinRes2.data.dtsPath, 'sdk/generated/zephyr.dts', '未构建时必须自动回退读 sdk/generated/zephyr.dts');

    // 4.4 hajimi_kconfig_edit
    const kcSearch = await callJson('hajimi_kconfig_edit', {
      action: 'search',
      app: 'apps/chassis',
      query: 'LOG_DEFAULT_LEVEL',
    });
    assert.equal(kcSearch.isError, false);
    assert.ok((kcSearch.data.totalMatches as number) >= 1, 'hajimi_kconfig_edit search 应命中 CONFIG_LOG_DEFAULT_LEVEL');

    const kcApply = await callJson('hajimi_kconfig_edit', {
      action: 'apply',
      app: 'apps/chassis',
      edits: { CONFIG_LOG_DEFAULT_LEVEL: 3 },
      regenerate: true,
    });
    assert.equal(kcApply.isError, false);
    assert.equal(regenCalled, 1, 'hajimi_kconfig_edit apply 应触发 Pyodide 热重生成');
    assert.ok(
      exportsObj.fs.readTextFile('apps/chassis/prj.conf').includes('CONFIG_LOG_DEFAULT_LEVEL=3'),
      'prj.conf 应已原地更新'
    );

    // 4.5 hajimi_live_watch：add + sample + Level 2 写拦截 + Level 2 写放行
    const lwAdd = await callJson('hajimi_live_watch', {
      action: 'add',
      expression: 'g_yaw_angle',
      type: 'f32',
    });
    assert.equal(lwAdd.isError, false);
    assert.equal((lwAdd.data.entry as { address: number }).address, 0x20000100);

    const lwSample = await callJson('hajimi_live_watch', { action: 'sample' });
    assert.equal(lwSample.isError, false);
    const samples = lwSample.data.samples as Array<{ expression: string; value: number }>;
    assert.equal(samples[0].expression, 'g_yaw_angle');
    assert.ok(Math.abs(samples[0].value - 1.25) < 1e-5, 'SWD 采样应精确读出 f32 值 1.25');
    assert.equal(swdCloseCount, swdOpenCount, '单次采样完成后必须立刻 close() 释放探针');

    // Level 2 门禁拦截测试：用户未点击确认按钮
    harness.setNextWarningChoice(undefined);
    const lwWriteBlocked = await callJson('hajimi_live_watch', {
      action: 'write',
      expression: 'g_yaw_angle',
      type: 'f32',
      value: 9.5,
    });
    assert.equal(lwWriteBlocked.isError, true, '用户拒绝 Level 2 门禁时 hajimi_live_watch write 必须返回错误');
    assert.equal(lwWriteBlocked.data.blocked, true, '响应必须标明 blocked: true');
    assert.ok(
      Math.abs(new DataView(sramMem.buffer).getFloat32(0x100, true) - 1.25) < 1e-5,
      '被门禁拦截后目标 SRAM 绝不可被改写'
    );

    // Level 2 门禁放行测试：用户显式点击确认断电按钮
    harness.setNextWarningChoice('我已断开动力电源并允许执行');
    const lwWriteAllowed = await callJson('hajimi_live_watch', {
      action: 'write',
      expression: 'g_yaw_angle',
      type: 'f32',
      value: 3.5,
      powerDisconnectedConfirmed: true,
    });
    assert.equal(lwWriteAllowed.isError, false, '通过 Level 2 门禁后写入应成功');
    assert.ok(
      Math.abs(new DataView(sramMem.buffer).getFloat32(0x100, true) - 3.5) < 1e-5,
      '通过门禁后目标 SRAM 应被精确写入为 3.5'
    );
    assert.equal(swdCloseCount, swdOpenCount, '写回完成后必须立刻 close() 释放探针');

    // 4.5b hajimi_live_watch (export_csv)：零弹窗直接返回 CSV 历史样本
    const lwCsv = await callJson('hajimi_live_watch', { action: 'export_csv', maxRows: 50 });
    assert.equal(lwCsv.isError, false, 'export_csv 必须为 Level 0 只读放行');
    assert.ok(String(lwCsv.data.csv).startsWith('timestamp_ms,id,expression,type,value'));
    assert.ok(Number(lwCsv.data.rowCount) >= 2, '应导出前面采样与写回留存的至少 2 条 CSV 记录');
    assert.ok(String(lwCsv.data.csv).includes('g_yaw_angle'));

    // 4.6 hajimi_probe_manage
    const probeList = await callJson('hajimi_probe_manage', { action: 'list' });
    assert.equal(probeList.isError, false);
    const probes = probeList.data.probes as Array<{ id: string; serialNumber: string }>;
    assert.equal(probes.length, 2, '应枚举到 ST-Link 与 CMSIS-DAP 共 2 台探针');
    const stProbe = probes.find((p) => p.serialNumber === 'ST-GIMBAL-001')!;

    const probeAlias = await callJson('hajimi_probe_manage', {
      action: 'alias',
      probeId: stProbe.id,
      alias: '云台-STLink',
    });
    assert.equal(probeAlias.isError, false);
    assert.ok(String(probeAlias.data.label).includes('云台-STLink'));

    const probeSelect = await callJson('hajimi_probe_manage', {
      action: 'select',
      kind: 'stlink',
      probeId: stProbe.id,
    });
    assert.equal(probeSelect.isError, false);
    assert.equal(preferredSerials.stlink, 'ST-GIMBAL-001', '切换探针后必须同步 preferredSerial 到 adapter');
    assert.ok(globalStateStore.has('hajimi.probeRegistry.v1'), 'ProbeRegistry 必须持久化至 context.globalState');

    // 4.7 hajimi_repro_bundle：export + inspect + 篡改检测
    const reproExport = await callJson('hajimi_repro_bundle', {
      action: 'export',
      title: '底盘电机异常复现',
    });
    assert.equal(reproExport.isError, false);
    assert.equal(reproExport.data.ok, true);
    const exportedBundle = reproExport.data.bundle as Record<string, unknown>;
    assert.equal(exportedBundle.schemaVersion, 1);

    const reproInspectOk = await callJson('hajimi_repro_bundle', {
      action: 'inspect',
      bundleJson: JSON.stringify(exportedBundle),
    });
    assert.equal(reproInspectOk.isError, false);
    assert.equal((reproInspectOk.data.summary as { title: string }).title, '底盘电机异常复现');

    const tampered = { ...exportedBundle, title: '被恶意篡改的标题' };
    const reproInspectTampered = await callJson('hajimi_repro_bundle', {
      action: 'inspect',
      bundleJson: JSON.stringify(tampered),
    });
    assert.equal(reproInspectTampered.isError, true, '被篡改的现场包必须被 SHA-256 校验拦截');
    assert.equal(reproInspectTampered.data.errorCode, 'CHECKSUM_MISMATCH');

    // 4.8 hajimi_debug_session：status 走 Level 0，start 与写命令走 Level 2 安全门禁
    const dbgStatus = await callJson('hajimi_debug_session', { action: 'status' });
    assert.equal(dbgStatus.isError, false, 'debug_session(status) 必须走 Level 0');
    assert.equal(dbgStatus.data.active, false);

    harness.setNextWarningChoice(undefined);
    const dbgStartBlocked = await callJson('hajimi_debug_session', { action: 'start' });
    assert.equal(dbgStartBlocked.isError, true, '用户拒绝 Level 2 门禁时 start 必须被拦截');
    assert.equal(dbgStartBlocked.data.blocked, true);

    const dbgExecWriteBlocked = await callJson('hajimi_debug_session', {
      action: 'exec',
      command: 'monitor reset halt',
    });
    assert.equal(dbgExecWriteBlocked.isError, true, '非只读 GDB 命令必须触发 Level 2 拦截');
    assert.equal(dbgExecWriteBlocked.data.blocked, true);

    const dbgExecReadOnlyNoSession = await callJson('hajimi_debug_session', {
      action: 'exec',
      command: 'disassemble /m main',
    });
    assert.equal(dbgExecReadOnlyNoSession.isError, true);
    assert.equal(dbgExecReadOnlyNoSession.data.blocked, undefined, '只读 GDB 命令不应触发 Level 2 门禁拦截');

    // 4.9 hajimi_trace_query：先注入真实 .pftrace，再用标准 SQL 查询
    const { encodePerfettoTrace } = await import('../../core/src/perfetto-encoder.ts');
    const samplePftrace = encodePerfettoTrace({
      title: 'mambo-test',
      processes: [{ pid: 1, name: 'mambo-test' }],
      threads: [{ pid: 1, tid: 7, name: 'pid_loop' }],
      tracks: [{ uuid: 7001, pid: 1, tid: 7, name: 'pid_loop' }],
      slices: [
        { trackUuid: 7001, name: 'imu_filter', category: 'ctrl', tsNs: 1000, durNs: 45_000, phase: 'complete' },
        { trackUuid: 7001, name: 'imu_filter', category: 'ctrl', tsNs: 60_000, durNs: 75_000, phase: 'complete' },
      ],
    });
    await exportsObj.perfettoView.loadTraceBuffer(samplePftrace, 'test-trace');

    const sqlTables = await callJson('hajimi_trace_query', { sql: 'SHOW TABLES' });
    assert.equal(sqlTables.isError, false);
    assert.equal(sqlTables.data.rowCount, 8);

    const sqlAgg = await callJson('hajimi_trace_query', {
      sql: 'SELECT name, COUNT(*) AS cnt, MAX(dur) AS max_dur FROM slice GROUP BY name',
    });
    assert.equal(sqlAgg.isError, false);
    const sqlRows = sqlAgg.data.rows as Array<{ name: string; cnt: number; max_dur: number }>;
    assert.equal(sqlRows.length, 1);
    assert.equal(sqlRows[0].name, 'imu_filter');
    assert.equal(sqlRows[0].cnt, 2);
    assert.equal(sqlRows[0].max_dur, 75_000);
  } finally {
    extMod.deactivate();
    for (const d of subscriptions) {
      try {
        d.dispose();
      } catch {
        // ignore
      }
    }
    (globalThis as { fetch?: unknown }).fetch = origFetch;
    (globalThis as { WebSocket?: unknown }).WebSocket = origWebSocket;
    (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = origBroadcastChannel;
  }
});

test('5. isGdbConsoleCommandReadOnly 严格区分只读检视与写/控制命令', () => {
  const harness = createVscodeHarness();
  const gdbMod = loadBundledModule<typeof import('../src/gdb-debug-adapter.ts')>(
    'packages/vscode-ext/src/gdb-debug-adapter.ts',
    harness.mockVscode
  );

  for (const roCmd of [
    'bt',
    'bt full',
    'where',
    'info registers',
    'info locals',
    'info threads',
    'disassemble /m main',
    'disas $pc-16,+64',
    'x/16i $pc',
    'x/32wx 0x20000000',
    'p g_tick',
    'p/x *(uint32_t *)0xE000ED28',
    'p sizeof(int)',
    'list main',
    'ptype g_tick',
    'monitor threads',
    '-stack-list-frames',
    '-data-disassemble -s 0x08000000 -e 0x08000020 -- 0',
  ]) {
    assert.equal(gdbMod.isGdbConsoleCommandReadOnly(roCmd), true, `只读命令应判为 true: ${roCmd}`);
  }

  for (const rwCmd of [
    'b main',
    'hbreak src/main.c:12',
    'c',
    'continue',
    'n',
    'next',
    'step',
    'si',
    'finish',
    'delete 1',
    'set var g_tick = 42',
    'p g_tick = 42',
    'p g_tick++',
    'p motor_enable()',
    'call motor_enable()',
    'monitor reset halt',
    'bt; continue',
    '-exec-continue',
    '-break-insert main',
  ]) {
    assert.equal(gdbMod.isGdbConsoleCommandReadOnly(rwCmd), false, `非只读命令必须判为 false: ${rwCmd}`);
  }
});

test('6. build_gh_pages 渲染的 index.html 包含 AI 自发现元数据 (ai-connect.txt / llms.txt / JSON-LD / noscript)', async () => {
  const pagesMod = await import('../../../scripts/build_gh_pages.mjs');
  const html = pagesMod.renderStandaloneIndexHtml({
    mamboId: 'captainkaz.hajimi-vscode',
    plotterId: 'captainkaz.serial-plotter-vscode',
    vscodeVersion: '1.151.1',
  });
  assert.ok(html.includes('href="./ai-connect.txt"'), 'index.html 必须链接 ./ai-connect.txt');
  assert.ok(html.includes('href="./llms.txt"'), 'index.html 必须链接 ./llms.txt');
  assert.ok(html.includes('application/ld+json'), 'index.html 必须包含 JSON-LD 结构化元数据');
  assert.ok(html.includes('<noscript>'), 'index.html 必须包含供非 JS 抓取器读取的 noscript 区块');
  assert.ok(html.includes('node packages/cli/dist/cli.js mcp'), 'index.html 必须提供可立即执行的源码直跑 MCP 桥接命令');
  assert.ok(html.includes('37 MCP Tools'), 'index.html 必须声明 37 个 MCP 工具');
});

test('7. 配置命名空间 (#20): 扩展所有配置读取均以 hajimi 为主命名空间且在 package.json 完整声明', () => {
  const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')) as {
    contributes: {
      configuration: {
        properties: Record<string, unknown>;
      };
    };
  };
  const declaredProps = new Set(Object.keys(pkg.contributes.configuration.properties));
  const requiredKeys = [
    'hajimi.defaultBoard',
    'hajimi.defaultRunner',
    'hajimi.agent.hardwareAuthMode',
    'hajimi.bridge.wsUrl',
    'hajimi.workspace.seedUrl',
    'hajimi.pyodide.indexUrl',
  ];
  for (const k of requiredKeys) {
    assert.ok(declaredProps.has(k), `package.json#contributes.configuration 缺少配置声明: ${k}`);
  }

  const extSrc = fs.readFileSync(extensionSourcePath, 'utf8');
  const termSrc = fs.readFileSync(path.join(extRoot, 'src', 'west-terminal.ts'), 'utf8');
  assert.ok(extSrc.includes("getConfiguration('hajimi')"), 'extension.ts 必须优先读取 hajimi 配置命名空间');
  assert.ok(termSrc.includes("getConfiguration('hajimi')"), 'west-terminal.ts 必须优先读取 hajimi 配置命名空间');
});

test('8. 工具描述 (#22) 与 ai-connect.txt 契约 (#12) 及 CLI 打包/SKILL 资源 (#21/#13) 100% 对齐', async () => {
  const harness = createVscodeHarness();
  const agentBridgeMod = loadBundledModule<typeof import('../src/agent-bridge.ts')>(
    'packages/vscode-ext/src/agent-bridge.ts',
    harness.mockVscode
  );
  const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')) as {
    contributes: {
      languageModelTools: Array<{ name: string; modelDescription: string }>;
    };
  };

  // #22: 三处 hajimi_lsp_query 不得出现 clangd，且与 hajimi_git_create_pr 描述三端一致
  for (const toolName of ['hajimi_lsp_query', 'hajimi_git_create_pr']) {
    const extDesc = agentBridgeMod.MAMBO_MCP_TOOLS.find((t) => t.name === toolName)?.description ?? '';
    const cliDesc = MAMBO_CLI_TOOLS.find((t) => t.name === toolName)?.description ?? '';
    const pkgDesc = pkg.contributes.languageModelTools.find((t) => t.name === toolName)?.modelDescription ?? '';
    assert.equal(cliDesc, extDesc, `${toolName} 在 CLI 与 EXT 的描述必须一致`);
    assert.equal(pkgDesc, extDesc, `${toolName} 在 package.json 与 EXT 的描述必须一致`);
    assert.ok(!/clangd/i.test(extDesc), `${toolName} 描述不得包含不存在的 Clangd`);
  }

  // #12: ai-connect.txt 必须包含全部 37 个工具名及其必填参数名
  const aiConnectText = fs.readFileSync(path.join(ideRoot, 'docs', 'web-ide-ai-connect.txt'), 'utf8');
  for (const tool of MAMBO_CLI_TOOLS) {
    const lineRe = new RegExp(`^\\s*\\d+\\.\\s+${tool.name}\\b[^\\n]*\\{([^}]*)\\}`, 'm');
    const match = lineRe.exec(aiConnectText);
    assert.ok(match, `docs/web-ide-ai-connect.txt 缺少工具参数签名行: ${tool.name}`);
    const paramBlock = match[1];
    for (const reqKey of tool.inputSchema.required ?? []) {
      assert.ok(
        new RegExp(`\\b${reqKey}\\*`).test(paramBlock),
        `ai-connect.txt 中 ${tool.name} 缺少必填参数标记 "${reqKey}*" (当前: {${paramBlock}})`
      );
    }
    for (const propKey of Object.keys(tool.inputSchema.properties)) {
      assert.ok(
        new RegExp(`\\b${propKey}\\b`).test(paramBlock),
        `ai-connect.txt 中 ${tool.name} 缺少参数 "${propKey}" (当前: {${paramBlock}})`
      );
    }
  }

  // #21 & #13: CLI 产物完整且 resources/read 返回完整 SKILL.md（而非 7 行 fallback）
  const cliDistIndex = path.join(ideRoot, 'packages', 'cli', 'dist', 'index.js');
  const cliDistTypes = path.join(ideRoot, 'packages', 'cli', 'dist', 'index.d.ts');
  const cliDistBin = path.join(ideRoot, 'packages', 'cli', 'dist', 'cli.js');
  assert.ok(fs.existsSync(cliDistIndex), 'packages/cli/dist/index.js 必须存在');
  assert.ok(fs.existsSync(cliDistTypes), 'packages/cli/dist/index.d.ts 必须存在');
  assert.ok(fs.existsSync(cliDistBin), 'packages/cli/dist/cli.js 必须存在');

  const cliExports = (await import(pathToFileURL(cliDistIndex).href)) as {
    MamboStdioMcpServer: new (bridge: unknown) => { readSkillResource(): Promise<string> };
    MAMBO_CLI_TOOLS: readonly unknown[];
  };
  assert.equal(cliExports.MAMBO_CLI_TOOLS.length, 37);
  const server = new cliExports.MamboStdioMcpServer({});
  const skillText = await server.readSkillResource();
  assert.ok(skillText.length > 2000, `mambo://skills/mambo 应返回完整 SKILL.md，实际仅 ${skillText.length} 字节`);
  assert.ok(skillText.includes('# Mambo'), 'SKILL.md 应包含主标题 # Mambo');
});

test('9. 文档一致性与防漂移 (#11/#14/#16/#18/#19/#23): 相对链接、工具数、侧边栏分区、App 六件套与 Node 版本统一', () => {
  const mdFiles = [
    path.join(ideRoot, 'README.md'),
    path.join(ideRoot, 'README.en.md'),
    path.join(ideRoot, 'CONTRIBUTING.md'),
    path.join(ideRoot, 'packages', 'vscode-ext', 'README.md'),
    path.join(ideRoot, 'docs', 'web-ide.md'),
    path.join(ideRoot, 'docs', 'web-ide-tutorial.md'),
    path.join(ideRoot, 'docs', 'web-ide-mcp.md'),
  ];

  // #11: 所有 Markdown 相对链接与 <img src> 必须真实存在，且不残留 tools/mambo-ide
  for (const mdPath of mdFiles) {
    const relDoc = path.relative(ideRoot, mdPath);
    const content = fs.readFileSync(mdPath, 'utf8');
    assert.ok(!content.includes('tools/mambo-ide'), `${relDoc} 不应残留拆分前路径 tools/mambo-ide`);

    const linkRegex = /(?:\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<img\b[^>]*\bsrc="([^"]+)")/g;
    for (const match of content.matchAll(linkRegex)) {
      const rawTarget = (match[1] ?? match[2] ?? '').trim();
      if (!rawTarget || /^(?:https?:|mailto:|data:|#)/i.test(rawTarget)) continue;
      const cleanTarget = rawTarget.split('#')[0].split('?')[0];
      if (!cleanTarget) continue;
      const resolved = path.resolve(path.dirname(mdPath), cleanTarget);
      assert.ok(
        fs.existsSync(resolved),
        `${relDoc} 存在无效相对链接 "${rawTarget}" (解析为 ${path.relative(ideRoot, resolved)})`
      );
    }
  }

  // #14 & #18: 文档与包元数据中的 MCP 工具数量均对齐 MAMBO_CLI_TOOLS.length (37)
  const expectedCount = MAMBO_CLI_TOOLS.length;
  assert.equal(expectedCount, 37);
  const countCheckFiles = [
    path.join(ideRoot, 'docs', 'web-ide.md'),
    path.join(ideRoot, 'docs', 'web-ide-tutorial.md'),
    path.join(ideRoot, 'docs', 'web-ide-mcp.md'),
    path.join(ideRoot, 'docs', 'web-ide-ai-connect.txt'),
    path.join(ideRoot, 'packages', 'vscode-ext', 'README.md'),
    path.join(ideRoot, 'packages', 'vscode-ext', 'package.json'),
  ];
  for (const filePath of countCheckFiles) {
    const rel = path.relative(ideRoot, filePath);
    const text = fs.readFileSync(filePath, 'utf8');
    assert.ok(!/(?:35\s*工具|35-tool|27-tool)/i.test(text), `${rel} 仍残留过期 MCP 工具数 (35/27)`);
    assert.ok(text.includes(String(expectedCount)), `${rel} 应包含当前 MCP 工具数 ${expectedCount}`);
  }
  const readmeText = fs.readFileSync(path.join(ideRoot, 'README.md'), 'utf8');
  assert.ok(!readmeText.includes('Inspection HAJIMI'), 'README.md 不应重复出现 Inspection HAJIMI');

  // #16: 侧边栏折叠分区名与 sidebar-view.ts 真实源码一致
  const sidebarSrc = fs.readFileSync(path.join(extRoot, 'src', 'sidebar-view.ts'), 'utf8');
  const expectedSections = [
    '静态分析与配置（不占探针）',
    '规范检查与赛场工具',
    '高级构建与硬件设置',
  ];
  for (const sec of expectedSections) {
    assert.ok(sidebarSrc.includes(`<summary>${sec}</summary>`), `sidebar-view.ts 缺少预期折叠分区: ${sec}`);
  }
  for (const docPath of [path.join(ideRoot, 'docs', 'web-ide.md'), path.join(ideRoot, 'docs', 'web-ide-tutorial.md')]) {
    const text = fs.readFileSync(docPath, 'utf8');
    assert.ok(!text.includes('诊断分析与赛场工具'), `${path.basename(docPath)} 不应残留过期分区名「诊断分析与赛场工具」`);
  }

  // #19: 教程新建 App 六件套清单与 buildNewAppScaffoldFiles() 返回键一致
  const harness = createVscodeHarness();
  const repoMgrMod = loadBundledModule<typeof import('../src/repo-workspace-manager.ts')>(
    'packages/vscode-ext/src/repo-workspace-manager.ts',
    harness.mockVscode
  );
  const scaffoldKeys = Object.keys(
    repoMgrMod.buildNewAppScaffoldFiles({ appName: 'my_first_motor', board: 'robomaster_board_c' })
  );
  assert.equal(scaffoldKeys.length, 6);
  const tutorialText = fs.readFileSync(path.join(ideRoot, 'docs', 'web-ide-tutorial.md'), 'utf8');
  assert.ok(!tutorialText.includes('应用四件套'), 'docs/web-ide-tutorial.md 不应残留矛盾的「应用四件套」');
  for (const fileName of scaffoldKeys) {
    assert.ok(
      tutorialText.includes(`\`${fileName}\``),
      `docs/web-ide-tutorial.md 缺少新建 App 六件套文件说明: ${fileName}`
    );
  }

  // #23: 根/core/cli package.json 的 engines.node 统一为 >=22.6.0
  for (const pkgRel of ['package.json', 'packages/core/package.json', 'packages/cli/package.json']) {
    const pkgJson = JSON.parse(fs.readFileSync(path.join(ideRoot, pkgRel), 'utf8')) as {
      engines?: { node?: string };
    };
    assert.equal(pkgJson.engines?.node, '>=22.6.0', `${pkgRel} engines.node 应统一为 >=22.6.0`);
  }
});

test('10. 完整 SDK 离线体验: 侧边栏默认勾选完整 SDK 源码与 Pyodide，且浏览器环境优先走同源 Pyodide', () => {
  const sidebarSrc = fs.readFileSync(path.join(extRoot, 'src', 'sidebar-view.ts'), 'utf8');
  assert.ok(sidebarSrc.includes('id="pwaIncludeFullSdk" checked'), '侧边栏应默认勾选完整 SDK 离线复选框');
  assert.ok(sidebarSrc.includes('含完整 SDK 源码与 Pyodide'), '侧边栏文案应明确为「含完整 SDK 源码与 Pyodide」');

  const extSrc = fs.readFileSync(extensionSourcePath, 'utf8');
  assert.ok(
    extSrc.includes('new ZephyrTreeOverlay(undefined, `${assetsBaseUrl}zephyr-offline/`)'),
    'extension.ts 应向 ZephyrTreeOverlay 注入同源 zephyr-offline 目录',
  );
  assert.ok(extSrc.includes('pwaIncludeFullSdk: true'), 'extension.ts 默认状态应开启 pwaIncludeFullSdk');

  const termSrc = fs.readFileSync(path.join(extRoot, 'src', 'west-terminal.ts'), 'utf8');
  assert.ok(
    termSrc.includes("vscode.Uri.joinPath(extUri, '..', '..', 'assets', 'pyodide')"),
    'west-terminal.ts 浏览器环境应默认优先解析同源 assets/pyodide/',
  );
});

test('11. 语义化版本系统 (release-please): 四包版本号、manifest 与 extra-files 100% 对齐且侧边栏渲染版本徽章', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(ideRoot, '.release-please-manifest.json'), 'utf8')
  ) as Record<string, string>;
  const rpConfig = JSON.parse(
    fs.readFileSync(path.join(ideRoot, 'release-please-config.json'), 'utf8')
  ) as {
    packages: { '.': { 'extra-files': Array<{ path: string; jsonpath: string }> } };
  };
  const expectedVer = manifest['.'];
  assert.match(expectedVer, /^\d+\.\d+\.\d+$/);

  const subPkgs = [
    'packages/core/package.json',
    'packages/vscode-ext/package.json',
    'packages/cli/package.json',
  ];
  for (const rel of ['package.json', ...subPkgs]) {
    const pkgJson = JSON.parse(fs.readFileSync(path.join(ideRoot, rel), 'utf8')) as { version?: string };
    assert.equal(pkgJson.version, expectedVer, `${rel} version 必须与 .release-please-manifest.json 一致`);
  }
  const extraPaths = new Set(rpConfig.packages['.']['extra-files'].map((f) => f.path));
  for (const sub of subPkgs) {
    assert.ok(extraPaths.has(sub), `release-please-config.json 必须通过 extra-files 同步 ${sub}`);
  }

  const sidebarSrc = fs.readFileSync(path.join(extRoot, 'src', 'sidebar-view.ts'), 'utf8');
  assert.ok(sidebarSrc.includes('id="versionBadge"'), '侧边栏应渲染版本徽章 versionBadge');
});

test('12. 启动挂载竞态: 恢复的 SDK 标签页等待 Overlay 挂载完成而非误报 FileNotFound，且 FS 层不写死覆盖层目录名', async () => {
  const harness = createVscodeHarness();
  const fsMod = loadBundledModule<typeof import('../src/hajimi-fs-provider.ts')>(
    'packages/vscode-ext/src/hajimi-fs-provider.ts',
    harness.mockVscode
  );
  const coreMod = await import('../../core/src/zephyr-tree-overlay.ts');

  const memFs = new fsMod.MamboFsProvider();
  const overlay = new coreMod.ZephyrTreeOverlay();
  memFs.attachZephyrOverlay(overlay as never);
  const provider = memFs.asVsCodeProvider();

  let finishMount!: () => void;
  memFs.registerStartupMount(
    new Promise<void>((resolve) => {
      finishMount = () => {
        overlay.mountSdkSources('robomaster_board_c', {
          'zephyr/include/zephyr/kernel.h': 'void k_msleep(int ms);\n',
        });
        resolve();
      };
    })
  );

  const kernelUri = memFs.toUri('zephyr/include/zephyr/kernel.h');
  const pendingRead = Promise.resolve(provider.readFile(kernelUri));
  const pendingStat = Promise.resolve(provider.stat(kernelUri));
  setTimeout(() => finishMount(), 20);
  const bytes = await pendingRead;
  assert.ok(new TextDecoder().decode(bytes).includes('k_msleep'), '挂载完成后应读出恢复标签页的内容');
  assert.ok(await pendingStat, '挂载完成后 stat 应成功而非 FileNotFound');

  // 挂载全部结束后，真正不存在的文件仍应立即 FileNotFound
  await assert.rejects(Promise.resolve(provider.stat(memFs.toUri('zephyr/not-exist.h'))));

  // FS 层只从覆盖层获取命名空间，不自行写死目录名
  assert.deepEqual(memFs.getOverlayRootDirs(), overlay.getRootDirs());
  assert.equal(memFs.isOverlayPath('zephyr/kernel/sched.c'), true);
  assert.equal(memFs.isOverlayPath('build/zephyr/.config'), false);
  const fsSrc = fs.readFileSync(path.join(extRoot, 'src', 'hajimi-fs-provider.ts'), 'utf8');
  assert.doesNotMatch(fsSrc, /'zephyr\/'|'modules\/'|'sdk\/generated'/, 'hajimi-fs-provider.ts 不应写死覆盖层目录名');
});

test('工作区种子批量写入，重复加载跳过未变文件并保留本地编辑', async () => {
  const harness = createVscodeHarness();
  const { MamboFsProvider } = loadBundledModule<typeof import('../src/hajimi-fs-provider.ts')>(
    'packages/vscode-ext/src/hajimi-fs-provider.ts',
    harness.mockVscode
  );
  const workspace = new MamboFsProvider();
  const batches: string[][] = [];
  const db = {
    transaction() {
      const paths: string[] = [];
      batches.push(paths);
      const tx = {
        objectStore: () => ({ put: (record: { path: string }) => paths.push(record.path) }),
        oncomplete: () => {},
      };
      queueMicrotask(() => tx.oncomplete());
      return tx;
    },
  };
  Object.assign(workspace, { db });
  const seed = {
    'main.c': { content: 'original', sha: 'v1' },
    'app.conf': { content: 'CONFIG_LOG=y', sha: 'config' },
  };
  await workspace.applySeedEntries(seed);
  assert.deepEqual(batches, [['main.c', 'app.conf']]);
  await workspace.applySeedEntries(seed);
  assert.equal(batches.length, 1);
  await workspace.writeTextFile('main.c', 'local');
  const report = await workspace.applySeedEntries({
    'main.c': { content: 'upstream', sha: 'v2' },
    'app.conf': 'CONFIG_LOG=n',
  });
  assert.deepEqual(report.conflicts, [{ path: 'main.c', baseSha: 'v1', seedSha: 'v2' }]);
  assert.equal(workspace.readTextFile('main.c'), 'local');
  assert.equal(workspace.readTextFile('app.conf'), 'CONFIG_LOG=n');
  assert.deepEqual(batches.at(-1), ['app.conf']);
});

const WEBVIEW_TARGETS: Array<[string, string]> = [
  ['sidebar-view.ts', 'MamboSidebarViewProvider'],
  ['build-analyzer-view.ts', 'MamboBuildAnalyzerPanel'],
  ['crash-inspector-view.ts', 'MamboCrashInspectorPanel'],
  ['hex-memory-view.ts', 'MamboHexMemoryPanel'],
  ['kconfig-menuconfig-view.ts', 'MamboMenuconfigPanel'],
  ['live-watch-view.ts', 'MamboLiveWatchViewProvider'],
  ['perfetto-view.ts', 'PerfettoTraceViewProvider'],
  ['pinout-dts-view.ts', 'MamboPinoutInspectorPanel'],
  ['registers-view.ts', 'MamboRegistersViewProvider'],
  ['rtos-threads-view.ts', 'MamboRtosThreadsViewProvider'],
  ['target-console-view.ts', 'MamboTargetConsolePanel'],
];

/** 渲染各 Webview 的完整 HTML（用宽松 this 代理跳过完整构造流程），返回 HTML 与内联脚本 */
function renderWebviewForTest(file: string, className: string): { html: string; scripts: string[] } {
  const harness = createVscodeHarness();
  const mod = loadBundledModule<Record<string, { prototype: { renderHtml: (w: unknown) => string } }>>(
    `packages/vscode-ext/src/${file}`,
    harness.mockVscode
  );
  const Cls = mod[className];
  assert.ok(Cls, `${file} 应导出 ${className}`);
  // 缺失字段返回可无限链式调用的空桩
  const stub: unknown = new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === Symbol.toPrimitive) return () => '';
      if (prop === Symbol.iterator) return function* () {};
      if (prop === 'then') return undefined;
      if (prop === 'length') return 0;
      return stub;
    },
    apply() {
      return stub;
    },
  });
  const self = new Proxy(Object.create(Cls.prototype), {
    get(target, prop, receiver) {
      if (file === 'sidebar-view.ts' && prop === 'handlers') {
        return { getState: () => ({ apps: ['demo</script>'], app: 'demo</script>', board: 'dm_mc02' }) };
      }
      if (prop in target) return Reflect.get(target, prop, receiver);
      return stub;
    },
  });
  const fakeWebview = {
    cspSource: 'vscode-resource:',
    options: {},
    html: '',
    asWebviewUri: (u: unknown) => u,
    onDidReceiveMessage: () => ({ dispose() {} }),
    postMessage: async () => true,
  };
  const html = Cls.prototype.renderHtml.call(self, fakeWebview);
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
    .filter((m) => !/\ssrc=/.test(m[0]))
    .map((m) => m[1]);
  return { html, scripts };
}

test('13. 全部 Webview 内联脚本可被浏览器解析（防模板字符串转义导致整页按钮失效）', async () => {
  const vm = await import('node:vm');
  for (const [file, className] of WEBVIEW_TARGETS) {
    const { scripts } = renderWebviewForTest(file, className);
    assert.ok(scripts.length > 0, `${file} 应至少包含一段内联脚本`);
    for (const code of scripts) {
      assert.doesNotThrow(
        () => new vm.Script(code, { filename: `${file}:inline` }),
        `${file} 的内联 Webview 脚本存在语法错误（常见原因：模板字符串内正则或字符串的反斜杠被吞掉）`
      );
    }
  }
});

test('14. 全部 Webview 在模拟 DOM 中运行无运行时异常，点击每个按钮都不报错，Control Panel 每个按钮都通知扩展', async () => {
  const { Window } = await import('happy-dom');
  for (const [file, className] of WEBVIEW_TARGETS) {
    const { html, scripts } = renderWebviewForTest(file, className);
    const win = new Window({
      url: 'https://webview.test/',
      settings: {
        enableJavaScriptEvaluation: true,
        suppressInsecureJavaScriptEnvironmentWarning: true,
        disableIframePageLoading: true,
        disableJavaScriptFileLoading: true,
        disableCSSFileLoading: true,
      },
    });
    const posted: Array<Record<string, unknown>> = [];
    const errors: string[] = [];
    const w = win as unknown as Record<string, unknown>;
    w.acquireVsCodeApi = () => ({
      postMessage: (m: Record<string, unknown>) => posted.push(m),
      getState: () => undefined,
      setState() {},
    });
    w.confirm = () => true;
    w.prompt = () => '';
    // 测试环境刻意禁止 iframe 加载外部页面（如 Perfetto UI），由此产生的提示不属于 Webview 脚本缺陷
    const isEnvNoise = (msg: string) => /Iframe page loading is disabled/.test(msg);
    win.addEventListener('error', (e) => {
      const ev = e as unknown as { error?: { message?: string }; message?: string };
      const msg = String(ev.error?.message ?? ev.message);
      if (!isEnvNoise(msg)) errors.push(msg);
    });
    win.console.error = (...args: unknown[]) => {
      const msg = args.map(String).join(' ');
      if (!isEnvNoise(msg)) errors.push(msg);
    };
    try {
      win.document.write(html.replace(/<script[\s\S]*?<\/script>/g, ''));
      for (const code of scripts) {
        const s = win.document.createElement('script');
        s.textContent = code;
        win.document.body.appendChild(s);
      }
      await win.happyDOM.waitUntilComplete();
      assert.deepEqual(errors, [], `${file} 脚本加载期抛出运行时异常`);
      assert.ok(posted.length > 0, `${file} 脚本未运行到发送首条消息（可能在加载期中断）`);

      if (file === 'sidebar-view.ts') {
        assert.equal(win.document.querySelector('select#app')?.value, 'demo</script>');
        assert.equal(win.document.querySelector('select#board')?.value, 'dm_mc02');
        // 推送一份真实形态的状态，覆盖渲染分支
        win.dispatchEvent(
          new win.MessageEvent('message', {
            data: {
              type: 'state',
              state: {
                app: 'template',
                apps: ['template', 'samples/chassis'],
                board: 'robomaster_board_c',
                runner: 'stlink',
                swdSpeedKhz: 0,
                optLevel: 'default',
                authMode: 'prompt',
                workspaceMode: 'indexeddb',
                dirtyCount: 2,
                offlineReady: false,
                pwaCachedEntries: 10,
                pwaExpectedEntries: 100,
                pwaIncludeFullSdk: true,
                pwaPrecacheProgress: {
                  active: true,
                  done: 5,
                  total: 100,
                  cached: 5,
                  failed: 0,
                  reused: 3,
                  downloaded: 2,
                  retrying: 1,
                  currentUrl: 'https://x.test/a.js',
                },
                sdkOverrideCount: 1,
                appVersion: '9.9.9',
                buildCommit: '0123456789abcdef',
                githubLogin: 'octocat',
                githubAuthSource: 'pat',
              },
            },
          })
        );
        await win.happyDOM.waitUntilComplete();
        assert.deepEqual(errors, [], 'Control Panel 处理 state 消息时抛出运行时异常');
        assert.match(
          String(win.document.getElementById('versionBadge')?.textContent),
          /v9\.9\.9 · 0123456/,
          'Control Panel 应渲染版本徽章'
        );
        assert.match(
          String(win.document.getElementById('pwaPrecacheStats')?.textContent),
          /复用 3 \/ 下载 2.*重试中/,
          'Control Panel 应区分缓存复用、实际下载和重试状态'
        );
      }

      const buttons = [...win.document.querySelectorAll('button')];
      const silentActions: string[] = [];
      for (const btn of buttons) {
        const before = posted.length;
        (btn as unknown as { disabled: boolean }).disabled = false;
        btn.click();
        await win.happyDOM.waitUntilComplete();
        const action = btn.getAttribute('data-action');
        if (action && file === 'sidebar-view.ts') {
          const sent = posted.slice(before).some((m) => m.type === 'action' && m.action === action);
          if (!sent) silentActions.push(action);
        }
      }
      assert.deepEqual(errors, [], `${file} 点击按钮时抛出运行时异常`);
      assert.deepEqual(silentActions, [], `${file} 以下按钮点击后未通知扩展`);
      if (file === 'sidebar-view.ts') {
        assert.ok(buttons.length >= 20, 'Control Panel 按钮数量异常');
      }
    } finally {
      await win.happyDOM.close();
    }
  }
});

test('flash timeout is longer, explicit deadlines win, and timeouts never replay a write', async t => {
  const { MamboWsBridge } = await import(pathToFileURL(path.join(ideRoot, 'packages/cli/dist/index.js')).href);
  const bridge = new MamboWsBridge();
  const sent: string[] = [];
  t.mock.method(bridge, 'selectSession', () => ({
    meta: { sessionId: 'test' },
    sendText: (text: string) => sent.push(text),
  }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const flash = { name: 'hajimi_west_flash' };
  const pending = bridge.forwardRequest('tools/call', flash);
  const read = bridge.forwardRequest('tools/call', { name: 'hajimi_hw_status' });
  const custom = bridge.forwardRequest('tools/call', flash, { timeoutMs: 150000 });
  t.mock.timers.tick(60000);
  await assert.rejects(read, /60000ms/);
  t.mock.timers.tick(90000);
  await assert.rejects(custom, /150000ms.*hajimi_hw_status/);
  t.mock.timers.tick(150000);
  await assert.rejects(pending, /300000ms.*hajimi_hw_status/);
  assert.equal(sent.length, 3);
});
