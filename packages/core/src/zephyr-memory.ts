// SPDX-License-Identifier: Apache-2.0
import { parseDeviceTree, type DtsNode } from './dts-pinout-analyzer.ts';
import type { MemoryRegionSpec } from './build-analyzer.ts';
import { inferMcuFromDtsText } from './stm32-packages.ts';

export interface MemoryRegionDtsMeta {
  readonly nodeName?: string;
  readonly fullPath?: string;
  readonly labels?: readonly string[];
  readonly compatible?: readonly string[];
  readonly chosenRoles?: readonly string[];
  readonly memoryAttrRaw?: string;
  readonly nonCacheable?: boolean;
  readonly clockBus?: string;
}

export interface ZephyrMemoryContext {
  readonly regions: MemoryRegionSpec[];
  readonly soc?: string;
  readonly socSeries?: string;
  readonly vendor?: string;
  readonly mcuPart?: string;
  readonly compatibles: readonly string[];
  readonly cpuCore?: string;
  readonly cpuClockHz?: number;
  readonly busClockHz?: number;
  readonly icacheEnabled?: boolean;
  readonly dcacheEnabled?: boolean;
  readonly dcacheLineBytes?: number;
  readonly mpuEnabled?: boolean;
}

/** 解析 DTS 数值或常量宏表达式（支持十六进制、十进制、DT_SIZE_K/M、DT_FREQ_M/K 与简单四则括号表达式） */
export function evalDtsNumericToken(token: string | undefined): number {
  if (!token) return NaN;
  const trimmed = token.trim();
  if (!trimmed) return NaN;

  const direct = Number(trimmed);
  if (Number.isFinite(direct)) return direct;

  const expanded = trimmed
    .replace(/\bDT_SIZE_K\s*\(\s*([^)]+)\s*\)/g, '(($1) * 1024)')
    .replace(/\bDT_SIZE_M\s*\(\s*([^)]+)\s*\)/g, '(($1) * 1048576)')
    .replace(/\bDT_FREQ_M\s*\(\s*([^)]+)\s*\)/g, '(($1) * 1000000)')
    .replace(/\bDT_FREQ_K\s*\(\s*([^)]+)\s*\)/g, '(($1) * 1000)')
    .replace(/\b(0x[0-9a-fA-F]+|\d+)[uUlL]+\b/g, '$1');

  // 仅允许安全算术字符参与求值，杜绝任意代码执行
  if (!/^[0-9a-fA-FxX+\-*/%()<>\s|&~]+$/.test(expanded)) {
    return NaN;
  }
  try {
    const val = Function(`"use strict"; return (${expanded});`)() as unknown;
    return typeof val === 'number' && Number.isFinite(val) ? val : NaN;
  } catch {
    return NaN;
  }
}

function readKconfigString(config: string, key: string): string | undefined {
  const m = config.match(new RegExp(`^CONFIG_${key}="([^"]*)"`, 'm'));
  return m?.[1]?.trim() || undefined;
}

function readKconfigNumber(config: string, key: string): number {
  const raw = config.match(new RegExp(`^CONFIG_${key}=(\\S+)`, 'm'))?.[1];
  return raw ? evalDtsNumericToken(raw) : NaN;
}

function readKconfigBool(config: string, key: string): boolean | undefined {
  if (new RegExp(`^CONFIG_${key}=y\\s*$`, 'm').test(config)) return true;
  if (new RegExp(`^# CONFIG_${key} is not set\\b|^CONFIG_${key}=n\\s*$`, 'm').test(config)) return false;
  return undefined;
}

