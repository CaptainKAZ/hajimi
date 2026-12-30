// SPDX-License-Identifier: Apache-2.0

import * as vscode from 'vscode';
import type { SupportedBoardId } from './types';
import type {
  MemoryRegionContentBreakdown,
  RegionModuleBreakdownItem,
  SectionUsageEntry,
  SymbolContentRole,
} from '../../core/src/build-analyzer.ts';
import type {
  ArchitectureOverview,
  RegionHierarchyInfo,
} from '../../core/src/stm32-bus-architecture.ts';

export interface MemoryRegionUsage {
  name: string;
  kind: 'flash' | 'ram';
  usedBytes: number;
  totalBytes: number;
  deltaBytes?: number;
  baseAddress?: number;
  sections?: SectionUsageEntry[];
  hierarchy?: RegionHierarchyInfo;
  breakdown?: MemoryRegionContentBreakdown;
  moduleBreakdown?: RegionModuleBreakdownItem[];
}

export interface BuildModuleUsage {
  id?: string;
  path: string;
  label?: string;
  flashBytes: number;
  ramBytes: number;
  flashDeltaBytes?: number;
  ramDeltaBytes?: number;
  category?: string;
}

export interface BuildSymbolItem {
  name: string;
  section: string;
  region: 'flash' | 'ram';
  regionName?: string;
  symbolKind?: 'function' | 'object' | 'other';
  contentRole?: SymbolContentRole;
  addressHex?: string;
  modulePath: string;
  sizeBytes: number;
  deltaBytes?: number;
  address?: number;
  file?: string;
  line?: number;
}

export interface BuildStackRiskItem {
  name: string;
  source: 'static' | 'runtime' | 'combined';
  staticBytes?: number;
  runtimeHighWaterBytes?: number;
  stackSizeBytes: number;
  usagePercent?: number;
  note?: string;
  file?: string;
  line?: number;
}

export interface BuildAnalysisReport {
  app: string;
  board: SupportedBoardId;
  boardDisplayName?: string;
  generatedAt?: string;
  architecture?: ArchitectureOverview;
  regions: MemoryRegionUsage[];
  modules: BuildModuleUsage[];
  symbols: BuildSymbolItem[];
  stacks: BuildStackRiskItem[];
}

export interface TreemapInputItem {
  id: string;
  label: string;
  path: string;
  value: number;
  deltaBytes?: number;
  category?: string;
}

export interface TreemapRect extends TreemapInputItem {
  x: number;
  y: number;
  width: number;
  height: number;
  percent: number;
}

export interface BuildAnalyzerViewDeps {
  analyzeBuild: () => Promise<BuildAnalysisReport | undefined>;
  getInitialReport?: () => BuildAnalysisReport | undefined;
  openLocation?: (file: string, line?: number) => Promise<void>;
}

const STACK_HIGH_RISK_PERCENT = 80;

function makeNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < 24; i++) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}

