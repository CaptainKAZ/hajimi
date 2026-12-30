// SPDX-License-Identifier: Apache-2.0
import type { MemoryRegionSpec } from './build-analyzer.ts';
import type { ZephyrMemoryContext } from './zephyr-memory.ts';
import { profiles } from './soc-memory.generated.ts';

interface Route {
  readonly parent: string;
  readonly label: string;
  readonly connection: 'TCM' | 'D-Bus' | 'Flash' | 'AXI' | 'AHB';
  readonly domain?: string;
}
interface Profile {
  readonly references: readonly { readonly title: string; readonly url: string }[];
  readonly cpu: string;
  readonly routes: Readonly<Record<string, Route>>;
  readonly memory: Readonly<Record<string, {base: number; sizeKiB: number; via: string; kind?: 'ram' | 'flash'}>>;
  readonly shared?: readonly {sizeKiB: number; between: readonly string[]}[];
}
export interface RegionHierarchyInfo {
  readonly connection: Route['connection'] | 'unknown';
  readonly domain?: string;
  readonly source?: string;
  readonly physicalName?: string;
  readonly via?: string;
}
export interface ArchitectureOverview {
  readonly socName?: string;
  readonly cpuCore?: string;
  readonly referenceSource: string;
  readonly references?: Profile['references'];
  readonly routes?: Profile['routes'];
  readonly notice?: string;
}

function profileFor(ctx?: ZephyrMemoryContext): Profile | undefined {
  const key = ctx?.configuredSoc?.toLowerCase();
  return key && Object.hasOwn(profiles, key) ? profiles[key as keyof typeof profiles] : undefined;
}

function banks(profile: Profile) {
  return Object.entries(profile.memory).map(([name, b]) => {
    const extra = profile.shared?.find(pool => pool.between.includes(name))?.sizeKiB ?? 0;
    return { name, ...b, end: b.base + (b.sizeKiB + extra) * 1024, kind: b.kind ?? 'ram' };
  });
}

// The descriptor limits possible ranges. Only the linked device tree contributes capacity.
function exceedsSharedPool(profile: Profile, regions: readonly MemoryRegionSpec[]) {
  return profile.shared?.some(pool => {
    const consumed = pool.between.reduce((sum, key) => {
      const bank = profile.memory[key];
      const fixedEnd = bank.base + bank.sizeKiB * 1024;
      const maxEnd = fixedEnd + pool.sizeKiB * 1024;
      const end = Math.max(fixedEnd, ...regions.filter(r => r.base >= bank.base && r.base < maxEnd)
        .map(r => r.base + r.sizeBytes));
      return sum + end - fixedEnd;
    }, 0);
    return consumed > pool.sizeKiB * 1024;
  });
}

export function resolveArchitectureOverview(ctx?: ZephyrMemoryContext, regions: readonly MemoryRegionSpec[] = ctx?.regions ?? []): ArchitectureOverview {
  const profile = profileFor(ctx);
  const basic = { socName: ctx?.soc, cpuCore: ctx?.cpuCore, referenceSource: 'Zephyr DTS / Kconfig' };
  if (!profile) return { ...basic, notice: ctx?.configuredSoc
    ? '当前 SoC 尚未适配存储架构，请添加 ' + ctx.configuredSoc + '.yaml'
    : '缺少 CONFIG_SOC，无法匹配存储架构' };
  if (exceedsSharedPool(profile, regions)) {
    return { ...basic, notice: '构建配置超出共享内存容量，仅显示设备树分区' };
  }
  return { ...basic, cpuCore: profile.cpu, routes: profile.routes, references: profile.references };
}

export function physicalRegions(regions: readonly MemoryRegionSpec[], ctx?: ZephyrMemoryContext): readonly MemoryRegionSpec[] {
  const profile = profileFor(ctx);
  if (!profile || exceedsSharedPool(profile, regions)) return regions;
  const ranges = banks(profile);
  const names = new Set(regions.map(r => r.name));
  return regions.flatMap(r => {
    const end = r.base + r.sizeBytes;
    const hits = ranges.filter(b => b.kind === r.kind && b.base < end && b.end > r.base);
    if (hits.length < 2) return [r];
    const parts = hits.map(b => {
      const base = Math.max(r.base, b.base);
      const name = names.has(b.name) ? b.name + '@' + base.toString(16) : b.name;
      names.add(name);
      return { ...r, name, base, sizeBytes: Math.min(end, b.end) - base };
    });
    return parts.reduce((sum, p) => sum + p.sizeBytes, 0) === r.sizeBytes ? parts : [r];
  });
}

export function resolveRegionHierarchy(region: MemoryRegionSpec, ctx?: ZephyrMemoryContext): RegionHierarchyInfo {
  const profile = profileFor(ctx);
  if (!profile) return { connection: 'unknown' };
  const bank = banks(profile).find(b => b.kind === region.kind && b.base <= region.base && region.base + region.sizeBytes <= b.end);
  if (!bank) return { connection: 'unknown' };
  const route = profile.routes[bank.via];
  return { connection: route.connection, domain: route.domain, physicalName: bank.name, via: bank.via, source: profile.references.map(ref => ref.title).join(' · ') };
}