function formatCpuCoreLabel(rawCompat: string | undefined, config: string): string | undefined {
  const lower = (rawCompat ?? '').toLowerCase();
  if (lower.includes('cortex-m85')) return 'Arm Cortex-M85';
  if (lower.includes('cortex-m55')) return 'Arm Cortex-M55';
  if (lower.includes('cortex-m33')) return 'Arm Cortex-M33';
  if (lower.includes('cortex-m23')) return 'Arm Cortex-M23';
  if (lower.includes('cortex-m7')) return 'Arm Cortex-M7';
  if (lower.includes('cortex-m4f')) return 'Arm Cortex-M4F';
  if (lower.includes('cortex-m4')) return 'Arm Cortex-M4';
  if (lower.includes('cortex-m3')) return 'Arm Cortex-M3';
  if (lower.includes('cortex-m0+') || lower.includes('cortex-m0plus')) return 'Arm Cortex-M0+';
  if (lower.includes('cortex-m0')) return 'Arm Cortex-M0';
  if (rawCompat) return rawCompat;

  if (/^CONFIG_CPU_CORTEX_M55=y$/m.test(config)) return 'Arm Cortex-M55';
  if (/^CONFIG_CPU_CORTEX_M33=y$/m.test(config)) return 'Arm Cortex-M33';
  if (/^CONFIG_CPU_CORTEX_M23=y$/m.test(config)) return 'Arm Cortex-M23';
  if (/^CONFIG_CPU_CORTEX_M7=y$/m.test(config)) return 'Arm Cortex-M7';
  if (/^CONFIG_CPU_CORTEX_M4=y$/m.test(config)) {
    return /^CONFIG_FPU=y$/m.test(config) ? 'Arm Cortex-M4F' : 'Arm Cortex-M4';
  }
  if (/^CONFIG_CPU_CORTEX_M3=y$/m.test(config)) return 'Arm Cortex-M3';
  if (/^CONFIG_CPU_CORTEX_M0PLUS=y$/m.test(config)) return 'Arm Cortex-M0+';
  if (/^CONFIG_CPU_CORTEX_M0=y$/m.test(config)) return 'Arm Cortex-M0';
  return undefined;
}

