// SPDX-License-Identifier: Apache-2.0
import type { MemoryRegionSpec } from './build-analyzer.ts';
import type { ZephyrMemoryContext } from './zephyr-memory.ts';

export interface RegionHierarchyInfo {
  readonly connection: 'TCM' | 'AXI' | 'AHB' | 'unknown';
  readonly domain?: string;
  readonly source?: string;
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
  const hint = ctx?.connections?.get(region.base);
  const tcm = region.dtsMeta?.compatible?.find(c => c === 'arm,itcm' || c === 'arm,dtcm');
  if (tcm) return { connection: 'TCM', domain: hint?.connection === 'TCM' ? hint.domain : undefined, source: tcm };
  return hint ?? { connection: 'unknown' };
}