export function buildAnalyzerCsp(cspSource: string, nonce: string): string {
  return [
    "default-src 'none'",
    `img-src ${cspSource} data:`,
    `style-src ${cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes)) return '0 B';
  const abs = Math.abs(bytes);
  const sign = bytes < 0 ? '-' : '';
  if (abs >= 1024 * 1024) return `${sign}${(abs / (1024 * 1024)).toFixed(2)} MB`;
  if (abs >= 1024) return `${sign}${(abs / 1024).toFixed(1)} KB`;
  return `${sign}${Math.round(abs)} B`;
}

export function formatDeltaBytes(delta: number | undefined): string {
  if (delta === undefined || !Number.isFinite(delta) || delta === 0) return '±0 B';
  const prefix = delta > 0 ? '+' : '-';
  return `${prefix}${formatBytesCompact(Math.abs(delta))}`;
}

/**
 * 标准 Bruls-Huizing-van Wijk Squarified Treemap 算法：
 * 将各模块体积映射到 [0, width] × [0, height] 空间并尽量保证方块长宽比接近 1。
 */
export function computeSquarifiedTreemap(
  items: readonly TreemapInputItem[],
  width: number,
  height: number
): TreemapRect[] {
  const positive = items
    .filter((i) => Number.isFinite(i.value) && i.value > 0)
    .sort((a, b) => b.value - a.value);
  if (positive.length === 0 || width <= 0 || height <= 0) return [];

  const totalValue = positive.reduce((acc, i) => acc + i.value, 0);
  if (totalValue <= 0) return [];

  const totalArea = width * height;
  const scaled = positive.map((item) => ({
    item,
    area: (item.value / totalValue) * totalArea,
    percent: (item.value / totalValue) * 100,
  }));

  const rects: TreemapRect[] = [];
  let rx = 0;
  let ry = 0;
  let rw = width;
  let rh = height;

  const worstAspect = (row: typeof scaled, side: number): number => {
    if (row.length === 0 || side <= 0) return Infinity;
    let sum = 0;
    let minA = Infinity;
    let maxA = 0;
    for (const r of row) {
      sum += r.area;
      if (r.area < minA) minA = r.area;
      if (r.area > maxA) maxA = r.area;
    }
    if (sum <= 0 || minA <= 0) return Infinity;
    const s2 = side * side;
    return Math.max((s2 * maxA) / (sum * sum), (sum * sum) / (s2 * minA));
  };

  const layoutRow = (row: typeof scaled) => {
    const sum = row.reduce((acc, r) => acc + r.area, 0);
    if (sum <= 0) return;
    if (rw >= rh) {
      const colW = rh > 0 ? sum / rh : 0;
      let curY = ry;
      for (const r of row) {
        const h = colW > 0 ? r.area / colW : 0;
        rects.push({
          ...r.item,
          x: rx,
          y: curY,
          width: Math.max(0, colW),
          height: Math.max(0, h),
          percent: r.percent,
        });
        curY += h;
      }
      rx += colW;
      rw = Math.max(0, rw - colW);
    } else {
      const rowH = rw > 0 ? sum / rw : 0;
      let curX = rx;
      for (const r of row) {
        const w = rowH > 0 ? r.area / rowH : 0;
        rects.push({
          ...r.item,
          x: curX,
          y: ry,
          width: Math.max(0, w),
          height: Math.max(0, rowH),
          percent: r.percent,
        });
        curX += w;
      }
      ry += rowH;
      rh = Math.max(0, rh - rowH);
    }
  };

  let remaining = scaled.slice();
  let currentRow: typeof scaled = [];
  while (remaining.length > 0) {
    const next = remaining[0];
    const shortSide = Math.min(rw, rh);
    if (
      currentRow.length === 0 ||
      worstAspect([...currentRow, next], shortSide) <= worstAspect(currentRow, shortSide)
    ) {
      currentRow.push(next);
      remaining = remaining.slice(1);
    } else {
      layoutRow(currentRow);
      currentRow = [];
    }
  }
  if (currentRow.length > 0) {
    layoutRow(currentRow);
  }

  return rects;
}

export function normalizeStackRisk(item: BuildStackRiskItem): {
  usedBytes: number;
  percent: number;
  highRisk: boolean;
} {
  const peak = Math.max(item.staticBytes ?? 0, item.runtimeHighWaterBytes ?? 0);
  const percent =
    item.usagePercent !== undefined && Number.isFinite(item.usagePercent)
      ? item.usagePercent
      : item.stackSizeBytes > 0
        ? Math.round((peak / item.stackSizeBytes) * 1000) / 10
        : 0;
  return {
    usedBytes: peak,
    percent,
    highRisk: percent >= STACK_HIGH_RISK_PERCENT,
  };
}

/**
 * VS Code Editor Tab：`HAJIMI: Build Memory & Stack Analyzer` (`hajimi.buildAnalyzer`)
 * 提供存储区与已知总线连接视图、分区函数/数据构成拆解、交互式 Squarified Treemap、Top 符号表与栈风险分析表。
 */
export class MamboBuildAnalyzerPanel implements vscode.Disposable {
  static readonly viewType = 'hajimi.buildAnalyzer';

  private panel: vscode.WebviewPanel | undefined;
  private report: BuildAnalysisReport | undefined;
  private analyzing = false;
  private notice: { level: 'info' | 'ok' | 'warn' | 'error'; text: string } | undefined;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly deps: BuildAnalyzerViewDeps) {
    this.report = deps.getInitialReport?.();
  }

  async openPanel(options?: { autoAnalyze?: boolean }): Promise<void> {
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.One, false);
    } else {
      const panel = vscode.window.createWebviewPanel(
        MamboBuildAnalyzerPanel.viewType,
        'HAJIMI: Build Analyzer',
        vscode.ViewColumn.One,
        {
          enableScripts: true,
          retainContextWhenHidden: true,
        }
      );
      this.panel = panel;
      panel.webview.html = this.renderHtml(panel.webview);

      const msgDisp = panel.webview.onDidReceiveMessage((msg: Record<string, unknown>) => {
        void this.handleWebviewMessage(msg);
      });
      const dispDisp = panel.onDidDispose(() => {
        this.panel = undefined;
        msgDisp.dispose();
        dispDisp.dispose();
      });
      this.disposables.push(msgDisp, dispDisp);
    }

    if (options?.autoAnalyze || !this.report) {
      await this.reanalyze();
    } else {
      this.pushState();
    }
  }

  setReport(report: BuildAnalysisReport): void {
    this.report = report;
    this.notice = undefined;
    this.pushState();
  }

  getReport(): BuildAnalysisReport | undefined {
    return this.report;
  }

  async reanalyze(): Promise<BuildAnalysisReport | undefined> {
    if (this.analyzing) return this.report;
    this.analyzing = true;
    this.pushState();
    try {
      const next = await this.deps.analyzeBuild();
      if (next) {
        this.report = next;
        const highRiskCount = next.stacks.filter((s) => normalizeStackRisk(s).highRisk).length;
        if (highRiskCount > 0) {
          this.notice = { level: 'warn', text: `分析完成：发现 ${highRiskCount} 项高风险栈（≥80% 水位/静态深）` };
        } else {
          this.notice = { level: 'ok', text: `分析完成：${next.app} (${next.board}) · ${next.symbols.length} 个符号` };
        }
      } else {
        this.notice = { level: 'warn', text: '未找到可用的 zephyr.elf，请先执行 West Build 构建固件。' };
      }
      return next;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.notice = { level: 'error', text: `构建分析失败：${msg}` };
      return undefined;
    } finally {
      this.analyzing = false;
      this.pushState();
    }
  }

  async handleWebviewMessage(msg: Record<string, unknown>): Promise<void> {
    const type = typeof msg.type === 'string' ? msg.type : '';
    switch (type) {
      case 'ready':
        this.pushState();
        return;
      case 'reanalyze':
        await this.reanalyze();
        return;
      case 'openLocation': {
        const file = typeof msg.file === 'string' ? msg.file : '';
        const line = typeof msg.line === 'number' && Number.isFinite(msg.line) ? msg.line : undefined;
        if (file && this.deps.openLocation) {
          await this.deps.openLocation(file, line);
        }
        return;
      }
      default:
        return;
    }
  }

  pushState(): void {
    if (!this.panel) return;
    const report = this.report;
    const flashTreemap = report
      ? computeSquarifiedTreemap(
          report.modules.map((m, idx) => ({
            id: m.id ?? `m-${idx}`,
            label: m.label ?? m.path.split('/').pop() ?? m.path,
            path: m.path,
            value: m.flashBytes,
            deltaBytes: m.flashDeltaBytes,
            category: m.category,
          })),
          1000,
          260
        )
      : [];
    const ramTreemap = report
      ? computeSquarifiedTreemap(
          report.modules.map((m, idx) => ({
            id: m.id ?? `m-${idx}`,
            label: m.label ?? m.path.split('/').pop() ?? m.path,
            path: m.path,
            value: m.ramBytes,
            deltaBytes: m.ramDeltaBytes,
            category: m.category,
          })),
          1000,
          260
        )
      : [];

    const byRegionTreemap: Record<string, TreemapRect[]> = {};
    if (report) {
      for (const r of report.regions) {
        let items: TreemapInputItem[] = [];
        if (r.moduleBreakdown && r.moduleBreakdown.length > 0) {
          items = r.moduleBreakdown.map((m, idx) => ({
            id: `${r.name}-m-${idx}`,
            label: m.label || m.path.split('/').pop() || m.path,
            path: m.path,
            value: m.bytes,
            category: m.path.split('/')[0] || 'other',
          }));
        } else {
          const symAcc = new Map<string, number>();
          for (const s of report.symbols) {
            if (s.regionName === r.name) {
              symAcc.set(s.modulePath, (symAcc.get(s.modulePath) ?? 0) + s.sizeBytes);
            }
          }
          items = Array.from(symAcc.entries()).map(([p, bytes], idx) => ({
            id: `${r.name}-s-${idx}`,
            label: p.split('/').pop() || p,
            path: p,
            value: bytes,
            category: p.split('/')[0] || 'other',
          }));
        }
        byRegionTreemap[r.name] = computeSquarifiedTreemap(items, 1000, 260);
      }
    }

    const normalizedStacks = report
      ? report.stacks.map((s) => ({
          ...s,
          ...normalizeStackRisk(s),
        }))
      : [];

    void this.panel.webview.postMessage({
      type: 'state',
      state: {
        analyzing: this.analyzing,
        notice: this.notice,
        report,
        treemap: {
          flash: flashTreemap,
          ram: ramTreemap,
          byRegion: byRegionTreemap,
        },
        stacks: normalizedStacks,
      },
    });
  }

  dispose(): void {
    if (this.panel) {
      this.panel.dispose();
      this.panel = undefined;
    }
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }

  renderHtml(webview: vscode.Webview): string {
    const nonce = makeNonce();
    const csp = buildAnalyzerCsp(webview.cspSource, nonce);

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>HAJIMI: Build Analyzer</title>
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
      background: var(--vscode-editor-background);
      display: flex;
      flex-direction: column;
    }
    .header {
      padding: 10px 14px;
      border-bottom: 1px solid var(--vscode-panel-border);
      background: var(--vscode-editorWidget-background, var(--vscode-sideBar-background));
      display: flex;
      flex-direction: column;
      gap: 8px;
      flex-shrink: 0;
      max-height: 57vh;
      overflow: auto;
    }
    .header-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .title-group {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .title-text {
      font-size: 13.5px;
      font-weight: 600;
    }
    .badge {
      padding: 2px 8px;
      border-radius: 10px;
      font-size: 11px;
      font-family: var(--mambo-mono-font);
      background: var(--vscode-badge-background, rgba(128,128,128,0.2));
      color: var(--vscode-badge-foreground, var(--vscode-foreground));
    }
    .arch-banner {
      display: none;
      padding: 7px 10px;
      border-radius: 5px;
      border: 1px solid var(--vscode-panel-border);
      background: var(--vscode-editor-background);
      gap: 6px 14px;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      font-size: 11.5px;
    }
    .arch-banner.visible { display: flex; justify-content: flex-start; }
    .arch-banner a { color: var(--vscode-textLink-foreground, #3794ff); text-decoration: underline; }
    .arch-cpu {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .cpu-chip {
      padding: 2px 8px;
      border-radius: 4px;
      font-weight: 700;
      font-family: var(--mambo-mono-font);
      background: rgba(55, 148, 255, 0.18);
      color: var(--vscode-charts-blue, #3794ff);
      border: 1px solid rgba(55, 148, 255, 0.35);
    }
    .arch-meta {
      color: var(--vscode-descriptionForeground, var(--vscode-foreground));
      font-size: 11px;
    }
    .hierarchy-tiers { display: grid; gap: 8px; }
    .bank-grid {
      display: grid;
      gap: 8px;
      align-items: start;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
    }
    .bank-empty { display: flex; gap: 6px; flex-wrap: wrap; align-items: baseline; font-size: 11px; }
    .bank-empty span { border: 1px solid var(--vscode-panel-border); border-radius: 4px; padding: 3px 6px; }
    .region-card {
      padding: 8px 10px;
      border-radius: 5px;
      border: 1px solid var(--vscode-panel-border);
      background: var(--vscode-editor-background);
      font-variant-numeric: tabular-nums;
      cursor: pointer;
      transition: border-color 0.15s ease, box-shadow 0.15s ease;
    }
    .region-card:hover {
      border-color: var(--vscode-focusBorder, #3794ff);
    }
    .region-card.selected {
      border-color: var(--vscode-focusBorder, #3794ff);
      box-shadow: 0 0 0 1px var(--vscode-focusBorder, #3794ff);
    }
    .region-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-bottom: 5px;
    }
    .region-title-wrap {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .region-name {
      font-weight: 700;
      font-size: 12px;
      letter-spacing: 0.02em;
    }
    .bank-objects { color: var(--vscode-descriptionForeground); font: 11px var(--mambo-mono-font); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: 5px; }
    .bank-domain { font: 11px var(--mambo-mono-font); color: var(--vscode-charts-blue, #3794ff); }
    .region-card { min-width: 0; }
    .delta-pill {
      padding: 1px 6px;
      border-radius: 9px;
      font-size: 10.5px;
      font-weight: 600;
      font-family: var(--mambo-mono-font);
    }
    .delta-pill.inc {
      background: rgba(241, 76, 76, 0.18);
      color: var(--vscode-errorForeground, #f14c4c);
    }
    .delta-pill.dec {
      background: rgba(56, 161, 105, 0.2);
      color: var(--vscode-charts-green, #4ec9b0);
    }
    .delta-pill.flat {
      background: rgba(128, 128, 128, 0.16);
      color: var(--vscode-descriptionForeground, var(--vscode-foreground));
    }
    .progress-track {
      width: 100%;
      height: 7px;
      border-radius: 4px;
      background: rgba(128, 128, 128, 0.22);
      overflow: hidden;
      margin-bottom: 4px;
    }
    .progress-fill {
      height: 100%;
      border-radius: 4px;
      transition: width 0.35s ease;
    }
    .region-meta {
      display: flex;
      justify-content: space-between;
      gap: 6px;
      flex-wrap: wrap;
      font-size: 11px;
      color: var(--vscode-descriptionForeground, var(--vscode-foreground));
    }
    .mix-line {
      margin-top: 4px;
      font-size: 10.5px;
      color: var(--vscode-descriptionForeground, var(--vscode-foreground));
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .mix-code { color: var(--vscode-charts-blue, #3794ff); font-weight: 600; }
    .mix-data { color: var(--vscode-charts-green, #4ec9b0); font-weight: 600; }
    .bank-map { position: relative; height: 10px; border-radius: 2px; }
    .bank-map button { position: absolute; top: 0; height: 100%; padding: 0; min-width: 0; border-radius: 0; }
    .bank-map button.divided { box-shadow: inset 1px 0 var(--vscode-editor-background); }
    .soc-tree { display: grid; gap: 5px; font-size: 12px; }
    .soc-tree .cpu-chip { justify-self: start; }
    .soc-row { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; padding-left: 12px; position: relative; }
    .soc-row::before { content: ''; position: absolute; left: 2px; top: -6px; height: calc(50% + 6px); width: 7px; border: solid var(--vscode-descriptionForeground); border-width: 0 0 1px 1px; }
    .soc-route { min-width: 148px; color: var(--vscode-descriptionForeground); }
    .on-path .soc-route { color: var(--vscode-charts-blue, #3794ff); font-weight: 600; }
    .soc-bank { padding: 5px 8px; background: var(--vscode-editor-background); color: var(--vscode-foreground); font-size: 11.5px; border: 1px solid var(--vscode-panel-border); border-radius: 4px; cursor: pointer; }
    .soc-bank:hover, .soc-bank[aria-pressed=true] { border-color: var(--vscode-focusBorder); }
    .soc-bank[aria-pressed=true] { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); font-weight: 600; }
    .bank-key:not([hidden]) { display: inline-block; width: 8px; height: 8px; margin-right: 5px; border-radius: 2px; }
    .bank-map button:is(:hover, :focus-visible) { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; z-index: 1; }
    .bank-data .section-target { background: var(--vscode-list-inactiveSelectionBackground, rgba(55,148,255,.16)); }
    .bank-data { font-family: var(--mambo-mono-font); font-size: 11px; overflow-wrap: anywhere; line-height: 1.65; }
    .bank-data summary { cursor: pointer; }
    .bank-data details { border-top: 1px solid var(--vscode-panel-border); padding-block: 2px; }
    .bank-data small { display: block; padding-left: 12px; font-size: inherit; color: var(--vscode-descriptionForeground); }
    button {
      height: 25px;
      padding: 0 10px;
      border: none;
      border-radius: 3px;
      cursor: pointer;
      font-size: 12px;
      font-weight: 500;
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
    }
    button:hover:not(:disabled) { background: var(--vscode-button-secondaryHoverBackground); }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    button.primary {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
    }
    button.primary:hover:not(:disabled) { background: var(--vscode-button-hoverBackground); }
    .seg-group {
      display: inline-flex;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 4px;
      overflow: hidden;
      flex-wrap: wrap;
    }
    .seg-btn {
      height: 23px;
      padding: 0 9px;
      border-radius: 0;
      font-size: 11px;
      background: transparent;
      color: var(--vscode-foreground);
      opacity: 0.8;
    }
    .seg-btn.active {
      opacity: 1;
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
    }
    .notice {
      display: none;
      padding: 5px 14px;
      font-size: 11.5px;
      border-bottom: 1px solid var(--vscode-panel-border);
      background: var(--vscode-editorWidget-background);
      flex-shrink: 0;
    }
    .notice.visible { display: block; }
    .notice.ok { color: var(--vscode-charts-green, #4ec9b0); }
    .notice.warn { color: var(--vscode-editorWarning-foreground, #cca700); }
    .notice.error { color: var(--vscode-errorForeground, #f14c4c); }
    .content {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .treemap-section {
      padding: 8px 14px;
      border-bottom: 1px solid var(--vscode-panel-border);
      flex-shrink: 0;
    }
    .section-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 6px;
      flex-wrap: wrap;
    }
    .treemap-wrap {
      position: relative;
      width: 100%;
      height: clamp(132px, 22vh, 210px);
      border: 1px solid var(--vscode-panel-border);
      border-radius: 5px;
      overflow: hidden;
      background: var(--vscode-sideBar-background, var(--vscode-editor-background));
    }
    .treemap-svg {
      width: 100%;
      height: 100%;
      display: block;
    }
    .tm-node {
      cursor: pointer;
      transition: opacity 0.15s ease;
    }
    .tm-node:hover { opacity: 0.9; }
    .tm-node.dimmed { opacity: 0.35; }
    .tm-tooltip {
      position: fixed;
      pointer-events: none;
      z-index: 50;
      display: none;
      padding: 6px 9px;
      border-radius: 4px;
      font-size: 11.5px;
      background: var(--vscode-editorHoverWidget-background, #252526);
      color: var(--vscode-editorHoverWidget-foreground, var(--vscode-foreground));
      border: 1px solid var(--vscode-editorHoverWidget-border, var(--vscode-panel-border));
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
      max-width: 340px;
      line-height: 1.45;
    }
    .tabs-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 14px;
      border-bottom: 1px solid var(--vscode-panel-border);
      background: var(--vscode-editorWidget-background, var(--vscode-sideBar-background));
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .tab-buttons {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .tab-btn {
      height: 25px;
      padding: 0 10px;
      border-radius: 4px;
      background: transparent;
      color: var(--vscode-descriptionForeground, var(--vscode-foreground));
      border: 1px solid transparent;
    }
    .tab-btn.active {
      background: var(--vscode-editor-background);
      color: var(--vscode-foreground);
      border-color: var(--vscode-panel-border);
      font-weight: 600;
    }
    .filter-controls {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .filter-pill {
      display: none;
      align-items: center;
      gap: 5px;
      padding: 2px 8px;
      border-radius: 10px;
      font-size: 11px;
      background: rgba(55, 148, 255, 0.18);
      color: var(--vscode-charts-blue, #3794ff);
    }
    .filter-pill.visible { display: inline-flex; }
    input[type="text"] {
      height: 24px;
      padding: 2px 8px;
      width: min(200px, 40vw);
      font-size: 12px;
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
      border-radius: 3px;
    }
    .table-scroll {
      flex: 1;
      min-height: 0;
      overflow: auto;
      padding: 0 14px 12px 14px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-variant-numeric: tabular-nums;
      font-size: 11.5px;
    }
    thead th {
      position: sticky;
      top: 0;
      z-index: 2;
      text-align: left;
      padding: 7px 6px;
      background: var(--vscode-editor-background);
      border-bottom: 1px solid var(--vscode-panel-border);
      color: var(--vscode-descriptionForeground, var(--vscode-foreground));
      cursor: pointer;
      user-select: none;
      white-space: nowrap;
    }
    tbody td {
      padding: 6px;
      border-bottom: 1px solid var(--vscode-panel-border);
      vertical-align: middle;
    }
    tbody tr:hover { background: var(--vscode-list-hoverBackground); }
    tr.stack-danger {
      background: rgba(241, 76, 76, 0.16);
      color: var(--vscode-errorForeground, #f14c4c);
      font-weight: 600;
    }
    .mono { font-family: var(--mambo-mono-font); }
    .link-btn {
      background: transparent;
      color: var(--vscode-textLink-foreground, #3794ff);
      padding: 0;
      height: auto;
      font-family: var(--mambo-mono-font);
      font-size: 11.5px;
      text-decoration: underline;
    }
    .sec-tag {
      padding: 1px 5px;
      border-radius: 3px;
      font-size: 10.5px;
      font-family: var(--mambo-mono-font);
      background: rgba(128, 128, 128, 0.16);
    }
    .role-tag {
      padding: 1px 6px;
      border-radius: 8px;
      font-size: 10.5px;
      font-weight: 600;
      white-space: nowrap;
    }
    .role-tag.code { background: rgba(55, 148, 255, 0.18); color: var(--vscode-charts-blue, #3794ff); }
    .role-tag.rodata { background: rgba(20, 184, 166, 0.18); color: #14b8a6; }
    .role-tag.data { background: rgba(217, 119, 6, 0.18); color: #e2a03f; }
    .role-tag.bss { background: rgba(138, 99, 210, 0.2); color: #b794f4; }
    .role-tag.noinit { background: rgba(128, 128, 128, 0.2); color: var(--vscode-descriptionForeground); }
    .risk-badge {
      padding: 1px 6px;
      border-radius: 8px;
      font-size: 10.5px;
      font-weight: 600;
    }
    .risk-badge.high {
      background: rgba(241, 76, 76, 0.24);
      border: 1px solid var(--vscode-errorForeground, #f14c4c);
      color: var(--vscode-errorForeground, #f14c4c);
    }
    .risk-badge.ok {
      background: rgba(56, 161, 105, 0.18);
      color: var(--vscode-charts-green, #4ec9b0);
    }
    .empty-state {
      padding: 36px 20px;
      text-align: center;
      color: var(--vscode-descriptionForeground, var(--vscode-foreground));
    }
  </style>
</head>
<body>
  <div class="header">
    <div class="header-top">
      <div class="title-group">
        <span class="title-text">存储布局与栈风险</span>
        <span class="badge" id="targetBadge">等待分析</span>
      </div>
      <div>
        <button id="reanalyzeBtn" class="primary">重新分析</button>
      </div>
    </div>
    <div id="archBanner" class="arch-banner"></div>
    <div class="region-meta">
      <span>选择分区查看模块与符号 · 点击色块定位链接段</span>
    </div>
    <div class="hierarchy-tiers" id="regionsGrid"></div>
  </div>

  <div id="noticeBar" class="notice"></div>

  <div class="content">
    <section class="treemap-section">
      <div class="section-bar">
        <div class="title-group">
          <span style="font-weight:600;font-size:12px;" id="treemapTitle">模块体积分布 (Squarified Treemap)</span>
          <span style="font-size:11px;opacity:0.75;">点击模块筛选符号 · 点击空白或按 Esc 取消</span>
        </div>
        <div class="seg-group" id="scopeBtnGroup" role="group" aria-label="存储区范围切换">
          <button id="tmFlashBtn" class="seg-btn active">全部 Flash</button>
          <button id="tmRamBtn" class="seg-btn">全部 RAM</button>
        </div>
      </div>
      <div class="treemap-wrap" id="treemapWrap">
        <svg id="treemapSvg" class="treemap-svg"></svg>
      </div>
    </section>

    <div class="tabs-bar">
      <div class="tab-buttons">
        <button id="tabSymbolsBtn" class="tab-btn active">存储区函数与数据明细</button>
        <button id="tabStacksBtn" class="tab-btn">栈水位与静态栈风险</button>
        <div class="seg-group" id="kindFilterGroup" role="group" aria-label="函数与数据筛选">
          <button id="kindAllBtn" class="seg-btn active">全部</button>
          <button id="kindFuncBtn" class="seg-btn">函数</button>
          <button id="kindDataBtn" class="seg-btn">数据</button>
        </div>
      </div>
      <div class="filter-controls">
        <span id="moduleFilterPill" class="filter-pill">
          <span id="moduleFilterText"></span>
          <button id="clearFilterBtn" style="height:18px;padding:0 5px;font-size:10.5px;">清除</button>
        </span>
        <input id="searchInput" type="text" placeholder="搜索函数 / 变量 / 段 / 模块..." />
      </div>
    </div>

    <div class="table-scroll">
      <div id="symbolsTabPane">
        <table>
          <thead>
            <tr>
              <th data-sort="name" style="width: 28%;">符号名</th>
              <th data-sort="contentRole" style="width: 11%;">类别</th>
              <th data-sort="regionName" style="width: 11%;">存储区</th>
              <th data-sort="section" style="width: 11%;">段</th>
              <th data-sort="modulePath" style="width: 21%;">所属模块</th>
              <th data-sort="sizeBytes" style="width: 9%;">体积 ▼</th>
              <th data-sort="deltaBytes" style="width: 9%;">相对上次 Δ</th>
            </tr>
          </thead>
          <tbody id="symbolsBody"></tbody>
        </table>
      </div>

      <div id="stacksTabPane" style="display:none;">
        <table>
          <thead>
            <tr>
              <th style="width: 24%;">线程 / 函数</th>
              <th style="width: 12%;">来源</th>
              <th style="width: 18%;">静态最坏 / 运行水位</th>
              <th style="width: 12%;">总栈容量</th>
              <th style="width: 18%;">风险占比 (≥80% 标红)</th>
              <th style="width: 16%;">说明</th>
            </tr>
          </thead>
          <tbody id="stacksBody"></tbody>
        </table>
      </div>
    </div>
  </div>

  <div id="tmTooltip" class="tm-tooltip"></div>

  <script nonce="${nonce}">
    (function () {
      const vscode = acquireVsCodeApi();
      const els = {
        targetBadge: document.getElementById('targetBadge'),
        reanalyzeBtn: document.getElementById('reanalyzeBtn'),
        archBanner: document.getElementById('archBanner'),
        regionsGrid: document.getElementById('regionsGrid'),
        noticeBar: document.getElementById('noticeBar'),
        treemapTitle: document.getElementById('treemapTitle'),
        scopeBtnGroup: document.getElementById('scopeBtnGroup'),
        tmFlashBtn: document.getElementById('tmFlashBtn'),
        tmRamBtn: document.getElementById('tmRamBtn'),
        treemapWrap: document.getElementById('treemapWrap'),
        treemapSvg: document.getElementById('treemapSvg'),
        tmTooltip: document.getElementById('tmTooltip'),
        tabSymbolsBtn: document.getElementById('tabSymbolsBtn'),
        tabStacksBtn: document.getElementById('tabStacksBtn'),
        kindFilterGroup: document.getElementById('kindFilterGroup'),
        kindAllBtn: document.getElementById('kindAllBtn'),
        kindFuncBtn: document.getElementById('kindFuncBtn'),
        kindDataBtn: document.getElementById('kindDataBtn'),
        moduleFilterPill: document.getElementById('moduleFilterPill'),
        moduleFilterText: document.getElementById('moduleFilterText'),
        clearFilterBtn: document.getElementById('clearFilterBtn'),
        searchInput: document.getElementById('searchInput'),
        symbolsTabPane: document.getElementById('symbolsTabPane'),
        stacksTabPane: document.getElementById('stacksTabPane'),
        symbolsBody: document.getElementById('symbolsBody'),
        stacksBody: document.getElementById('stacksBody'),
      };

      const PALETTE = [
        '#2b7de9',
        '#149e8a',
        '#8a63d2',
        '#d97706',
        '#2563eb',
        '#059669',
        '#db2777',
        '#0891b2',
      ];

      let currentState = null;
      let treemapMode = 'flash';
      let selectedRegionName = '';
      let symbolKindFilter = 'all';
      let activeTab = 'symbols';
      let selectedModulePath = '';
      let searchQuery = '';
      let sortKey = 'sizeBytes';
      let sortAsc = false;

      function fmtBytes(b) {
        if (!Number.isFinite(b)) return '0 B';
        const abs = Math.abs(b);
        const sign = b < 0 ? '-' : '';
        if (abs >= 1048576) return sign + (abs / 1048576).toFixed(2) + ' MB';
        if (abs >= 1024) return sign + (abs / 1024).toFixed(1) + ' KB';
        return sign + Math.round(abs) + ' B';
      }

      function fmtDelta(d) {
        if (!d || !Number.isFinite(d)) return '±0 B';
        return (d > 0 ? '+' : '-') + fmtBytes(Math.abs(d));
      }

      function hex32(n) {
        if (typeof n !== 'number' || !Number.isFinite(n)) return '0x00000000';
        return '0x' + (n >>> 0).toString(16).padStart(8, '0').toUpperCase();
      }

      function regionBarColor(pct, kind) {
        if (pct >= 92) return 'var(--vscode-errorForeground, #f14c4c)';
        if (pct >= 80) return 'var(--vscode-editorWarning-foreground, #cca700)';
        return kind === 'flash'
          ? 'var(--vscode-charts-blue, #3794ff)'
          : 'var(--vscode-charts-green, #4ec9b0)';
      }

      function colorForModule(path, idx) {
        const lower = String(path || '').toLowerCase();
        if (lower.startsWith('app') || lower.includes('samples/')) return '#2b7de9';
        if (lower.includes('ares') || lower.includes('mambo')) return '#149e8a';
        if (lower.includes('driver')) return '#8a63d2';
        if (lower.includes('kernel')) return '#d97706';
        if (lower.includes('hal') || lower.includes('stm32')) return '#0891b2';
        return PALETTE[idx % PALETTE.length];
      }

      function inferSymKind(sym) {
        if (sym.symbolKind === 'function') return 'function';
        if (sym.symbolKind === 'object') return 'object';
        if (sym.contentRole === 'code') return 'function';
        const sec = String(sym.section || '').toLowerCase();
        if (sec.includes('text') || sec.includes('ramfunc') || sec.includes('itcm')) return 'function';
        return 'object';
      }

      function describeRole(sym) {
        const kind = inferSymKind(sym);
        if (kind === 'function') return { cls: 'code', text: '函数 Code' };
        const role = sym.contentRole || '';
        const sec = String(sym.section || '').toLowerCase();
        if (role === 'rodata' || sec.includes('rodata') || (!sec.includes('data') && sym.region === 'flash')) {
          return { cls: 'rodata', text: '常量 .rodata' };
        }
        if (role === 'bss' || sec.includes('bss')) return { cls: 'bss', text: '零初值 .bss' };
        if (role === 'noinit' || sec.includes('noinit') || sec.includes('stack')) {
          return { cls: 'noinit', text: '未初值 .noinit' };
        }
        return { cls: 'data', text: '变量 .data' };
      }

      function selectScope(mode, regionName) {
        selectedModulePath = '';
        if (regionName) {
          selectedRegionName = selectedRegionName === regionName ? '' : regionName;
          if (selectedRegionName) {
            const reg = (currentState?.report?.regions || []).find((r) => r.name === selectedRegionName);
            if (reg) treemapMode = reg.kind;
          }
        } else {
          selectedRegionName = '';
          treemapMode = mode;
        }
        renderRegions();
        renderScopeButtons();
        renderTreemap();
        renderSymbolsTable();
      }

      els.reanalyzeBtn.addEventListener('click', () => vscode.postMessage({ type: 'reanalyze' }));
      els.tabSymbolsBtn.addEventListener('click', () => {
        activeTab = 'symbols';
        syncTabs();
      });
      els.tabStacksBtn.addEventListener('click', () => {
        activeTab = 'stacks';
        syncTabs();
      });
      els.kindAllBtn.addEventListener('click', () => {
        symbolKindFilter = 'all';
        syncKindButtons();
        renderSymbolsTable();
      });
      els.kindFuncBtn.addEventListener('click', () => {
        symbolKindFilter = 'function';
        syncKindButtons();
        renderSymbolsTable();
      });
      els.kindDataBtn.addEventListener('click', () => {
        symbolKindFilter = 'object';
        syncKindButtons();
        renderSymbolsTable();
      });
      els.clearFilterBtn.addEventListener('click', () => {
        selectedModulePath = '';
        selectedRegionName = '';
        renderRegions();
        renderScopeButtons();
        renderTreemap();
        renderSymbolsTable();
      });
      els.searchInput.addEventListener('input', () => {
        searchQuery = els.searchInput.value.trim().toLowerCase();
        renderSymbolsTable();
        renderStacksTable();
      });

      document.querySelectorAll('#symbolsTabPane th[data-sort]').forEach((th) => {
        th.addEventListener('click', () => {
          const k = th.dataset.sort;
          if (sortKey === k) sortAsc = !sortAsc;
          else {
            sortKey = k;
            sortAsc = k === 'name' || k === 'section' || k === 'modulePath' || k === 'regionName' || k === 'contentRole';
          }
          renderSymbolsTable();
        });
      });

      function syncTabs() {
        els.tabSymbolsBtn.classList.toggle('active', activeTab === 'symbols');
        els.tabStacksBtn.classList.toggle('active', activeTab === 'stacks');
        els.symbolsTabPane.style.display = activeTab === 'symbols' ? 'block' : 'none';
        els.stacksTabPane.style.display = activeTab === 'stacks' ? 'block' : 'none';
        els.kindFilterGroup.style.display = activeTab === 'symbols' ? 'inline-flex' : 'none';
      }

      function syncKindButtons() {
        els.kindAllBtn.classList.toggle('active', symbolKindFilter === 'all');
        els.kindFuncBtn.classList.toggle('active', symbolKindFilter === 'function');
        els.kindDataBtn.classList.toggle('active', symbolKindFilter === 'object');
      }

      function renderArchBanner() {
        els.archBanner.textContent = '';
        const arch = currentState?.report?.architecture;
        if (!arch) {
          els.archBanner.classList.remove('visible');
          return;
        }
        els.archBanner.classList.add('visible');

        const label = document.createElement('span');
        label.textContent = [arch.socName, arch.notice || arch.referenceSource].filter(Boolean).join('   /   ');
        els.archBanner.appendChild(label);
        for (const ref of arch.references || []) {
          if (!URL.canParse(ref.url) || new URL(ref.url).protocol !== 'https:') continue;
          const link = document.createElement('a');
          link.href = ref.url;
          link.textContent = ref.title;
          link.title = ref.url;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          els.archBanner.appendChild(link);
        }
      }

      function renderScopeButtons() {
        els.scopeBtnGroup.textContent = '';
        const regions = currentState?.report?.regions || [];

        const mkBtn = (label, active, onClick) => {
          const b = document.createElement('button');
          b.className = 'seg-btn' + (active ? ' active' : '');
          b.textContent = label;
          b.addEventListener('click', onClick);
          els.scopeBtnGroup.appendChild(b);
        };

        mkBtn('全部 Flash', !selectedRegionName && treemapMode === 'flash', () => selectScope('flash', ''));
        mkBtn('全部 RAM', !selectedRegionName && treemapMode === 'ram', () => selectScope('ram', ''));
        for (const r of regions) {
          mkBtn(regionLabel(r), selectedRegionName === r.name, () => selectScope(r.kind, r.name));
        }

        els.treemapTitle.textContent = selectedRegionName
          ? '存储区模块体积分布 · ' + selectedRegionName + ' (Squarified Treemap)'
          : '模块体积分布 (Squarified Treemap)';
      }

      // Use rendered distance, not section index. A few bytes between large
      // sections can disappear entirely at the current zoom level.
      const bankColors = ['#51c9ba', '#f5aa54', '#a58bfa', '#ed789b', '#62b6ff', '#b6d875', '#ee945f', '#70d6f1'];
      const bankObserver = new ResizeObserver(entries => {
        for (const { target, contentRect } of entries) {
          const lastEnd = bankColors.map(() => -Infinity);
          for (const bar of target.children) {
            if (!bar.sectionKey) continue;
            const start = Math.round(bar.startRatio * contentRect.width);
            const end = Math.round(bar.endRatio * contentRect.width);
            const key = bar.sectionKey;
            bar.hidden = key.hidden = start >= end;
            if (bar.hidden) continue;
            // Maximize the pixel gap before reusing a color.
            const index = lastEnd.indexOf(Math.min(...lastEnd));
            lastEnd[index] = end;
            bar.style.background = key.style.background = bankColors[index];
            bar.classList.toggle('divided', end - start >= 4 && start > 0);
          }
        }
      });

      function regionLabel(r) {
        const physical = r.hierarchy?.physicalName;
        return physical && physical !== r.name ? physical + '（链接区 ' + r.name + '）' : r.name;
      }

      function buildRegionCard(r) {
        const pct = r.totalBytes > 0 ? Math.min(100, (r.usedBytes / r.totalBytes) * 100) : 0;
        const card = document.createElement('div');
        card.className = 'region-card' + (selectedRegionName === r.name ? ' selected' : '');
        card.addEventListener('click', (ev) => {
          if (r.hierarchy?.via && selectedRegionName === r.name) return;
          if (ev.target && ev.target.closest && ev.target.closest('details, summary, button')) return;
          selectScope(r.kind, r.name);
        });

        const head = document.createElement('div');
        head.className = 'region-head';

        const titleWrap = document.createElement('div');
        titleWrap.className = 'region-title-wrap';
        const name = document.createElement('span');
        name.className = 'region-name';
        name.textContent = regionLabel(r);
        titleWrap.appendChild(name);

        if (typeof r.baseAddress === 'number') {
          const addrSpan = document.createElement('span');
          addrSpan.className = 'arch-meta mono';
          addrSpan.textContent = hex32(r.baseAddress);
          titleWrap.appendChild(addrSpan);
        }

        if (r.hierarchy?.via) {
          const path = document.createElement('span');
          path.className = 'bank-domain';
          path.textContent = [r.hierarchy.domain, r.hierarchy.connection].filter(Boolean).join(' · ');
          titleWrap.appendChild(path);
        }
        card.title = provenance(r);

        const delta = document.createElement('span');
        const dVal = r.deltaBytes || 0;
        delta.className = 'delta-pill ' + (dVal > 0 ? 'inc' : dVal < 0 ? 'dec' : 'flat');
        delta.textContent = fmtDelta(dVal);
        head.appendChild(titleWrap);
        if (dVal) head.appendChild(delta);
        card.appendChild(head);

        const track = document.createElement('div');
        const mapped = r.sections?.length && r.totalBytes > 0 && typeof r.baseAddress === 'number';
        track.className = mapped ? 'progress-track bank-map' : 'progress-track';
        if (!mapped) {
          const fill = document.createElement('div');
          fill.className = 'progress-fill';
          fill.style.width = pct.toFixed(1) + '%';
          fill.style.background = regionBarColor(pct, r.kind);
          track.appendChild(fill);
        }
        card.appendChild(track);

        const meta = document.createElement('div');
        meta.className = 'region-meta';
        const left = document.createElement('span');
        left.textContent = fmtBytes(r.usedBytes) + ' / ' + fmtBytes(r.totalBytes);
        const right = document.createElement('span');
        right.style.fontWeight = '600';
        right.textContent = pct.toFixed(1) + '%';
        if (pct >= 80) right.style.color = regionBarColor(pct, r.kind);
        meta.appendChild(left);
        meta.appendChild(right);
        card.appendChild(meta);

        if (r.breakdown) {
          const b = r.breakdown;
          const parts = [['代码', b.codeBytes], ['常量', b.rodataBytes], ['已初始化', b.dataBytes],
            ['清零', b.bssBytes], ['保留', b.noinitBytes], ['初值副本', b.lmaInitBytes], ['其他', b.otherBytes]]
            .filter(p => p[1]).sort((a, b) => b[1] - a[1]);
          const mix = document.createElement('div');
          mix.className = 'mix-line';
          const sizes = parts.map(p => p[0] + ' ' + fmtBytes(p[1]));
          mix.textContent = sizes.slice(0, 3).join(' · ');
          mix.title = sizes.join(' / ');
          card.appendChild(mix);
        }
        const biggest = (r.sections || []).flatMap(s => s.largestSymbols || []).sort((a,b) => b.size - a.size);
        if (biggest.length) {
          const preview = document.createElement('div');
          preview.className = 'bank-objects';
          preview.textContent = biggest[0].name + ' · ' + fmtBytes(biggest[0].size);
          preview.title = biggest.slice(0, 5).map(s => s.name + ' · ' + fmtBytes(s.size)).join(' / ');
          card.appendChild(preview);
        }

        if (r.sections?.length && r.totalBytes > 0) {
          const at = (s) => (s.countedAsLmaInit ? s.lma : s.vma);
          const data = document.createElement('details');
          data.className = 'bank-data';
          const label = document.createElement('summary');
          label.textContent = r.sections.length + ' 个链接段与段内符号';
          data.appendChild(label);
          const candidates = r.sections.flatMap((s) => s.dmaCandidates || []);
          if (candidates.length) {
            label.textContent += ' · ⚠ D-Cache 行对齐线索 ' + candidates.length;
            const hint = document.createElement('small');
            hint.textContent = '以下名称含 DMA 的对象未按缓存行对齐。请核实实际用途和 MPU 策略。';
            data.appendChild(hint);
            for (const candidate of candidates) {
              const entry = document.createElement('small');
              entry.textContent = candidate;
              data.appendChild(entry);
            }
          }
          for (const s of [...r.sections].sort((a, b) => at(a) - at(b))) {
            const copy = s.countedAsLmaInit;
            const text =
              s.name +
              ' · ' +
              fmtBytes(s.size) +
              ' · ' +
              hex32(at(s)) +
              (copy ? ' → ' + hex32(s.vma) : s.isNoBits ? ' · 无镜像数据' : '');
            const row = document.createElement(s.largestSymbols?.length ? 'details' : 'div');
            const title = document.createElement(s.largestSymbols?.length ? 'summary' : 'div');
            title.textContent = text;
            if (mapped) {
              const bar = document.createElement('button');
              bar.type = 'button';
              bar.setAttribute('aria-label', '定位链接段 ' + text);
              bar.addEventListener('click', () => {
                data.open = true;
                if (row.tagName === 'DETAILS') row.open = true;
                row.classList.add('section-target');
                if (title.tagName !== 'SUMMARY') title.tabIndex = -1;
                title.focus({ preventScroll: true });
                row.scrollIntoView({ block: 'nearest' });
              });
              bar.startRatio = (at(s) - r.baseAddress) / r.totalBytes;
              bar.endRatio = bar.startRatio + s.size / r.totalBytes;
              bar.style.left = (bar.startRatio * 100) + '%';
              bar.style.width = (s.size / r.totalBytes * 100) + '%';
              bar.title = text;
              bar.sectionKey = document.createElement('i');
              bar.sectionKey.className = 'bank-key';
              title.prepend(bar.sectionKey);
              track.appendChild(bar);
            }
            row.appendChild(title);
            for (const sym of s.largestSymbols || []) {
              const line = document.createElement('small');
              const kindTag = sym.type === 'function' ? '[函数] ' : '[数据] ';
              line.textContent = kindTag + sym.name + ' · ' + fmtBytes(sym.size) + ' · ' + sym.addressHex;
              line.title = sym.modulePath;
              row.appendChild(line);
            }
            data.appendChild(row);
          }
          if (mapped) bankObserver.observe(track);
          card.appendChild(data);
        }
        return card;
      }

      function renderTopology(regions, arch) {
        const linked = regions.filter(r => r.hierarchy?.via);
        const selected = regions.find(r => r.name === selectedRegionName)
          || linked.find(r => r.kind === 'ram' && r.usedBytes)
          || linked.find(r => r.usedBytes) || linked[0];
        const tree = document.createElement('div');
        tree.className = 'soc-tree';
        const cpu = document.createElement('strong');
        cpu.className = 'cpu-chip';
        cpu.textContent = arch.cpuCore;
        tree.appendChild(cpu);
        const path = [];
        for (let key = selected?.hierarchy?.via; key && key !== 'cpu'; key = arch.routes[key].parent) path.unshift(key);
        function branch(parent, depth) {
          for (const [id, route] of Object.entries(arch.routes)) {
            if (route.parent !== parent) continue;
            const row = document.createElement('div');
            row.className = 'soc-row' + (path.includes(id) ? ' on-path' : '');
            row.style.marginLeft = (depth * 18) + 'px';
            const tag = document.createElement('span');
            tag.className = 'soc-route';
            tag.textContent = [route.domain, route.label].filter(Boolean).join(' · ');
            row.appendChild(tag);
            const group = regions.filter(r => r.hierarchy?.via === id);
            for (const r of group) {
              const button = document.createElement('button');
              button.className = 'soc-bank';
              button.setAttribute('aria-pressed', String(r === selected));
              button.textContent = r.hierarchy.physicalName + ' · ' + fmtBytes(r.totalBytes);
              button.title = regionLabel(r) + ' · ' + hex32(r.baseAddress) + ' · 已用 ' + fmtBytes(r.usedBytes);
              button.addEventListener('click', () => {
                if (selectedRegionName !== r.name) selectScope(r.kind, r.name);
                const next = tree.isConnected ? button : els.regionsGrid.querySelector('.soc-bank[aria-pressed=true]');
                next?.focus({ preventScroll: true });
              });
              row.appendChild(button);
            }
            const start = tree.childElementCount;
            tree.appendChild(row);
            branch(id, depth + 1);
            if (!group.length && tree.childElementCount === start + 1) row.remove();
          }
        }
        branch('cpu', 0);
        els.regionsGrid.appendChild(tree);
        if (selected?.hierarchy?.via) {
          const trace = document.createElement('div');
          trace.className = 'bank-domain';
          trace.textContent = [arch.cpuCore, ...path.map(key => arch.routes[key].label), selected.hierarchy.physicalName].join(' → ');
          els.regionsGrid.appendChild(trace);
          els.regionsGrid.appendChild(buildRegionCard(selected));
        }
      }

      function renderRegions() {
        bankObserver.disconnect();
        els.regionsGrid.textContent = '';
        const regions = currentState && currentState.report ? currentState.report.regions || [] : [];
        if (regions.length === 0) {
          const div = document.createElement('div');
          div.style.opacity = '0.75';
          div.style.fontSize = '11.5px';
          div.textContent = currentState?.report
            ? '缺少 Zephyr 存储区信息，请构建并生成 zephyr.dts 与 .config。'
            : '等待构建分析';
          els.regionsGrid.appendChild(div);
          return;
        }

        const arch = currentState.report.architecture;
        const mapped = Boolean(arch?.routes && regions.some(r => r.hierarchy?.via));
        if (mapped) renderTopology(regions, arch);
        const grid = document.createElement('div');
        grid.className = 'bank-grid';
        const empty = document.createElement('div');
        empty.className = 'bank-empty';
        empty.textContent = '无已分配段';
        for (const r of regions) {
          if (mapped && r.hierarchy?.via) continue;
          if (r.usedBytes) {
            grid.appendChild(buildRegionCard(r));
          } else {
            const pill = document.createElement('span');
            pill.title = provenance(r) + ' · ' + hex32(r.baseAddress);
            pill.textContent = regionLabel(r) + ' · ' + fmtBytes(r.totalBytes);
            empty.appendChild(pill);
          }
        }
        if (grid.children.length) els.regionsGrid.appendChild(grid);
        if (empty.children.length) els.regionsGrid.appendChild(empty);
      }

      function provenance(r) {
        return r.hierarchy?.source ? '依据 · ' + r.hierarchy.source : 'Zephyr DTS / Kconfig';
      }

      function clearModuleSelection() {
        els.tmTooltip.style.display = 'none';
        if (!selectedModulePath) return;
        selectedModulePath = '';
        renderTreemap();
        renderSymbolsTable();
      }

      function clearSectionHighlight(event) {
        const row = document.querySelector('.bank-data .section-target');
        if (row && !row.contains(event?.target)) row.classList.remove('section-target');
      }

      // Clear the previous row before the target handler highlights the next one.
      document.addEventListener('click', clearSectionHighlight, true);
      document.addEventListener('click', clearModuleSelection);
      function clearChartSelection() {
        clearSectionHighlight();
        clearModuleSelection();
      }
      window.addEventListener('blur', clearChartSelection);
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !event.isComposing) clearChartSelection();
      });

      function renderTreemap() {
        els.tmTooltip.style.display = 'none';
        const svgNS = 'http://www.w3.org/2000/svg';
        els.treemapSvg.textContent = '';
        const wrapW = Math.max(240, Math.round((els.treemapWrap && els.treemapWrap.clientWidth) || 1000));
        const wrapH = Math.max(120, Math.round((els.treemapWrap && els.treemapWrap.clientHeight) || 200));
        els.treemapSvg.setAttribute('viewBox', '0 0 ' + wrapW + ' ' + wrapH);

        let rects = [];
        if (currentState && currentState.treemap) {
          if (selectedRegionName && currentState.treemap.byRegion && currentState.treemap.byRegion[selectedRegionName]) {
            rects = currentState.treemap.byRegion[selectedRegionName];
          } else {
            rects = currentState.treemap[treemapMode] || [];
          }
        }

        if (selectedModulePath && !rects.some(node => node.path === selectedModulePath)) selectedModulePath = '';
        if (rects.length === 0) {
          const t = document.createElementNS(svgNS, 'text');
          t.setAttribute('x', String(Math.round(wrapW / 2)));
          t.setAttribute('y', String(Math.round(wrapH / 2 + 5)));
          t.setAttribute('text-anchor', 'middle');
          t.setAttribute('fill', 'currentColor');
          t.setAttribute('opacity', '0.6');
          t.setAttribute('font-size', '13');
          t.textContent = selectedRegionName
            ? '存储区 ' + selectedRegionName + ' 暂无已占用模块'
            : '暂无模块 Treemap 数据';
          els.treemapSvg.appendChild(t);
          return;
        }

        const scaleX = wrapW / 1000;
        const scaleY = wrapH / 260;
        const defs = document.createElementNS(svgNS, 'defs');
        els.treemapSvg.appendChild(defs);

        rects.forEach((node, idx) => {
          const g = document.createElementNS(svgNS, 'g');
          const isSelected = selectedModulePath && selectedModulePath === node.path;
          const isDimmed = selectedModulePath && selectedModulePath !== node.path;
          g.setAttribute('class', 'tm-node' + (isDimmed ? ' dimmed' : ''));

          const pad = 1.5;
          const nx = node.x * scaleX;
          const ny = node.y * scaleY;
          const nw = node.width * scaleX;
          const nh = node.height * scaleY;
          const rx = nx + pad;
          const ry = ny + pad;
          const w = Math.max(1, nw - pad * 2);
          const h = Math.max(1, nh - pad * 2);

          const rect = document.createElementNS(svgNS, 'rect');
          rect.setAttribute('x', rx.toFixed(1));
          rect.setAttribute('y', ry.toFixed(1));
          rect.setAttribute('width', w.toFixed(1));
          rect.setAttribute('height', h.toFixed(1));
          rect.setAttribute('rx', '3');
          rect.setAttribute('fill', colorForModule(node.path, idx));
          rect.setAttribute('stroke', isSelected ? '#ffffff' : 'rgba(0,0,0,0.28)');
          rect.setAttribute('stroke-width', isSelected ? '2.5' : '1');
          g.appendChild(rect);

          if (w >= 54 && h >= 24) {
            const clipId = 'tm-clip-' + idx;
            const clip = document.createElementNS(svgNS, 'clipPath');
            clip.setAttribute('id', clipId);
            const clipRect = document.createElementNS(svgNS, 'rect');
            clipRect.setAttribute('x', (rx + 3).toFixed(1));
            clipRect.setAttribute('y', (ry + 2).toFixed(1));
            clipRect.setAttribute('width', Math.max(1, w - 6).toFixed(1));
            clipRect.setAttribute('height', Math.max(1, h - 4).toFixed(1));
            clip.appendChild(clipRect);
            defs.appendChild(clip);

            const txtGroup = document.createElementNS(svgNS, 'g');
            txtGroup.setAttribute('clip-path', 'url(#' + clipId + ')');

            const label = document.createElementNS(svgNS, 'text');
            label.setAttribute('x', (rx + 7).toFixed(1));
            label.setAttribute('y', (ry + 17).toFixed(1));
            label.setAttribute('fill', '#ffffff');
            label.setAttribute('font-size', '12');
            label.setAttribute('font-weight', '600');
            label.textContent = node.label;
            txtGroup.appendChild(label);

            if (h >= 40 && w >= 66) {
              const sub = document.createElementNS(svgNS, 'text');
              sub.setAttribute('x', (rx + 7).toFixed(1));
              sub.setAttribute('y', (ry + 33).toFixed(1));
              sub.setAttribute('fill', 'rgba(255,255,255,0.88)');
              sub.setAttribute('font-size', '11');
              sub.textContent = fmtBytes(node.value) + ' · ' + node.percent.toFixed(1) + '%';
              txtGroup.appendChild(sub);
            }
            g.appendChild(txtGroup);
          }

          g.addEventListener('mouseenter', (ev) => {
            els.tmTooltip.textContent =
              node.path +
              '  |  ' +
              fmtBytes(node.value) +
              ' (' +
              node.percent.toFixed(1) +
              '%)' +
              (node.deltaBytes ? '  Δ ' + fmtDelta(node.deltaBytes) : '');
            els.tmTooltip.style.display = 'block';
            els.tmTooltip.style.left = Math.max(8, Math.min(window.innerWidth - 350, ev.clientX + 12)) + 'px';
            els.tmTooltip.style.top = Math.max(8, Math.min(window.innerHeight - 60, ev.clientY + 12)) + 'px';
          });
          g.addEventListener('mousemove', (ev) => {
            els.tmTooltip.style.left = Math.max(8, Math.min(window.innerWidth - 350, ev.clientX + 12)) + 'px';
            els.tmTooltip.style.top = Math.max(8, Math.min(window.innerHeight - 60, ev.clientY + 12)) + 'px';
          });
          g.addEventListener('mouseleave', () => {
            els.tmTooltip.style.display = 'none';
          });
          g.addEventListener('click', (event) => {
            event.stopPropagation();
            selectedModulePath = selectedModulePath === node.path ? '' : node.path;
            renderTreemap();
            renderSymbolsTable();
          });

          els.treemapSvg.appendChild(g);
        });
      }

      if (typeof ResizeObserver === 'function' && els.treemapWrap) {
        let tmResizeRaf = 0;
        const ro = new ResizeObserver(() => {
          if (tmResizeRaf) cancelAnimationFrame(tmResizeRaf);
          tmResizeRaf = requestAnimationFrame(() => {
            tmResizeRaf = 0;
            if (currentState) renderTreemap();
          });
        });
        ro.observe(els.treemapWrap);
      } else {
        window.addEventListener('resize', () => {
          if (currentState) renderTreemap();
        });
      }

      function renderSymbolsTable() {
        const filterParts = [];
        if (selectedRegionName) filterParts.push('存储区: ' + selectedRegionName);
        if (selectedModulePath) filterParts.push('模块: ' + selectedModulePath);
        els.moduleFilterPill.classList.toggle('visible', filterParts.length > 0);
        els.moduleFilterText.textContent = filterParts.join(' · ');

        els.symbolsBody.textContent = '';
        const all = currentState && currentState.report ? currentState.report.symbols || [] : [];

        const scopeFiltered = all
          .filter((s) => (selectedRegionName ? s.regionName === selectedRegionName : s.region === treemapMode))
          .filter((s) => {
            if (!selectedModulePath) return true;
            return s.modulePath === selectedModulePath || s.modulePath.startsWith(selectedModulePath + '/');
          })
          .filter((s) => {
            if (!searchQuery) return true;
            return (
              s.name.toLowerCase().includes(searchQuery) ||
              s.section.toLowerCase().includes(searchQuery) ||
              s.modulePath.toLowerCase().includes(searchQuery) ||
              String(s.regionName || '').toLowerCase().includes(searchQuery)
            );
          });

        let funcCount = 0;
        let dataCount = 0;
        for (const s of scopeFiltered) {
          if (inferSymKind(s) === 'function') funcCount++;
          else dataCount++;
        }
        els.kindAllBtn.textContent = '全部 (' + scopeFiltered.length + ')';
        els.kindFuncBtn.textContent = '函数 (' + funcCount + ')';
        els.kindDataBtn.textContent = '数据 (' + dataCount + ')';

        const filtered = scopeFiltered
          .filter((s) => {
            if (symbolKindFilter === 'all') return true;
            return inferSymKind(s) === symbolKindFilter;
          })
          .sort((a, b) => {
            let cmp = 0;
            if (sortKey === 'sizeBytes') cmp = a.sizeBytes - b.sizeBytes;
            else if (sortKey === 'deltaBytes') cmp = (a.deltaBytes || 0) - (b.deltaBytes || 0);
            else cmp = String(a[sortKey] || '').localeCompare(String(b[sortKey] || ''));
            return sortAsc ? cmp : -cmp;
          });

        if (filtered.length === 0) {
          const tr = document.createElement('tr');
          const td = document.createElement('td');
          td.colSpan = 7;
          td.className = 'empty-state';
          td.textContent = selectedRegionName
            ? '存储区 ' + selectedRegionName + ' 下没有匹配的' + (symbolKindFilter === 'function' ? '函数' : symbolKindFilter === 'object' ? '数据' : '符号') + '记录'
            : '没有匹配的符号记录';
          tr.appendChild(td);
          els.symbolsBody.appendChild(tr);
          return;
        }

        for (const sym of filtered.slice(0, 250)) {
          const tr = document.createElement('tr');

          const tdName = document.createElement('td');
          if (sym.file) {
            const btn = document.createElement('button');
            btn.className = 'link-btn';
            btn.textContent = sym.name;
            btn.title = sym.file + (sym.line ? ':' + sym.line : '') + (sym.addressHex ? ' @ ' + sym.addressHex : '');
            btn.addEventListener('click', () => {
              vscode.postMessage({ type: 'openLocation', file: sym.file, line: sym.line });
            });
            tdName.appendChild(btn);
          } else {
            tdName.className = 'mono';
            tdName.textContent = sym.name;
            if (sym.addressHex) tdName.title = sym.addressHex;
          }

          const tdRole = document.createElement('td');
          const roleInfo = describeRole(sym);
          const roleSpan = document.createElement('span');
          roleSpan.className = 'role-tag ' + roleInfo.cls;
          roleSpan.textContent = roleInfo.text;
          tdRole.appendChild(roleSpan);

          const tdReg = document.createElement('td');
          const regBtn = document.createElement('button');
          regBtn.className = 'sec-tag';
          regBtn.style.border = 'none';
          regBtn.style.cursor = 'pointer';
          regBtn.textContent = sym.regionName || sym.region.toUpperCase();
          if (sym.regionName) {
            regBtn.title = '点击仅筛选存储区 ' + sym.regionName;
            regBtn.addEventListener('click', () => selectScope(sym.region, sym.regionName));
          }
          tdReg.appendChild(regBtn);

          const tdSec = document.createElement('td');
          const secSpan = document.createElement('span');
          secSpan.className = 'sec-tag';
          secSpan.textContent = sym.section;
          tdSec.appendChild(secSpan);

          const tdMod = document.createElement('td');
          tdMod.className = 'mono';
          tdMod.textContent = sym.modulePath;

          const tdSize = document.createElement('td');
          tdSize.className = 'mono';
          tdSize.textContent = fmtBytes(sym.sizeBytes);

          const tdDelta = document.createElement('td');
          const dVal = sym.deltaBytes || 0;
          const dPill = document.createElement('span');
          dPill.className = 'delta-pill ' + (dVal > 0 ? 'inc' : dVal < 0 ? 'dec' : 'flat');
          dPill.textContent = fmtDelta(dVal);
          tdDelta.appendChild(dPill);

          tr.appendChild(tdName);
          tr.appendChild(tdRole);
          tr.appendChild(tdReg);
          tr.appendChild(tdSec);
          tr.appendChild(tdMod);
          tr.appendChild(tdSize);
          tr.appendChild(tdDelta);
          els.symbolsBody.appendChild(tr);
        }
      }

      function renderStacksTable() {
        els.stacksBody.textContent = '';
        const list = (currentState && currentState.stacks ? currentState.stacks : []).filter((s) => {
          if (!searchQuery) return true;
          return (
            s.name.toLowerCase().includes(searchQuery) ||
            (s.note && s.note.toLowerCase().includes(searchQuery))
          );
        });

        const highRiskCount = list.filter((s) => s.highRisk).length;
        els.tabStacksBtn.textContent =
          highRiskCount > 0 ? '栈水位与静态栈风险 (⚠ ' + highRiskCount + ')' : '栈水位与静态栈风险';

        if (list.length === 0) {
          const tr = document.createElement('tr');
          const td = document.createElement('td');
          td.colSpan = 6;
          td.className = 'empty-state';
          td.textContent = '暂无线程栈或静态栈分析数据';
          tr.appendChild(td);
          els.stacksBody.appendChild(tr);
          return;
        }

        const sourceMap = {
          static: '静态分析',
          runtime: '运行水位',
          combined: '联合评估',
        };

        for (const item of list) {
          const tr = document.createElement('tr');
          if (item.highRisk) tr.className = 'stack-danger';

          const tdName = document.createElement('td');
          tdName.className = 'mono';
          tdName.textContent = item.name;

          const tdSrc = document.createElement('td');
          tdSrc.textContent = sourceMap[item.source] || item.source;

          const tdUsed = document.createElement('td');
          tdUsed.className = 'mono';
          const parts = [];
          if (typeof item.staticBytes === 'number') parts.push('静 ' + item.staticBytes + ' B');
          if (typeof item.runtimeHighWaterBytes === 'number') {
            parts.push('水 ' + item.runtimeHighWaterBytes + ' B');
          }
          tdUsed.textContent = parts.length > 0 ? parts.join(' / ') : item.usedBytes + ' B';

          const tdCap = document.createElement('td');
          tdCap.className = 'mono';
          tdCap.textContent = item.stackSizeBytes + ' B';

          const tdPct = document.createElement('td');
          const rb = document.createElement('span');
          rb.className = 'risk-badge ' + (item.highRisk ? 'high' : 'ok');
          rb.textContent = item.percent.toFixed(1) + '%' + (item.highRisk ? ' ⚠ 高风险' : ' 安全');
          tdPct.appendChild(rb);

          const tdNote = document.createElement('td');
          tdNote.textContent = item.note || (item.highRisk ? '建议扩容 CONFIG_MAIN_STACK_SIZE / 线程栈' : '—');

          tr.appendChild(tdName);
          tr.appendChild(tdSrc);
          tr.appendChild(tdUsed);
          tr.appendChild(tdCap);
          tr.appendChild(tdPct);
          tr.appendChild(tdNote);
          els.stacksBody.appendChild(tr);
        }
      }

      window.addEventListener('message', (event) => {
        const msg = event.data;
        if (!msg || msg.type !== 'state' || !msg.state) return;
        currentState = msg.state;

        els.reanalyzeBtn.disabled = Boolean(currentState.analyzing);
        els.reanalyzeBtn.textContent = currentState.analyzing ? '分析中...' : '重新分析';

        if (currentState.report) {
          const r = currentState.report;
          els.targetBadge.textContent =
            (r.app || 'app') + ' · ' + (r.boardDisplayName || r.board || r.architecture?.socName || '—');
          if (selectedRegionName && !(r.regions || []).some((reg) => reg.name === selectedRegionName)) {
            selectedRegionName = '';
          }
        } else {
          els.targetBadge.textContent = '等待分析';
        }

        if (currentState.notice && currentState.notice.text) {
          els.noticeBar.className = 'notice visible ' + (currentState.notice.level || 'info');
          els.noticeBar.textContent = currentState.notice.text;
        } else {
          els.noticeBar.className = 'notice';
          els.noticeBar.textContent = '';
        }

        renderArchBanner();
        renderRegions();
        renderScopeButtons();
        renderTreemap();
        renderSymbolsTable();
        renderStacksTable();
        syncKindButtons();
        syncTabs();
      });

      vscode.postMessage({ type: 'ready' });
    })();
  </script>
</body>
</html>`;
  }
}