function extractClockBusName(node: DtsNode): string | undefined {
  const raw = node.properties.get('clocks')?.rawValue ?? '';
  if (!raw) return undefined;
  const m1 = raw.match(/\bSTM32_CLOCK\s*\(\s*([A-Z0-9_]+)\s*,/i);
  if (m1) return m1[1].toUpperCase();
  const m2 = raw.match(/\bSTM32_CLOCK_BUS_([A-Z0-9_]+)\b/i);
  if (m2) return m2[1].toUpperCase();
  const m3 = raw.match(/\b(AXI|AHB\d*|APB\d*(?:_\d+)?)\b/i);
  if (m3) return m3[1].toUpperCase();
  return undefined;
}

function isNonCacheableAttr(rawAttr: string | undefined): boolean {
  if (!rawAttr) return false;
  if (/NOCACHE|NON_CACHEABLE|EXTMEM|PPB|DEVICE|STRONGLY_ORDERED/i.test(rawAttr)) {
    return true;
  }
  // Zephyr <zephyr/dt-bindings/memory-attr/memory-attr-arm.h>:
  // ATTR_MPU_RAM_NOCACHE / ATTR_MPU_EXTMEM 展开后的常见位掩码校验（若未带可缓存标志）
  return false;
}

function readNodeCellNumber(node: DtsNode, propName: string): number {
  const cell = node.properties.get(propName)?.cellGroups[0]?.[0];
  return evalDtsNumericToken(cell);
}

/**
 * 解析 Zephyr 构建设备树（含板级与应用 overlay）及 `.config` 中的存储区与静态硬件上下文。
 * 仅收录 32 位线性地址空间中已启用的实际存储区。
 */
export function parseZephyrMemoryContext(dts: string, config = ''): ZephyrMemoryContext {
  const regions: MemoryRegionSpec[] = [];
  const compatibles: string[] = [];
  let cpuCompat: string | undefined;
  let dtsDcacheLine: number | undefined;
  let rccClockHz: number | undefined;
  let rccBusDiv = 1;
  let rccCoreDiv = 1;

  const add = (
    name: string,
    base: number,
    sizeBytes: number,
    kind: 'flash' | 'ram',
    dtsMeta?: MemoryRegionDtsMeta
  ) => {
    if (
      !Number.isSafeInteger(base) ||
      !Number.isSafeInteger(sizeBytes) ||
      base < 0 ||
      sizeBytes <= 0 ||
      base + sizeBytes > 2 ** 32
    ) {
      return;
    }
    if (regions.some((r) => r.base < base + sizeBytes && base < r.base + r.sizeBytes)) return;
    if (regions.some((r) => r.name === name)) name += '@' + base.toString(16);
    const spec: MemoryRegionSpec = dtsMeta
      ? { name, base, sizeBytes, kind, dtsMeta }
      : { name, base, sizeBytes, kind };
    regions.push(spec);
  };

  if (dts && dts.trim()) {
    const parsed = parseDeviceTree(dts);
    const root = parsed.root;

    for (const c of root.properties.get('compatible')?.strings ?? []) {
      if (!compatibles.includes(c)) compatibles.push(c);
    }
    const socNode = root.children.find((c) => c.name === 'soc');
    for (const c of socNode?.properties.get('compatible')?.strings ?? []) {
      if (c !== 'simple-bus' && !compatibles.includes(c)) compatibles.push(c);
    }

    // 收集 /chosen 中指向各存储节点的角色映射（如 zephyr,dtcm = &ccm0 / &dtcm）
    const chosenByNode = new Map<DtsNode, string[]>();
    const chosenNode = root.children.find((c) => c.name === 'chosen');
    if (chosenNode) {
      for (const [propName, prop] of chosenNode.properties.entries()) {
        if (!propName.startsWith('zephyr,')) continue;
        let target: DtsNode | undefined;
        if (prop.phandles.length > 0) {
          target = parsed.labelToNode.get(prop.phandles[0]);
        } else if (prop.strings.length > 0 && prop.strings[0].startsWith('/')) {
          const targetPath = prop.strings[0];
          const findByPath = (n: DtsNode): DtsNode | undefined => {
            if (n.fullPath === targetPath) return n;
            for (const ch of n.children) {
              const hit = findByPath(ch);
              if (hit) return hit;
            }
            return undefined;
          };
          target = findByPath(root);
        }
        if (target) {
          const list = chosenByNode.get(target) ?? [];
          if (!list.includes(propName)) list.push(propName);
          chosenByNode.set(target, list);
        }
      }
    }

    const visit = (node: DtsNode) => {
      const props = node.properties;

      // 提取 CPU 内核型号与 Cache 行长（即使无 status 属性也有效）
      if (node.name === 'cpu') {
        const cList = props.get('compatible')?.strings ?? [];
        if (!cpuCompat && cList.length > 0) {
          cpuCompat = cList[0];
        }
        const lineSz = readNodeCellNumber(node, 'd-cache-line-size');
        if (Number.isFinite(lineSz) && lineSz > 0) {
          dtsDcacheLine = lineSz;
        }
      }

      // 提取 RCC 主频与总线分频（如 STM32H7 d1cpre / hpre，STM32F4 ahb-prescaler）
      if (node.name === 'rcc' || node.labels.includes('rcc')) {
        const freq = readNodeCellNumber(node, 'clock-frequency');
        if (Number.isFinite(freq) && freq > 0) {
          rccClockHz = freq;
        }
        const d1cpre = readNodeCellNumber(node, 'd1cpre');
        if (Number.isFinite(d1cpre) && d1cpre >= 1) rccCoreDiv = d1cpre;
        const hpre = readNodeCellNumber(node, 'hpre');
        const ahbPre = readNodeCellNumber(node, 'ahb-prescaler');
        const busDiv = Number.isFinite(hpre) && hpre >= 1 ? hpre : Number.isFinite(ahbPre) && ahbPre >= 1 ? ahbPre : 1;
        if (busDiv >= 1) rccBusDiv = busDiv;
      }

      if (props.get('status')?.strings.some((s) => s !== 'okay' && s !== 'ok')) return;

      const compatible = props.get('compatible')?.strings ?? [];
      const regionPropName = props.get('zephyr,memory-region')?.strings[0];
      const chosenRoles = chosenByNode.get(node);
      const flash =
        compatible.includes('soc-nv-flash') ||
        Boolean(chosenRoles?.includes('zephyr,flash'));
      // A bare zephyr,memory-region may be a controller aperture (e.g. EXTMEM).
      // Do not count the entire mapping as installed RAM.
      const ram =
        compatible.some(
          (c) =>
            c === 'mmio-sram' ||
            c === 'arm,itcm' ||
            c === 'arm,dtcm' ||
            c === 'st,stm32-ccm' ||
            c === 'zephyr,sdram' ||
            c.endsWith('-sram') ||
            c.endsWith(',sram') ||
            c.endsWith('-ccm') ||
            c.endsWith('-sdram')
        ) ||
        Boolean(
          chosenRoles?.some((r) =>
            ['zephyr,sram', 'zephyr,dtcm', 'zephyr,itcm', 'zephyr,ccm'].includes(r)
          )
        );

      const cells = props.get('reg')?.cellGroups[0];
      if ((ram || flash) && cells?.length === 2) {
        const base = evalDtsNumericToken(cells[0]);
        const sizeBytes = evalDtsNumericToken(cells[1]);
        const rawAttr = props.get('zephyr,memory-attr')?.rawValue;
        const clockBus = extractClockBusName(node);
        const defaultName = flash
          ? 'FLASH'
          : chosenRoles?.includes('zephyr,itcm')
            ? 'ITCM'
            : chosenRoles?.includes('zephyr,dtcm') && compatible.includes('st,stm32-ccm')
              ? 'CCM'
              : node.labels[0] || node.name;
        const meta: MemoryRegionDtsMeta = {
          nodeName: node.name,
          fullPath: node.fullPath,
          labels: node.labels.length > 0 ? [...node.labels] : undefined,
          compatible: compatible.length > 0 ? [...compatible] : undefined,
          chosenRoles: chosenRoles && chosenRoles.length > 0 ? [...chosenRoles] : undefined,
          memoryAttrRaw: rawAttr || undefined,
          nonCacheable: isNonCacheableAttr(rawAttr) || undefined,
          clockBus,
        };
        add(regionPropName || defaultName, base, sizeBytes, flash ? 'flash' : 'ram', meta);
      }
      node.children.forEach(visit);
    };
    visit(root);
  }

  add(
    'FLASH',
    readKconfigNumber(config, 'FLASH_BASE_ADDRESS'),
    readKconfigNumber(config, 'FLASH_SIZE') * 1024,
    'flash'
  );
  add(
    'RAM',
    readKconfigNumber(config, 'SRAM_BASE_ADDRESS'),
    readKconfigNumber(config, 'SRAM_SIZE') * 1024,
    'ram'
  );
  regions.sort((a, b) => a.base - b.base);

  // 汇总 SoC / Vendor / Series
  const kconfigSoc = readKconfigString(config, 'SOC');
  const kconfigSeries = readKconfigString(config, 'SOC_SERIES');
  const mcuPart = dts ? inferMcuFromDtsText(dts) : undefined;

  let vendor: string | undefined;
  let dtsSoc: string | undefined;
  let dtsSeries: string | undefined;
  for (const c of compatibles) {
    const comma = c.indexOf(',');
    if (comma <= 0) continue;
    const v = c.slice(0, comma).toLowerCase();
    const rest = c.slice(comma + 1).toLowerCase();
    if (!vendor && ['st', 'nordic', 'nxp', 'raspberrypi', 'espressif', 'atmel', 'renesas', 'gd', 'ti', 'infineon'].includes(v)) {
      vendor = v;
    }
    if (v === 'st' && rest.startsWith('stm32')) {
      if (/\d{3,4}/.test(rest) && !dtsSoc) dtsSoc = rest;
      else if (!dtsSeries) dtsSeries = rest;
    } else if (!dtsSoc && vendor === v) {
      dtsSoc = rest;
    }
  }
  if (!vendor && (kconfigSoc?.toLowerCase().startsWith('stm32') || mcuPart?.startsWith('STM32'))) {
    vendor = 'st';
  }

  const soc = kconfigSoc || dtsSoc || mcuPart?.toLowerCase();
  const socSeries =
    kconfigSeries ||
    dtsSeries ||
    (soc?.match(/^(stm32(?:h7rs|[a-z]\d))/i)?.[1]?.toLowerCase());

  const kconfigSysClk = readKconfigNumber(config, 'SYS_CLOCK_HW_CYCLES_PER_SEC');
  const cpuClockHz =
    rccClockHz !== undefined
      ? Math.round(rccClockHz / Math.max(1, rccCoreDiv))
      : Number.isFinite(kconfigSysClk) && kconfigSysClk > 0
        ? kconfigSysClk
        : undefined;
  const busClockHz =
    cpuClockHz !== undefined ? Math.round(cpuClockHz / Math.max(1, rccBusDiv)) : undefined;

  const kconfigDcacheLine = readKconfigNumber(config, 'DCACHE_LINE_SIZE');
  const dcacheLineBytes =
    Number.isFinite(kconfigDcacheLine) && kconfigDcacheLine > 0
      ? kconfigDcacheLine
      : dtsDcacheLine;

  return {
    regions,
    soc,
    socSeries,
    vendor,
    mcuPart,
    compatibles,
    cpuCore: formatCpuCoreLabel(cpuCompat, config),
    cpuClockHz,
    busClockHz,
    icacheEnabled: readKconfigBool(config, 'ICACHE'),
    dcacheEnabled: readKconfigBool(config, 'DCACHE'),
    dcacheLineBytes,
    mpuEnabled: readKconfigBool(config, 'ARM_MPU'),
  };
}

// Use the resolved Zephyr tree (including board and application overlays).
// Only directly addressed 32-bit regions are supported by the ELF32 analyzer.
export function zephyrMemoryRegions(dts: string, config = ''): MemoryRegionSpec[] {
  return parseZephyrMemoryContext(dts, config).regions;
}
