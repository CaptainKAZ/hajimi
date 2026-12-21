// SPDX-License-Identifier: Apache-2.0

import { WatchCapture } from './live-watch-capture.ts';
import * as vscode from 'vscode';

export type LiveWatchValueType =
  | 'f32'
  | 'i32'
  | 'u32'
  | 'i16'
  | 'u16'
  | 'u8'
  | 'bool'
  | 'hex32';

export type LiveWatchSampleRateHz = 1 | 5 | 10 | 20 | 50 | 100 | 200 | 'max';

export interface LiveWatchSymbolCandidate {
  name: string;
  address: number;
  addressHex?: string;
  size?: number;
  section?: string;
  type?: string;
}

export interface LiveWatchEntry {
  id: string;
  expression: string;
  address?: number;
  addressHex?: string;
  type: LiveWatchValueType;
  value?: number | string | boolean;
  formattedValue: string;
  rawHex?: string;
  history: number[];
  changed: boolean;
  lastUpdatedAt?: number;
  error?: string;
}

export interface LiveWatchSampleItem {
  id: string;
  address?: number;
  value?: number | string | boolean;
  formattedValue?: string;
  numericValue?: number;
  rawHex?: string;
  error?: string;
}

export interface LiveWatchPollResult {
  values: LiveWatchSampleItem[];
  probeName?: string;
  timestamp?: number;
  blocks?: number;
}

export interface LiveWatchWriteRequest {
  id: string;
  expression: string;
  address?: number;
  type: LiveWatchValueType;
  value: string;
}

export interface LiveWatchWriteResult {
  ok: boolean;
  cancelled?: boolean;
  message?: string;
  newValue?: number | string | boolean;
  formattedValue?: string;
}

export interface LiveWatchViewDeps {
  resolveExpression?: (
    expression: string,
    preferredType?: LiveWatchValueType
  ) => Promise<
    | {
        expression?: string;
        address: number;
        size?: number;
        suggestedType?: LiveWatchValueType;
      }
    | undefined
  >;
  listElfSymbols?: () => Promise<LiveWatchSymbolCandidate[]>;
  openPlot?: () => Promise<(values: number[]) => void>;
  pollValues?: (entries: readonly LiveWatchEntry[], all: readonly LiveWatchEntry[]) => Promise<LiveWatchPollResult>;
  writeValue?: (req: LiveWatchWriteRequest) => Promise<LiveWatchWriteResult>;
  getProbeName?: () => string;
  onPollingStateChange?: (running: boolean, rateHz: LiveWatchSampleRateHz) => void;
  initialEntries?: Array<{
    expression: string;
    address?: number;
    type?: LiveWatchValueType;
    value?: number | string | boolean;
    formattedValue?: string;
    history?: number[];
  }>;
}

const VALID_TYPES = new Set<LiveWatchValueType>([
  'f32',
  'i32',
  'u32',
  'i16',
  'u16',
  'u8',
  'bool',
  'hex32',
]);

const VALID_RATES = new Set<LiveWatchSampleRateHz>([1, 5, 10, 20, 50, 100, 200, 'max']);
const MAX_SPARKLINE_POINTS = 32;

function makeNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < 24; i++) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}

