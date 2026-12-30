// SPDX-License-Identifier: Apache-2.0
import type { MemoryRegionSpec } from './build-analyzer.ts';
import type { ZephyrMemoryContext } from './zephyr-memory.ts';

export interface RegionHierarchyInfo {
  readonly connection: 'TCM' | 'AXI' | 'AHB' | 'unknown';
  readonly domain?: string;
  readonly source?: string;
  readonly physicalName?: string;
  readonly banks?: ReadonlyArray<{ name: string; base: number }>;
}

export interface ArchitectureOverview {
  readonly socName?: string;
  readonly cpuCore?: string;
  readonly referenceSource: string;
}

// Match only explicit device definitions. A domain does not imply a bus,
// DMA access, cache policy, latency, or a particular set of bridges.
export function cmsisMemoryConnections(header: string): Map<number, RegionHierarchyInfo> {
  const result = new Map<number, RegionHierarchyInfo>();
  const conflicts = new Set<number>();
  const lines = header.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, '');
  const banks = new Map<string, number>();
  const bankDefinition = /^[ \t]*#[ \t]*define[ \t]+(SRAM\d+)_BASE[ \t]+\(?[ \t]*(0x[\da-fA-F]+)[ULul]*[ \t]*\)?[ \t]*$/gm;
  for (const [, name, address] of lines.matchAll(bankDefinition)) {
    const base = Number(address);
    if (banks.has(name) && banks.get(name) !== base) {
      conflicts.add(banks.get(name)!);
      conflicts.add(base);
    }
    if (result.has(base) && result.get(base)?.physicalName !== name) conflicts.add(base);
    banks.set(name, base);
    result.set(base, { connection: 'unknown', physicalName: name, source: name + '_BASE' });
  }
  const definition = /^[ \t]*#[ \t]*define[ \t]+((D\d+)_(AXISRAM|AHBSRAM|ITCMRAM|DTCMRAM|SRAM|BKPSRAM)\d*_BASE)[ \t]+\(?[ \t]*(0x[\da-fA-F]+)[ULul]*[ \t]*\)?[ \t]*$/gm;
  for (const [, source, domain, type, address] of lines.matchAll(definition)) {
    const base = Number(address);
    const connection = type.startsWith('AXI') ? 'AXI' : type.startsWith('AHB') ? 'AHB' :
      type.endsWith('TCMRAM') ? 'TCM' : 'unknown';
    const previous = result.get(base);
    if (previous && (previous.domain !== domain || previous.connection !== connection)) conflicts.add(base);
    result.set(base, { connection, domain, source });
  }
  for (const base of conflicts) result.delete(base);
  return result;
}

export function resolveArchitectureOverview(ctx?: ZephyrMemoryContext): ArchitectureOverview {
  return { socName: ctx?.soc, cpuCore: ctx?.cpuCore, referenceSource: 'Zephyr DTS / Kconfig' };
}

export function resolveRegionHierarchy(region: MemoryRegionSpec, ctx?: ZephyrMemoryContext): RegionHierarchyInfo {
  if (region.dtsMeta?.compatible?.includes('st,stm32-ccm')) {
    return { connection: 'unknown', physicalName: 'CCM', source: 'st,stm32-ccm' };
  }
  const hint = ctx?.connections?.get(region.base);
  const tcm = region.dtsMeta?.compatible?.find(c => c === 'arm,itcm' || c === 'arm,dtcm');
  if (tcm) return { connection: 'TCM', domain: hint?.connection === 'TCM' ? hint.domain : undefined, source: tcm };
  // Some headers omit later banks (e.g. F427 SRAM3). A base proves
  // a start address, not the size of the bank up to the next known base.
  if (region.kind === 'ram' && hint?.physicalName && ctx?.connections) {
    const end = region.base + region.sizeBytes;
    const starts = [...ctx.connections].filter(([base, h]) =>
      h.physicalName && base >= region.base && base < end).sort(([a], [b]) => a - b);
    if (starts.length > 1) {
      return {
        connection: hint.connection,
        source: starts.map(([, h]) => h.source).join(' / '),
        banks: starts.map(([base, h]) => ({ base, name: h.physicalName! })),
      };
    }
  }
  return hint ?? { connection: 'unknown' };
}