export function buildLiveWatchCsp(cspSource: string, nonce: string): string {
  return [
    "default-src 'none'",
    `img-src ${cspSource} data:`,
    `style-src ${cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');
}

export function formatHexAddress(addr: number | undefined): string {
  if (addr === undefined || !Number.isFinite(addr)) return '未解析';
  return '0x' + (addr >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

export function formatLiveWatchValue(
  value: number | string | boolean | undefined,
  type: LiveWatchValueType
): string {
  if (value === undefined || value === null) return '—';
  if (typeof value === 'boolean') return value ? 'true (1)' : 'false (0)';
  if (typeof value === 'string') return value;
  if (!Number.isFinite(value)) return String(value);

  switch (type) {
    case 'f32':
      if (Math.abs(value) >= 1e5 || (value !== 0 && Math.abs(value) < 1e-3)) {
        return value.toExponential(3);
      }
      return Number(value.toFixed(4)).toString();
    case 'bool':
      return value !== 0 ? 'true (1)' : 'false (0)';
    case 'hex32':
      return '0x' + (value >>> 0).toString(16).toUpperCase().padStart(8, '0');
    case 'u32':
      return String(value >>> 0);
    case 'u16':
      return String(value & 0xffff);
    case 'u8':
      return String(value & 0xff);
    case 'i16':
      return String((value << 16) >> 16);
    case 'i32':
    default:
      return String(value | 0);
  }
}

export function inferWatchTypeFromName(expression: string, size?: number): LiveWatchValueType {
  if (size === 1) return 'u8';
  if (size === 2) return 'i16';
  const lower = expression.toLowerCase();
  if (/(flag|enable|ready|ok|active|valid|is_)/.test(lower)) return 'bool';
  if (/(mask|reg|addr|ptr|hex|status|flags)$/.test(lower)) return 'hex32';
  if (/(cnt|count|idx|tick|seq|err|mode|state|id|rpm)$/.test(lower)) return 'i32';
  return 'f32';
}

/**
 * 左侧边栏 Live Watch 实时监视视图 (`hajimi.liveWatch`)。
 * 支持非停核 SWD 实时轮询（1–200 Hz / Max）、微型 Sparkline 趋势图与受 Level 2 确认保护的变量写入。
 */
export class MamboLiveWatchViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewType = 'hajimi.liveWatch';

  private view: vscode.WebviewView | undefined;
  private readonly entries: LiveWatchEntry[] = [];
  private nextId = 1;
  private polling = false;
  private rateHz: LiveWatchSampleRateHz = 10;
  private pollTimer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private writing = false;
  private lastUi = 0;
  private lastSlow = -Infinity;
  private readonly slow = new Set<string>();
  private readonly captures = new Map<string, WatchCapture>();
  private plot?: (values: number[]) => void;
  private stats = '';
  private pollInFlight = false;
  private probeName = '未连接探针';
  private statusMessage = '';
  private statusLevel: 'info' | 'ok' | 'warn' | 'error' = 'info';
  private lastPollAt: number | undefined;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly deps: LiveWatchViewDeps = {}) {
    if (deps.getProbeName) {
      this.probeName = deps.getProbeName() || this.probeName;
    }
    if (Array.isArray(deps.initialEntries)) {
      for (const init of deps.initialEntries) {
        const type = init.type && VALID_TYPES.has(init.type) ? init.type : inferWatchTypeFromName(init.expression);
        this.entries.push({
          id: `w${this.nextId++}`,
          expression: init.expression.trim(),
          address: init.address,
          addressHex: formatHexAddress(init.address),
          type,
          value: init.value,
          formattedValue: init.formattedValue ?? formatLiveWatchValue(init.value, type),
          history: Array.isArray(init.history) ? init.history.slice(-MAX_SPARKLINE_POINTS) : [],
          changed: false,
        });
      }
    }
  }

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    webviewView.webview.options = { enableScripts: true };
    webviewView.webview.html = this.renderHtml(webviewView.webview);

    const msgDisp = webviewView.webview.onDidReceiveMessage((msg: Record<string, unknown>) => {
      void this.handleWebviewMessage(msg);
    });
    const disposeDisp = webviewView.onDidDispose(() => {
      this.stopPolling();
      this.view = undefined;
      msgDisp.dispose();
      disposeDisp.dispose();
    });
    this.disposables.push(msgDisp, disposeDisp);
    this.pushState();
  }

  getEntries(): readonly LiveWatchEntry[] {
    return this.entries;
  }

  isPolling(): boolean {
    return this.polling;
  }

  getSampleRateHz(): LiveWatchSampleRateHz {
    return this.rateHz;
  }

  async addExpression(rawExpr: string, preferredType?: LiveWatchValueType): Promise<LiveWatchEntry | undefined> {
    const trimmed = rawExpr.trim();
    if (!trimmed) return undefined;

    const existing = this.entries.find((e) => e.expression === trimmed);
    if (existing) {
      this.setStatus('warn', `表达式 "${trimmed}" 已在监视列表中`);
      this.pushState();
      return existing;
    }

    let resolvedAddress: number | undefined;
    let resolvedSize: number | undefined;
    let suggestedType: LiveWatchValueType | undefined = preferredType;
    let finalExpr = trimmed;

    if (/^0x[0-9a-f]+$/i.test(trimmed)) {
      resolvedAddress = parseInt(trimmed, 16) >>> 0;
    } else if (this.deps.resolveExpression) {
      try {
        const res = await this.deps.resolveExpression(trimmed, preferredType);
        if (res) {
          resolvedAddress = res.address >>> 0;
          resolvedSize = res.size;
          suggestedType = suggestedType ?? res.suggestedType;
          if (res.expression) finalExpr = res.expression;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.setStatus('warn', `解析 "${trimmed}" 失败：${msg}`);
      }
    }

    const type: LiveWatchValueType =
      suggestedType && VALID_TYPES.has(suggestedType)
        ? suggestedType
        : inferWatchTypeFromName(finalExpr, resolvedSize);

    const entry: LiveWatchEntry = {
      id: `w${this.nextId++}`,
      expression: finalExpr,
      address: resolvedAddress,
      addressHex: formatHexAddress(resolvedAddress),
      type,
      formattedValue: '—',
      history: [],
      changed: false,
    };
    this.entries.push(entry);
    this.setStatus('ok', `已添加监视：${finalExpr}`);
    this.pushState();

    return entry;
  }

  removeEntry(id: string): boolean {
    const idx = this.entries.findIndex((e) => e.id === id);
    if (idx < 0) return false;
    this.entries.splice(idx, 1);
    this.captures.delete(id);
    this.slow.delete(id);
    if (this.entries.length === 0 && this.polling) {
      this.stopPolling();
    } else {
      this.pushState();
    }
    return true;
  }

  clearEntries(): void {
    this.captures.clear();
    this.slow.clear();
    this.entries.length = 0;
    this.stopPolling();
    this.setStatus('info', '已清空监视列表');
    this.pushState();
  }

  setEntryType(id: string, nextType: LiveWatchValueType): boolean {
    if (!VALID_TYPES.has(nextType)) return false;
    const entry = this.entries.find((e) => e.id === id);
    if (!entry) return false;
    this.captures.delete(id);
    entry.history = [];
    entry.type = nextType;
    if (entry.value !== undefined) {
      entry.formattedValue = formatLiveWatchValue(entry.value, nextType);
    }
    this.pushState();
    return true;
  }

  setSampleRate(rateHz: LiveWatchSampleRateHz): void {
    if (!VALID_RATES.has(rateHz)) return;
    this.rateHz = rateHz;
    this.stats = '';
    if (this.polling) {
      this.restartPollTimer();
      this.deps.onPollingStateChange?.(true, this.rateHz);
    }
    this.pushState();
  }

  startPolling(): void {
    if (this.polling) return;
    if (!this.entries.length || this.writing) return;
    this.polling = true;
    this.setStatus('ok', '已启动非停核轮询');
    this.restartPollTimer();
    this.deps.onPollingStateChange?.(true, this.rateHz);
    this.pushState();
  }

  stopPolling(): void {
    this.generation++;
    if (this.pollTimer !== undefined) {
      clearTimeout(this.pollTimer);
      this.pollTimer = undefined;
    }
    if (!this.polling) return;
    this.polling = false;
    this.setStatus('info', '已停止实时轮询');
    this.deps.onPollingStateChange?.(false, this.rateHz);
    this.pushState();
  }

  async pollOnce(): Promise<number | undefined> {
    if (!this.deps.pollValues || !this.entries.length || this.pollInFlight || this.writing) return;
    const generation = this.generation;
    const now = performance.now();
    const full = now - this.lastSlow >= 50 || (this.rateHz !== 'max' && this.rateHz <= 20);
    const entries = this.entries.filter(e => full || !this.slow.has(e.id));
    if (!entries.length) return;
    if (full) this.lastSlow = now;
    this.pollInFlight = true;
    try {
      const result = await this.deps.pollValues(entries, this.entries);
      if (generation !== this.generation) return;
      this.applyPollResult(result);
      return result.blocks ?? 0;
    } catch (err) {
      if (generation !== this.generation) return;
      this.stopPolling();
      this.setStatus('error', '轮询读取异常：' + String(err));
      this.pushState();
    } finally {
      this.pollInFlight = false;
    }
  }

  applyPollResult(result: LiveWatchPollResult): void {
    if (result.probeName) {
      this.probeName = result.probeName;
    }
    const ts = result.timestamp ?? Date.now();
    this.lastPollAt = ts;

    const frame: number[] = [];
    const byId = new Map<string, LiveWatchSampleItem>();
    for (const item of result.values) {
      byId.set(item.id, item);
    }

    for (const entry of this.entries) {
      const sample = byId.get(entry.id);
      if (!sample) {
        entry.changed = false;
        continue;
      }
      if (sample.address !== undefined) {
        entry.address = sample.address >>> 0;
        entry.addressHex = formatHexAddress(entry.address);
      }
      if (sample.error) {
        entry.error = sample.error;
        entry.changed = false;
        continue;
      }
      entry.error = undefined;
      const nextFormatted =
        sample.formattedValue ?? formatLiveWatchValue(sample.value, entry.type);
      entry.changed = entry.formattedValue !== '—' && entry.formattedValue !== nextFormatted;
      entry.value = sample.value;
      entry.formattedValue = nextFormatted;
      entry.rawHex = sample.rawHex;
      entry.lastUpdatedAt = ts;

      const numeric =
        typeof sample.numericValue === 'number' && Number.isFinite(sample.numericValue)
          ? sample.numericValue
          : typeof sample.value === 'number' && Number.isFinite(sample.value)
            ? sample.value
            : typeof sample.value === 'boolean'
              ? sample.value
                ? 1
                : 0
              : undefined;
      if (numeric !== undefined) {
        const capture = this.captures.get(entry.id) ?? new WatchCapture();
        capture.append(ts, numeric);
        this.captures.set(entry.id, capture);
        if (!this.slow.has(entry.id)) frame.push(numeric);
        entry.history.push(numeric);
        if (entry.history.length > MAX_SPARKLINE_POINTS) {
          entry.history.splice(0, entry.history.length - MAX_SPARKLINE_POINTS);
        }
      }
    }

    if (frame.length && frame.length === this.entries.length - this.slow.size) this.plot?.(frame);
    if (!this.polling || performance.now() - this.lastUi >= 50) this.pushState();
  }

  /**
   * 导出 Live Watch 历史环形缓冲区为标准 CSV 文本（供 UI 导出按钮与 MCP `hajimi_live_watch(export_csv)` 复用）。
   */
  exportCsvText(maxRows = 2000): {
    csv: string;
    rowCount: number;
    totalRows: number;
    truncated: boolean;
    channels: string[];
  } {
    const header = 'timestamp_ms,id,expression,type,value';
    const dataRows: string[] = [];
    const channels: string[] = [];
    for (const entry of this.entries) {
      const capture = this.captures.get(entry.id);
      if (!capture) continue;
      const pts = Array.from(capture.points());
      if (pts.length === 0) continue;
      channels.push(entry.expression);
      const name = entry.expression.replace(/^[=+@\t\r-]/, "'$&").replace(/"/g, '""');
      for (const [ts, value] of pts) {
        dataRows.push([ts, entry.id, '"' + name + '"', entry.type, value].join(','));
      }
    }
    const totalRows = dataRows.length;
    const limit = Math.max(1, Math.floor(maxRows));
    const truncated = totalRows > limit;
    // 超出上限时优先保留最新的样本尾段
    const kept = truncated ? dataRows.slice(totalRows - limit) : dataRows;
    return {
      csv: [header, ...kept].join('\r\n'),
      rowCount: kept.length,
      totalRows,
      truncated,
      channels,
    };
  }

  private async exportCsv(): Promise<void> {
    const exported = this.exportCsvText(Number.MAX_SAFE_INTEGER);
    if (exported.rowCount === 0) throw new Error('没有可导出的样本');
    const uri = await vscode.window.showSaveDialog({ filters: { CSV: ['csv'] } });
    if (uri) await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(exported.csv));
  }

  async pickElfSymbol(): Promise<LiveWatchEntry | undefined> {
    if (!this.deps.listElfSymbols) {
      this.setStatus('warn', '当前未加载 ELF 符号表，请先执行 West Build');
      this.pushState();
      return undefined;
    }
    const symbols = await this.deps.listElfSymbols();
    if (!symbols || symbols.length === 0) {
      this.setStatus('warn', '未找到可用 ELF 符号，请先构建固件');
      this.pushState();
      return undefined;
    }
    const items = symbols.map((sym) => ({
      label: sym.name,
      description: `${sym.addressHex ?? formatHexAddress(sym.address)}${sym.size ? ` (${sym.size} B)` : ''}`,
      detail: sym.section ? `段 ${sym.section}${sym.type ? ` · ${sym.type}` : ''}` : undefined,
      symbol: sym,
    }));
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: '搜索并选择要加入 Live Watch 的 ELF 全局符号',
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!picked) return undefined;
    const sym = picked.symbol;
    const existing = this.entries.find((e) => e.expression === sym.name);
    if (existing) {
      this.setStatus('warn', `符号 "${sym.name}" 已在监视列表中`);
      this.pushState();
      return existing;
    }
    const type = inferWatchTypeFromName(sym.name, sym.size);
    const entry: LiveWatchEntry = {
      id: `w${this.nextId++}`,
      expression: sym.name,
      address: sym.address >>> 0,
      addressHex: sym.addressHex ?? formatHexAddress(sym.address),
      type,
      formattedValue: '—',
      history: [],
      changed: false,
    };
    this.entries.push(entry);
    this.setStatus('ok', `已从 ELF 添加符号：${sym.name}`);
    this.pushState();
    return entry;
  }

  async requestWriteValue(id: string, rawValue: string): Promise<LiveWatchWriteResult> {
    const entry = this.entries.find((e) => e.id === id);
    if (!entry) {
      return { ok: false, message: '目标监视项不存在' };
    }
    if (!this.deps.writeValue) {
      const res: LiveWatchWriteResult = {
        ok: false,
        message: '未配置 SWD 写入处理器（需经 Level 2 安全门禁）',
      };
      this.setStatus('warn', res.message ?? '');
      this.pushState();
      return res;
    }

    if (this.writing) return { ok: false, message: '写入中' };
    this.stopPolling();
    this.writing = true;
    try {
      const res = await this.deps.writeValue({
        id: entry.id,
        expression: entry.expression,
        address: entry.address,
        type: entry.type,
        value: rawValue,
      });
      if (res.cancelled) {
        this.setStatus('info', `已取消写入 ${entry.expression}（Level 2 安全门禁）`);
      } else if (res.ok) {
        if (res.newValue !== undefined || res.formattedValue !== undefined) {
          entry.value = res.newValue ?? entry.value;
          entry.formattedValue =
            res.formattedValue ?? formatLiveWatchValue(res.newValue, entry.type);
          entry.changed = true;
          if (typeof res.newValue === 'number' && Number.isFinite(res.newValue)) {
            entry.history.push(res.newValue);
            if (entry.history.length > MAX_SPARKLINE_POINTS) {
              entry.history.splice(0, entry.history.length - MAX_SPARKLINE_POINTS);
            }
          }
        }
        this.setStatus('ok', res.message ?? `已安全写入 ${entry.expression} = ${rawValue}`);
      } else {
        this.setStatus('error', res.message ?? `写入 ${entry.expression} 失败`);
      }
      this.pushState();
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus('error', `写入异常：${msg}`);
      this.pushState();
      return { ok: false, message: msg };
    } finally {
      this.writing = false;
    }
  }

  async handleWebviewMessage(msg: Record<string, unknown>): Promise<void> {
    const type = typeof msg.type === 'string' ? msg.type : '';
    switch (type) {
      case 'speed': {
        const id = String(msg.id);
        if (!this.entries.some(e => e.id === id)) return;
        if (this.slow.has(id)) this.slow.delete(id);
        else this.slow.add(id);
        this.pushState();
        return;
      }
      case 'plot':
      case 'csv':
        try {
          if (type === 'csv') await this.exportCsv();
          else {
            this.plot = this.plot ? undefined : await this.deps.openPlot?.();
            this.setStatus('info', this.plot ? '已转发高速通道，请在 Plotter 选择 Default' : '未转发');
          }
        } catch (err) {
          this.setStatus('error', String(err));
        }
        this.pushState();
        return;
      case 'ready':
        this.pushState();
        return;
      case 'togglePolling':
        if (this.polling) {
          this.stopPolling();
        } else {
          this.startPolling();
        }
        return;
      case 'setRate': {
        const hz = msg.rateHz === 'max' ? 'max' : Number(msg.rateHz) as LiveWatchSampleRateHz;
        this.setSampleRate(hz);
        return;
      }
      case 'addExpression': {
        const expr = typeof msg.expression === 'string' ? msg.expression : '';
        const pref =
          typeof msg.valueType === 'string' && VALID_TYPES.has(msg.valueType as LiveWatchValueType)
            ? (msg.valueType as LiveWatchValueType)
            : undefined;
        await this.addExpression(expr, pref);
        return;
      }
      case 'pickElfSymbol':
        await this.pickElfSymbol();
        return;
      case 'clearAll':
        this.clearEntries();
        return;
      case 'removeEntry':
        if (typeof msg.id === 'string') {
          this.removeEntry(msg.id);
        }
        return;
      case 'changeType':
        if (typeof msg.id === 'string' && typeof msg.valueType === 'string') {
          this.setEntryType(msg.id, msg.valueType as LiveWatchValueType);
        }
        return;
      case 'writeValue':
        if (typeof msg.id === 'string' && typeof msg.value === 'string') {
          await this.requestWriteValue(msg.id, msg.value);
        }
        return;
      default:
        return;
    }
  }

  pushState(): void {
    if (!this.view) return;
    this.lastUi = performance.now();
    if (this.deps.getProbeName) {
      const liveProbe = this.deps.getProbeName();
      if (liveProbe) this.probeName = liveProbe;
    }
    void this.view.webview.postMessage({
      type: 'state',
      state: {
        polling: this.polling,
        stats: this.stats,
        plotting: !!this.plot,
        rateHz: this.rateHz,
        probeName: this.probeName,
        lastPollAt: this.lastPollAt,
        statusMessage: this.statusMessage,
        statusLevel: this.statusLevel,
        entries: this.entries.map((e) => ({
          id: e.id,
          expression: e.expression,
          address: e.address,
          addressHex: e.addressHex ?? formatHexAddress(e.address),
          type: e.type,
          formattedValue: e.formattedValue,
          rawHex: e.rawHex,
          slow: this.slow.has(e.id),
          history: this.captures.get(e.id)?.trend() ?? e.history,
          changed: e.changed,
          error: e.error,
        })),
      },
    });
  }

  dispose(): void {
    this.stopPolling();
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }

  private restartPollTimer(): void {
    if (this.pollTimer !== undefined) clearTimeout(this.pollTimer);
    const generation = ++this.generation;
    const interval = this.rateHz === 'max' ? 0 : 1000 / this.rateHz;
    this.lastSlow = -Infinity;
    this.stats = '';
    let since = performance.now();
    let deadline = since;
    let count = 0;
    let duration = 0;
    let lastYield = since;
    const tick = async () => {
      const start = performance.now();
      const blocks = await this.pollOnce();
      if (!this.polling || generation !== this.generation) return;
      const now = performance.now();
      if (blocks !== undefined) {
        count++;
        duration += now - start;
        if (now - since >= 1000) {
          const hz = 1000 * count / (now - since);
          const deficit = Math.max(0, 100 - hz * interval / 10);
          this.stats = hz.toFixed(1) + ' Hz · ' + (duration / count).toFixed(2) + ' ms · ' +
            blocks + ' 块' + (interval ? ' · 欠采 ' + deficit.toFixed(1) + '%' : '');
          count = duration = 0;
          since = now;
        }
      }
      // Compensate timer jitter, never queue missed periods or overlap reads.
      const idle = !this.entries.some(e => e.address !== undefined && !this.slow.has(e.id));
      deadline = Math.max(now, deadline + (idle ? Math.max(50, interval) : interval));
      const delay = deadline - now;
      if (blocks === undefined || delay > 0 || now - lastYield >= 50) {
        lastYield = now;
        this.pollTimer = setTimeout(tick, blocks === undefined ? 5 : delay);
      } else {
        void tick();
      }
    };
    void tick();
  }

  private setStatus(level: 'info' | 'ok' | 'warn' | 'error', message: string): void {
    this.statusLevel = level;
    this.statusMessage = message;
  }

  renderHtml(webview: vscode.Webview): string {
    const nonce = makeNonce();
    const csp = buildLiveWatchCsp(webview.cspSource, nonce);

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Mambo Live Watch</title>
  <style>
    * { box-sizing: border-box; }
    html { width: 100%; height: 100%; margin: 0; padding: 0; }
    html, :root { --mambo-mono-font: 'Cascadia Mono', 'JetBrains Mono', Consolas, 'SFMono-Regular', Menlo, var(--vscode-font-family, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei UI', 'Microsoft YaHei', sans-serif), monospace; }
    body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size, 12px);
      color: var(--vscode-foreground);
      background: var(--vscode-sideBar-background, var(--vscode-editor-background));
      display: flex;
      flex-direction: column;
    }
    .toolbar {
      padding: 6px 8px;
      border-bottom: 1px solid var(--vscode-panel-border);
      background: var(--vscode-editorWidget-background, var(--vscode-sideBar-background));
      display: flex;
      flex-direction: column;
      gap: 5px;
      flex-shrink: 0;
    }
    .row {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-wrap: nowrap;
      min-width: 0;
    }
    .row.wrap {
      flex-wrap: wrap;
    }
    .spacer { flex: 1 1 auto; min-width: 0; }
    .grow { flex: 1 1 80px; min-width: 0; }
    input[type="text"], select {
      height: 23px;
      padding: 1px 5px;
      font-size: 11px;
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
      border-radius: 3px;
      outline: none;
    }
    input[type="text"]:focus, select:focus {
      border-color: var(--vscode-focusBorder, #007acc);
    }
    .rate-sel {
      width: 68px;
      flex-shrink: 0;
      font-variant-numeric: tabular-nums;
    }
    button {
      height: 23px;
      padding: 0 7px;
      border: none;
      border-radius: 3px;
      cursor: pointer;
      font-size: 11px;
      font-weight: 500;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      white-space: nowrap;
      flex-shrink: 0;
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
    }
    button.ghost {
      padding: 0 5px;
      background: transparent;
      color: var(--vscode-descriptionForeground, var(--vscode-foreground));
      border: 1px solid var(--vscode-panel-border);
    }
    button.ghost:hover:not(:disabled) {
      color: var(--vscode-foreground);
      background: var(--vscode-list-hoverBackground);
    }
    button:hover:not(:disabled) {
      background: var(--vscode-button-secondaryHoverBackground);
    }
    button.primary {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
    }
    button.primary:hover:not(:disabled) {
      background: var(--vscode-button-hoverBackground);
    }
    button.running {
      background: rgba(56, 161, 105, 0.22);
      color: var(--vscode-charts-green, #4ec9b0);
      border: 1px solid rgba(56, 161, 105, 0.55);
    }
    button.icon-btn {
      width: 20px;
      height: 20px;
      padding: 0;
      font-size: 11px;
      background: transparent;
      color: var(--vscode-foreground);
      opacity: 0.72;
    }
    button.icon-btn:hover {
      opacity: 1;
      background: var(--vscode-list-hoverBackground);
    }
    button.icon-btn.danger:hover {
      color: var(--vscode-errorForeground, #f14c4c);
    }
    .pulse-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--vscode-descriptionForeground, #888);
      display: inline-block;
      flex-shrink: 0;
    }
    .pulse-dot.active {
      background: var(--vscode-charts-green, #4ec9b0);
      box-shadow: 0 0 0 0 rgba(78, 201, 176, 0.7);
      animation: livePulse 1.5s infinite;
    }
    @keyframes livePulse {
      0% { box-shadow: 0 0 0 0 rgba(78, 201, 176, 0.65); }
      70% { box-shadow: 0 0 0 6px rgba(78, 201, 176, 0); }
      100% { box-shadow: 0 0 0 0 rgba(78, 201, 176, 0); }
    }
    .notice {
      display: none;
      padding: 4px 8px;
      font-size: 11px;
      border-bottom: 1px solid var(--vscode-panel-border);
      background: var(--vscode-editorWidget-background);
      flex-shrink: 0;
    }
    .notice.visible { display: block; }
    .notice.ok { color: var(--vscode-charts-green, #4ec9b0); }
    .notice.warn { color: var(--vscode-editorWarning-foreground, #cca700); }
    .notice.error { color: var(--vscode-errorForeground, #f14c4c); }
    .main {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      overflow-x: hidden;
    }
    .watch-list {
      display: flex;
      flex-direction: column;
      font-variant-numeric: tabular-nums;
    }
    .watch-card {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 6px 8px;
      border-bottom: 1px solid var(--vscode-panel-border);
    }
    .watch-card:hover {
      background: var(--vscode-list-hoverBackground);
    }
    .watch-top {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }
    .sym-name {
      font-family: var(--mambo-mono-font);
      font-size: 11.5px;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      flex: 1 1 auto;
      min-width: 0;
    }
    .watch-meta {
      display: flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
    }
    .sym-addr {
      font-family: var(--mambo-mono-font);
      font-size: 10px;
      opacity: 0.65;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .type-sel {
      width: 58px;
      height: 19px;
      font-size: 10px;
      padding: 0 3px;
      font-family: var(--mambo-mono-font);
      flex-shrink: 0;
    }
    .speed-btn {
      height: 19px;
      padding: 0 5px;
      font-size: 10px;
      border-radius: 3px;
      background: transparent;
      border: 1px solid var(--vscode-panel-border);
      color: var(--vscode-descriptionForeground, var(--vscode-foreground));
      flex-shrink: 0;
    }
    .speed-btn.fast {
      color: var(--vscode-charts-blue, #3794ff);
      border-color: rgba(55, 148, 255, 0.45);
    }
    .val-cell {
      font-family: var(--mambo-mono-font);
      font-size: 12px;
      font-weight: 600;
      border-radius: 3px;
      padding: 1px 4px;
      max-width: 110px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      flex-shrink: 0;
      transition: background-color 0.45s ease;
    }
    .val-cell.changed {
      background: rgba(245, 158, 11, 0.28);
      color: var(--vscode-editorWarning-foreground, #f5b942);
      animation: valFlash 0.7s ease-out;
    }
    .val-cell.err {
      color: var(--vscode-errorForeground, #f14c4c);
      font-weight: 500;
      font-size: 10.5px;
    }
    @keyframes valFlash {
      0% { background: rgba(245, 158, 11, 0.55); }
      100% { background: rgba(245, 158, 11, 0.14); }
    }
    .sparkline-svg {
      display: block;
      flex: 1 1 36px;
      min-width: 32px;
      max-width: 96px;
      height: 18px;
    }
    .actions-wrap {
      display: inline-flex;
      align-items: center;
      gap: 1px;
      flex-shrink: 0;
    }
    .write-box {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
      margin-top: 2px;
      padding: 5px 6px;
      border-radius: 3px;
      background: var(--vscode-editorWidget-background);
      border: 1px solid var(--vscode-panel-border);
    }
    .l2-tag {
      font-size: 10px;
      padding: 1px 5px;
      border-radius: 3px;
      background: rgba(241, 76, 76, 0.18);
      border: 1px solid rgba(241, 76, 76, 0.5);
      color: var(--vscode-errorForeground, #f14c4c);
      font-weight: 600;
    }
    .empty-state {
      padding: 24px 14px;
      text-align: center;
      color: var(--vscode-descriptionForeground, var(--vscode-foreground));
    }
    .empty-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--vscode-foreground);
      margin-bottom: 6px;
    }
    .empty-desc {
      font-size: 11.5px;
      line-height: 1.5;
      margin: 0 auto 12px auto;
      max-width: 280px;
    }
    .quick-chips {
      display: flex;
      justify-content: center;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 8px;
    }
    .quick-chip {
      height: 22px;
      padding: 0 8px;
      border-radius: 11px;
      font-family: var(--mambo-mono-font);
      font-size: 11px;
      border: 1px solid var(--vscode-panel-border);
      background: var(--vscode-editor-background);
      color: var(--vscode-foreground);
    }
    .statusbar {
      flex-wrap: wrap;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 5px 8px;
      font-size: 10.5px;
      border-top: 1px solid var(--vscode-panel-border);
      background: var(--vscode-statusBar-background, var(--vscode-editorWidget-background));
      color: var(--vscode-descriptionForeground, var(--vscode-foreground));
      flex-shrink: 0;
      font-variant-numeric: tabular-nums;
    }
    .status-pill {
      max-width: 100%;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <div class="row wrap">
      <button id="togglePollBtn" class="primary" title="非停核 SWD 后台轮询变量值">
        <span id="pollDot" class="pulse-dot"></span>
        <span id="pollBtnLabel">启动轮询</span>
      </button>
      <select id="rateSelect" class="rate-sel" aria-label="采样频率" title="采样频率">
        <option value="1">1 Hz</option>
        <option value="5">5 Hz</option>
        <option value="10" selected>10 Hz</option>
        <option value="20">20 Hz</option>
        <option value="50">50 Hz</option>
        <option value="100">100 Hz</option>
        <option value="200">200 Hz</option>
        <option value="max">Max</option>
      </select>
      <span class="spacer"></span>
      <button id="plot" class="ghost" title="高速变量按列表顺序转发至 Plotter 的 Default 协议">Plotter</button>
      <button id="csv" class="ghost" title="导出已采样的 CSV 数据">CSV</button>
      <button id="clearBtn" class="ghost" title="清空所有监视项">清空</button>
    </div>
    <div class="row">
      <input
        id="exprInput"
        class="grow"
        type="text"
        placeholder="输入符号或地址，如 g_tick"
      />
      <button id="addBtn" class="primary" title="添加表达式">添加</button>
      <button id="pickElfBtn" title="从 ELF 选择符号">ELF</button>
    </div>
  </div>

  <div id="noticeBar" class="notice"></div>

  <div class="main">
    <div id="watchList" class="watch-list"></div>

    <div id="emptyState" class="empty-state">
      <div class="empty-title">Live Watch 非停核实时监视</div>
      <p class="empty-desc">
        在运行期间通过 SWD 零停核读取 SRAM 符号值，支持 Sparkline 趋势曲线与 Level 2 安全写入。
      </p>
      <button id="emptyPickBtn" class="primary">从 ELF 选择符号</button>
      <div class="quick-chips">
        <button class="quick-chip" data-sample="g_imu_hz">+ g_imu_hz</button>
        <button class="quick-chip" data-sample="motors[0].rpm">+ motors[0].rpm</button>
        <button class="quick-chip" data-sample="g_chassis_vx">+ g_chassis_vx</button>
      </div>
    </div>
  </div>

  <div class="statusbar">
    <span class="status-pill" id="rateStatus">10 Hz · 空闲</span>
    <span class="status-pill" id="probeStatus">探针: 未连接探针</span>
  </div>

  <script nonce="${nonce}">
    (function () {
      const vscode = acquireVsCodeApi();
      const TYPES = ['f32', 'i32', 'u32', 'i16', 'u16', 'u8', 'bool', 'hex32'];
      const els = {
        togglePollBtn: document.getElementById('togglePollBtn'),
        pollDot: document.getElementById('pollDot'),
        pollBtnLabel: document.getElementById('pollBtnLabel'),
        rateSelect: document.getElementById('rateSelect'),
        clearBtn: document.getElementById('clearBtn'),
        exprInput: document.getElementById('exprInput'),
        addBtn: document.getElementById('addBtn'),
        pickElfBtn: document.getElementById('pickElfBtn'),
        emptyPickBtn: document.getElementById('emptyPickBtn'),
        noticeBar: document.getElementById('noticeBar'),
        watchList: document.getElementById('watchList'),
        emptyState: document.getElementById('emptyState'),
        rateStatus: document.getElementById('rateStatus'),
        probeStatus: document.getElementById('probeStatus'),
      };

      let editingId = null;
      let latestState = null;

      function submitAdd() {
        const expr = els.exprInput.value.trim();
        if (!expr) return;
        vscode.postMessage({ type: 'addExpression', expression: expr });
        els.exprInput.value = '';
      }

      for (const type of ['plot', 'csv']) {
        document.getElementById(type).onclick = () => vscode.postMessage({ type });
      }
      els.togglePollBtn.addEventListener('click', () => {
        vscode.postMessage({ type: 'togglePolling' });
      });

      els.rateSelect.addEventListener('change', () => {
        vscode.postMessage({ type: 'setRate', rateHz: els.rateSelect.value });
      });

      els.clearBtn.addEventListener('click', () => {
        editingId = null;
        vscode.postMessage({ type: 'clearAll' });
      });

      els.addBtn.addEventListener('click', submitAdd);
      els.exprInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') submitAdd();
      });

      els.pickElfBtn.addEventListener('click', () => {
        vscode.postMessage({ type: 'pickElfSymbol' });
      });
      els.emptyPickBtn.addEventListener('click', () => {
        vscode.postMessage({ type: 'pickElfSymbol' });
      });

      document.querySelectorAll('.quick-chip').forEach((chip) => {
        chip.addEventListener('click', () => {
          const sample = chip.dataset.sample;
          if (sample) vscode.postMessage({ type: 'addExpression', expression: sample });
        });
      });

      function createSparklineSvg(history) {
        const svgNS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(svgNS, 'svg');
        svg.setAttribute('class', 'sparkline-svg');
        svg.setAttribute('viewBox', '0 0 68 20');
        svg.setAttribute('aria-hidden', 'true');

        if (!Array.isArray(history) || history.length < 2) {
          const line = document.createElementNS(svgNS, 'line');
          line.setAttribute('x1', '2');
          line.setAttribute('y1', '10');
          line.setAttribute('x2', '66');
          line.setAttribute('y2', '10');
          line.setAttribute('stroke', 'currentColor');
          line.setAttribute('stroke-opacity', '0.25');
          line.setAttribute('stroke-dasharray', '2 2');
          svg.appendChild(line);
          return svg;
        }

        let min = Infinity;
        let max = -Infinity;
        for (const v of history) {
          if (v < min) min = v;
          if (v > max) max = v;
        }
        const span = max - min || 1;
        const pts = history.map((v, i) => {
          const x = 2 + (i / (history.length - 1)) * 62;
          const y = 17 - ((v - min) / span) * 14;
          return [x.toFixed(1), y.toFixed(1)];
        });

        const polyline = document.createElementNS(svgNS, 'polyline');
        polyline.setAttribute('fill', 'none');
        polyline.setAttribute('stroke', 'var(--vscode-charts-blue, #3794ff)');
        polyline.setAttribute('stroke-width', '1.5');
        polyline.setAttribute('stroke-linejoin', 'round');
        polyline.setAttribute('points', pts.map((p) => p.join(',')).join(' '));
        svg.appendChild(polyline);

        const last = pts[pts.length - 1];
        const dot = document.createElementNS(svgNS, 'circle');
        dot.setAttribute('cx', last[0]);
        dot.setAttribute('cy', last[1]);
        dot.setAttribute('r', '2');
        dot.setAttribute('fill', 'var(--vscode-charts-green, #4ec9b0)');
        svg.appendChild(dot);

        return svg;
      }

      function renderState(st) {
        latestState = st;
        els.togglePollBtn.className = st.polling ? 'running' : 'primary';
        els.pollDot.className = st.polling ? 'pulse-dot active' : 'pulse-dot';
        document.getElementById('plot').textContent = st.plotting ? '停止转发' : 'Plotter';
        els.pollBtnLabel.textContent = st.polling ? '停止轮询' : '启动轮询';

        els.rateSelect.value = String(st.rateHz);

        if (st.statusMessage) {
          els.noticeBar.className = 'notice visible ' + (st.statusLevel || 'info');
          els.noticeBar.textContent = st.statusMessage;
        } else {
          els.noticeBar.className = 'notice';
          els.noticeBar.textContent = '';
        }

        els.rateStatus.textContent =
          (st.rateHz === 'max' ? 'Max' : st.rateHz + ' Hz') + ' · ' + (st.stats || (st.polling ? '采集中' : '已暂停'));
        els.rateStatus.title = els.rateStatus.textContent;
        els.probeStatus.textContent = '探针: ' + (st.probeName || '未连接探针');

        const entries = Array.isArray(st.entries) ? st.entries : [];
        els.watchList.style.display = entries.length > 0 ? 'flex' : 'none';
        els.emptyState.style.display = entries.length > 0 ? 'none' : 'block';

        if (editingId && entries.some(e => e.id === editingId) && els.watchList.querySelector('input')) return;
        els.watchList.textContent = '';
        for (const item of entries) {
          const card = document.createElement('div');
          card.className = 'watch-card';

          // 第 1 行：变量名 | 醒目实时值 | 编辑/删除
          const top = document.createElement('div');
          top.className = 'watch-top';

          const nameEl = document.createElement('div');
          nameEl.className = 'sym-name';
          nameEl.textContent = item.expression;
          nameEl.title = item.expression;
          top.appendChild(nameEl);

          const valSpan = document.createElement('span');
          if (item.error) {
            valSpan.className = 'val-cell err';
            valSpan.textContent = item.error;
            valSpan.title = item.error;
          } else {
            valSpan.className = 'val-cell' + (item.changed ? ' changed' : '');
            valSpan.textContent = item.formattedValue || '—';
            valSpan.title = item.rawHex ? 'Raw: ' + item.rawHex : valSpan.textContent;
          }
          top.appendChild(valSpan);

          const wrap = document.createElement('div');
          wrap.className = 'actions-wrap';

          const editBtn = document.createElement('button');
          editBtn.className = 'icon-btn';
          editBtn.title = '写入新值（触发 Level 2 物理安全确认）';
          editBtn.textContent = '✎';
          editBtn.addEventListener('click', () => {
            editingId = editingId === item.id ? null : item.id;
            if (latestState) renderState(latestState);
          });

          const delBtn = document.createElement('button');
          delBtn.className = 'icon-btn danger';
          delBtn.title = '移除监视项';
          delBtn.textContent = '✕';
          delBtn.addEventListener('click', () => {
            if (editingId === item.id) editingId = null;
            vscode.postMessage({ type: 'removeEntry', id: item.id });
          });

          wrap.appendChild(editBtn);
          wrap.appendChild(delBtn);
          top.appendChild(wrap);
          card.appendChild(top);

          // 第 2 行：地址 | 类型下拉 | 快慢速 | 自适应 Sparkline
          const meta = document.createElement('div');
          meta.className = 'watch-meta';

          const addrEl = document.createElement('span');
          addrEl.className = 'sym-addr';
          addrEl.textContent = item.addressHex || '未解析';
          meta.appendChild(addrEl);

          const sel = document.createElement('select');
          sel.className = 'type-sel';
          sel.setAttribute('aria-label', '数据类型');
          for (const t of TYPES) {
            const opt = document.createElement('option');
            opt.value = t;
            opt.textContent = t;
            if (t === item.type) opt.selected = true;
            sel.appendChild(opt);
          }
          sel.addEventListener('change', () => {
            vscode.postMessage({ type: 'changeType', id: item.id, valueType: sel.value });
          });
          meta.appendChild(sel);

          const speed = document.createElement('button');
          speed.className = 'speed-btn' + (item.slow ? '' : ' fast');
          speed.textContent = item.slow ? '慢' : '快';
          speed.title = '快：跟随采样率并转发到 Plotter，慢：最高 20 Hz';
          speed.onclick = () => vscode.postMessage({ type: 'speed', id: item.id });
          meta.appendChild(speed);

          meta.appendChild(createSparklineSvg(item.history));
          card.appendChild(meta);

          if (editingId === item.id) {
            const box = document.createElement('div');
            box.className = 'write-box';

            const tag = document.createElement('span');
            tag.className = 'l2-tag';
            tag.textContent = 'Level 2 安全写入';

            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'grow';
            input.placeholder = '新值 (' + item.type + ')';
            input.value = item.formattedValue === '—' ? '' : item.formattedValue;

            const applyBtn = document.createElement('button');
            applyBtn.className = 'primary';
            applyBtn.textContent = '确认写入';
            const doWrite = () => {
              const val = input.value.trim();
              if (!val) return;
              vscode.postMessage({ type: 'writeValue', id: item.id, value: val });
              editingId = null;
            };
            applyBtn.addEventListener('click', doWrite);
            input.addEventListener('keydown', (e) => {
              if (e.key === 'Enter') doWrite();
              if (e.key === 'Escape') {
                editingId = null;
                if (latestState) renderState(latestState);
              }
            });

            const cancelBtn = document.createElement('button');
            cancelBtn.textContent = '取消';
            cancelBtn.addEventListener('click', () => {
              editingId = null;
              if (latestState) renderState(latestState);
            });

            box.appendChild(tag);
            box.appendChild(input);
            box.appendChild(applyBtn);
            box.appendChild(cancelBtn);
            card.appendChild(box);
            setTimeout(() => input.focus(), 0);
          }

          els.watchList.appendChild(card);
        }
      }

      window.addEventListener('message', (event) => {
        const msg = event.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'state' && msg.state) {
          renderState(msg.state);
        }
      });

      vscode.postMessage({ type: 'ready' });
    })();
  </script>
</body>
</html>`;
  }
}
