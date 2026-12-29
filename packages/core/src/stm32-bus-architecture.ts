// SPDX-License-Identifier: Apache-2.0
/**
 * 基于 ST 官方各系列 Reference Manual (RM)《System and Memory Overview / BusMatrix 架构图》
 * 的静态存储层级、CPU 端口/总线连接与 DMA 可达性拓扑合成引擎（支持全系列 STM32，非 STM32 自动回退通用 Zephyr DTS 推导）。
 */

import type { MemoryRegionSpec } from './build-analyzer.ts';
import type { ZephyrMemoryContext } from './zephyr-memory.ts';

export type MemoryTierLevel = 0 | 1 | 2 | 3;

export type DmaReachabilityKind = 'full' | 'restricted' | 'none';

export type RegionCachePolicy = 'bypass' | 'cached' | 'nocache-mpu' | 'art-accel' | 'uncached';

export interface RegionHierarchyInfo {
  /** 离 CPU 距离层级：0=核内/核心直连紧耦合, 1=主高速系统总线, 2=跨桥外设/低功耗备份域, 3=片外扩展存储 */
  readonly tier: MemoryTierLevel;
  /** 层级简短标题 */
  readonly tierLabel: string;
  /** CPU 访问端口（如 "仅 CPU D-Bus" / "ITCM 64-bit" / "DTCM 2×32-bit" / "I-Code + D-Code" / "CPU S-Bus" / "AXIM 64-bit"） */
  readonly corePort: string;
  /** 挂载总线与桥接路径（如 "核心直连（不入总线矩阵）" / "D1 64-bit AXI 矩阵" / "D1 AXI → AXI-AHB 桥 → D2 AHB2"） */
  readonly busName: string;
  /** 所属电源/总线域（如 "Core" / "D1" / "D2" / "D3 (SRD)" / "VBAT" / "External"） */
  readonly domain?: string;
  /** 速度与等待特性摘要 */
  readonly speedSummary: string;
  /** 访问权限："RW"（仅数据，不可取指）| "RX"（代码/常量）| "RWX"（可读写可执行） */
  readonly accessPerm: 'RW' | 'RX' | 'RWX';
  /** 是否允许 CPU 取指执行（例如 STM32F4 CCM 为 false） */
  readonly executable: boolean;
  /** 是否仅连接在 CPU 数据总线（例如 STM32F4 CCM 仅连 D-Bus，既不能取指也不接入 AHB 矩阵） */
  readonly dBusOnly: boolean;
  /** 缓存/加速路径策略 */
  readonly cachePolicy: RegionCachePolicy;
  /** 缓存/加速可读说明 */
  readonly cacheLabel: string;
  /** DMA 可达性等级 */
  readonly dmaReachability: DmaReachabilityKind;
  /** 可达该存储区的 DMA 主控列表 */
  readonly dmaControllers: readonly string[];
  /** 常规外设通用 DMA（如 DMA1/DMA2/GPDMA）是否可直接访问 */
  readonly generalPeripheralDmaAccessible: boolean;
  /** DMA 可达性直观文案 */
  readonly dmaLabel: string;
  /** 架构细节说明 */
  readonly note?: string;
}

export interface ArchitectureOverview {
  readonly socName?: string;
  readonly familyName: string;
  /** 拓扑依据出处，如 "ST RM0090 BusMatrix (STM32F4)" / "ST RM0468 BusMatrix (STM32H72x/73x)" */
  readonly referenceSource: string;
  readonly cpuCore: string;
  readonly corePorts: readonly string[];
  readonly cpuClockHz?: number;
  readonly busClockHz?: number;
  readonly cacheSummary: string;
  readonly dmaTopologySummary?: string;
}

export const TIER_LABELS: Record<MemoryTierLevel, string> = {
  0: 'L0 核内 / 核心直连（0-Wait 最快）',
  1: 'L1 主高速系统总线',
  2: 'L2 跨桥外设域 / 低功耗备份域',
  3: 'L3 片外扩展存储',
};

function fmtMhz(hz: number | undefined): string | undefined {
  if (!hz || !Number.isFinite(hz) || hz <= 0) return undefined;
  const mhz = hz / 1_000_000;
  return Number.isInteger(mhz) ? `${mhz} MHz` : `${mhz.toFixed(1)} MHz`;
}

type Stm32FamilyId =
  | 'stm32h7_23'
  | 'stm32h7_45'
  | 'stm32h7_ab'
  | 'stm32h7rs'
  | 'stm32n6'
  | 'stm32f7'
  | 'stm32f4'
  | 'stm32f3'
  | 'stm32g4'
  | 'stm32u5'
  | 'stm32h5'
  | 'stm32l5'
  | 'stm32l4_wb_wl'
  | 'stm32f2'
  | 'stm32g0_c0_u0'
  | 'stm32f0_f1_l0_l1';

function detectStm32Family(ctx?: ZephyrMemoryContext, boardHint?: string): Stm32FamilyId | undefined {
  const tokens = [
    ctx?.soc ?? '',
    ctx?.socSeries ?? '',
    ctx?.mcuPart ?? '',
    ...(ctx?.compatibles ?? []),
  ]
    .join(' ')
    .toLowerCase();

  const matchIn = (src: string): Stm32FamilyId | undefined => {
    if (/stm32n6/.test(src)) return 'stm32n6';
    if (/stm32h7[rs]/.test(src)) return 'stm32h7rs';
    if (/stm32h7[23]/.test(src)) return 'stm32h7_23';
    if (/stm32h7[ab]/.test(src)) return 'stm32h7_ab';
    if (/stm32h7/.test(src)) return 'stm32h7_45';
    if (/stm32f7/.test(src)) return 'stm32f7';
    if (/stm32f4/.test(src)) return 'stm32f4';
    if (/stm32f3/.test(src)) return 'stm32f3';
    if (/stm32g4/.test(src)) return 'stm32g4';
    if (/stm32u5|stm32wba/.test(src)) return 'stm32u5';
    if (/stm32h5/.test(src)) return 'stm32h5';
    if (/stm32l5/.test(src)) return 'stm32l5';
    if (/stm32(?:l4|wb|wl)/.test(src)) return 'stm32l4_wb_wl';
    if (/stm32f2/.test(src)) return 'stm32f2';
    if (/stm32[gcu]0/.test(src)) return 'stm32g0_c0_u0';
    if (/stm32[fl][01]/.test(src)) return 'stm32f0_f1_l0_l1';
    return undefined;
  };

  const fromDts = matchIn(tokens);
  if (fromDts) return fromDts;

  // 离线无 DTS/Kconfig 时的板卡名兜底（如旧版故障现场或纯 ELF 分析）
  const hint = (boardHint ?? '').toLowerCase();
  if (hint.includes('mc02') || hint.includes('h723')) return 'stm32h7_23';
  if (hint.includes('board_a') || hint.includes('board_c') || hint.includes('f407') || hint.includes('f427')) {
    return 'stm32f4';
  }
  return matchIn(hint);
}

function resolveCacheStateForL1Ram(
  ctx: ZephyrMemoryContext | undefined,
  region: MemoryRegionSpec,
  cacheHardwareName: string
): { policy: RegionCachePolicy; label: string } {
  if (region.dtsMeta?.nonCacheable) {
    return { policy: 'nocache-mpu', label: 'MPU 不可缓存 (NOCACHE)' };
  }
  if (ctx?.dcacheEnabled === false) {
    return { policy: 'uncached', label: `${cacheHardwareName} 未启用` };
  }
  return { policy: 'cached', label: `经 ${cacheHardwareName}` };
}

/** 生成架构顶栏总览（CPU 内核、主端口、实算频率、缓存与 DMA 域概要） */
export function resolveArchitectureOverview(
  ctx?: ZephyrMemoryContext,
  boardHint?: string
): ArchitectureOverview {
  const family = detectStm32Family(ctx, boardHint);
  const socDisplay = (ctx?.mcuPart || ctx?.soc)?.toUpperCase();
  const cpuClockHz = ctx?.cpuClockHz;
  const busClockHz = ctx?.busClockHz;
  const lineStr = ctx?.dcacheLineBytes ? ` (${ctx.dcacheLineBytes}B 行)` : '';

  switch (family) {
    case 'stm32h7_23':
    case 'stm32h7_45':
    case 'stm32h7_ab': {
      const is23 = family === 'stm32h7_23';
      const isAb = family === 'stm32h7_ab';
      const rm = is23 ? 'ST RM0468 BusMatrix (STM32H72x/73x)' : isAb ? 'ST RM0455 BusMatrix (STM32H7A/B)' : 'ST RM0433 BusMatrix (STM32H74x/75x)';
      const ic = ctx?.icacheEnabled === false ? 'I-Cache 关' : 'L1 I-Cache';
      const dc = ctx?.dcacheEnabled === false ? 'D-Cache 关' : `L1 D-Cache${lineStr}`;
      return {
        socName: socDisplay,
        familyName: 'STM32H7 多域总线矩阵架构',
        referenceSource: rm,
        cpuCore: ctx?.cpuCore ?? 'Arm Cortex-M7',
        corePorts: ['ITCM (64-bit)', 'DTCM (2×32-bit)', 'AXIM (64-bit)', 'AHBP (32-bit)'],
        cpuClockHz,
        busClockHz,
        cacheSummary: `${ic} + ${dc}（TCM 绕过缓存）`,
        dmaTopologySummary: 'D1: MDMA（可经 AHBS 访 TCM）· D2: DMA1/DMA2（不可访 TCM）· D3: BDMA（仅 D3 域）',
      };
    }
    case 'stm32h7rs':
      return {
        socName: socDisplay,
        familyName: 'STM32H7RS 高速 AXI/TCM 架构',
        referenceSource: 'ST RM0477 BusMatrix (STM32H7Rx/7Sx)',
        cpuCore: ctx?.cpuCore ?? 'Arm Cortex-M7',
        corePorts: ['ITCM (64-bit)', 'DTCM (2×32-bit)', 'AXIM (64-bit)', 'AHBP'],
        cpuClockHz,
        busClockHz,
        cacheSummary: `L1 I-Cache + D-Cache${lineStr}（TCM 绕过缓存）`,
        dmaTopologySummary: 'AXI: HPDMA1（可经 AHBS 访 TCM）· AHB: GPDMA1（不可访 TCM）',
      };
    case 'stm32n6':
      return {
        socName: socDisplay,
        familyName: 'STM32N6 Helium M55 AXI 架构',
        referenceSource: 'ST RM0486 BusMatrix (STM32N6)',
        cpuCore: ctx?.cpuCore ?? 'Arm Cortex-M55',
        corePorts: ['ITCM (64-bit)', 'DTCM (2×32-bit)', 'M-AXI (64-bit)', 'P-AHB'],
        cpuClockHz,
        busClockHz,
        cacheSummary: `L1 I-Cache + D-Cache${lineStr}（TCM 绕过缓存）`,
        dmaTopologySummary: 'AXI: HPDMA1 · AHB: GPDMA1',
      };
    case 'stm32f7':
      return {
        socName: socDisplay,
        familyName: 'STM32F7 TCM + AXI/AHB 架构',
        referenceSource: 'ST RM0410 / RM0385 BusMatrix (STM32F7)',
        cpuCore: ctx?.cpuCore ?? 'Arm Cortex-M7',
        corePorts: ['ITCM (64-bit)', 'DTCM (2×32-bit + AHBS)', 'AXIM (64-bit)', 'AHBP'],
        cpuClockHz,
        busClockHz,
        cacheSummary: `L1 I/D-Cache${lineStr} + ITCM Flash ART 加速器`,
        dmaTopologySummary: 'AHB 矩阵: DMA1 / DMA2（可经 AHBS 访 DTCM，不可访 ITCM RAM）',
      };
    case 'stm32f4':
      return {
        socName: socDisplay,
        familyName: 'STM32F4 多层 AHB + D-Bus CCM 架构',
        referenceSource: 'ST RM0090 BusMatrix (STM32F4)',
        cpuCore: ctx?.cpuCore ?? 'Arm Cortex-M4F',
        corePorts: ['I-Bus (I-Code)', 'D-Bus (D-Code + CCM)', 'S-Bus'],
        cpuClockHz,
        busClockHz,
        cacheSummary: 'Flash ART 加速器（指令/数据缓存 + 预取）· SRAM/CCM 无内核 L1 Cache',
        dmaTopologySummary: 'AHB 矩阵: DMA1 / DMA2（CCM 仅连 CPU D-Bus，任何 DMA 均不可达）',
      };
    case 'stm32f3':
      return {
        socName: socDisplay,
        familyName: 'STM32F3 AHB + 核心耦合 CCM 架构',
        referenceSource: 'ST RM0316 BusMatrix (STM32F3)',
        cpuCore: ctx?.cpuCore ?? 'Arm Cortex-M4F',
        corePorts: ['I-Bus', 'D-Bus', 'S-Bus'],
        cpuClockHz,
        busClockHz,
        cacheSummary: 'Flash Prefetch 预取缓冲 · SRAM/CCM 0-Wait',
        dmaTopologySummary: 'AHB 矩阵: DMA1 / DMA2（CCM 不入总线矩阵，不可 DMA）',
      };
    case 'stm32g4':
      return {
        socName: socDisplay,
        familyName: 'STM32G4 多层 AHB + 矩阵耦合 CCM 架构',
        referenceSource: 'ST RM0440 BusMatrix (STM32G4)',
        cpuCore: ctx?.cpuCore ?? 'Arm Cortex-M4F',
        corePorts: ['I-Code', 'D-Code', 'S-Bus'],
        cpuClockHz,
        busClockHz,
        cacheSummary: 'Flash ART 加速器（指令/数据缓存 + 预取）',
        dmaTopologySummary: 'AHB 矩阵: DMA1 / DMA2（G4 CCM SRAM 已接入总线矩阵，支持取指与 DMA）',
      };
    case 'stm32u5':
    case 'stm32h5':
    case 'stm32l5': {
      const label = family === 'stm32u5' ? 'STM32U5' : family === 'stm32h5' ? 'STM32H5' : 'STM32L5';
      const rm = family === 'stm32u5' ? 'ST RM0456 BusMatrix (STM32U5)' : family === 'stm32h5' ? 'ST RM0481 BusMatrix (STM32H5)' : 'ST RM0438 BusMatrix (STM32L5)';
      return {
        socName: socDisplay,
        familyName: `${label} Cortex-M33 多层 AHB 架构`,
        referenceSource: rm,
        cpuCore: ctx?.cpuCore ?? 'Arm Cortex-M33',
        corePorts: ['C-AHB (Code)', 'S-AHB (System)'],
        cpuClockHz,
        busClockHz,
        cacheSummary: family === 'stm32l5' ? '系统级 ICACHE' : '系统级 ICACHE + DCACHE 外设',
        dmaTopologySummary: family === 'stm32u5'
          ? '主域: GPDMA1（全 SRAM 可达）· SRD 低功耗域: LPDMA1（仅 SRAM4 可达）'
          : 'AHB 矩阵: GPDMA1 / GPDMA2',
      };
    }
    case 'stm32l4_wb_wl':
      return {
        socName: socDisplay,
        familyName: 'STM32L4 / WB / WL 多层 AHB 架构',
        referenceSource: 'ST RM0351 / RM0434 / RM0453 BusMatrix',
        cpuCore: ctx?.cpuCore ?? 'Arm Cortex-M4F',
        corePorts: ['I-Code', 'D-Code', 'S-Bus'],
        cpuClockHz,
        busClockHz,
        cacheSummary: 'Flash ART 加速器 + 预取',
        dmaTopologySummary: 'AHB 矩阵: DMA1 / DMA2（SRAM1/SRAM2 均可达）',
      };
    case 'stm32f2':
      return {
        socName: socDisplay,
        familyName: 'STM32F2 多层 AHB + ART 架构',
        referenceSource: 'ST RM0033 BusMatrix (STM32F2)',
        cpuCore: ctx?.cpuCore ?? 'Arm Cortex-M3',
        corePorts: ['I-Bus', 'D-Bus', 'S-Bus'],
        cpuClockHz,
        busClockHz,
        cacheSummary: 'Flash ART 加速器',
        dmaTopologySummary: 'AHB 矩阵: DMA1 / DMA2',
      };
    case 'stm32g0_c0_u0':
    case 'stm32f0_f1_l0_l1':
      return {
        socName: socDisplay,
        familyName: 'STM32 单层 AHB 总线矩阵架构',
        referenceSource: 'ST Reference Manual AHB BusMatrix',
        cpuCore: ctx?.cpuCore ?? (family === 'stm32g0_c0_u0' ? 'Arm Cortex-M0+' : 'Arm Cortex-M3 / M0'),
        corePorts: ['System AHB'],
        cpuClockHz,
        busClockHz,
        cacheSummary: family === 'stm32g0_c0_u0' ? 'Flash 预取 + 指令缓存' : 'Flash 预取缓冲',
        dmaTopologySummary: 'AHB 矩阵: DMA1 / DMA2',
      };
    default: {
      const hasDcache = ctx?.dcacheEnabled === true;
      const hasIcache = ctx?.icacheEnabled === true;
      const cacheParts = [
        hasIcache ? 'I-Cache' : '',
        hasDcache ? `D-Cache${lineStr}` : '',
      ].filter(Boolean);
      return {
        socName: socDisplay,
        familyName: socDisplay ? `${socDisplay} 存储拓扑` : 'Zephyr 设备树通用存储拓扑',
        referenceSource: 'Zephyr DTS & Kconfig 静态拓扑推导',
        cpuCore: ctx?.cpuCore ?? '32-bit MCU Core',
        corePorts: ['Core Bus'],
        cpuClockHz,
        busClockHz,
        cacheSummary: cacheParts.length > 0 ? `${cacheParts.join(' + ')} 已启用` : '按设备树 memory-attr 与总线属性推导',
      };
    }
  }
}

/**
 * 为单个存储区解析静态存储层级、CPU 端口/总线连接、取指/缓存属性与 DMA 可达性。
 */
export function resolveRegionHierarchy(
  region: MemoryRegionSpec,
  ctx?: ZephyrMemoryContext,
  boardHint?: string
): RegionHierarchyInfo {
  const family = detectStm32Family(ctx, boardHint);
  const base = region.base >>> 0;
  const compat = region.dtsMeta?.compatible ?? [];
  const chosen = region.dtsMeta?.chosenRoles ?? [];
  const clockBus = region.dtsMeta?.clockBus;
  const cpuFreq = fmtMhz(ctx?.cpuClockHz);
  const busFreq = fmtMhz(ctx?.busClockHz);
  const upperName = region.name.toUpperCase();

  const isItcmCompat = compat.includes('arm,itcm') || chosen.includes('zephyr,itcm');
  const isDtcmCompat = compat.includes('arm,dtcm');
  const isStm32CcmCompat = compat.some((c) => c === 'st,stm32-ccm' || c.endsWith('-ccm'));
  const isBackupCompat =
    compat.some((c) => c.includes('backup-sram')) || /BKP|BACKUP/.test(upperName);

  // 1. 片外扩展存储区间（0x60000000 .. 0xDFFFFFFF：FMC / FSMC / QSPI / OCTOSPI / XSPI）
  if (base >= 0x60000000 && base < 0xe0000000) {
    const extCtrl =
      base >= 0x90000000 || (base >= 0x70000000 && base < 0x80000000)
        ? 'QSPI / OCTOSPI / XSPI 串行扩展总线'
        : 'FMC / FSMC 外部存储总线';
    const port =
      family?.startsWith('stm32h7') || family === 'stm32f7' || family === 'stm32n6'
        ? 'AXIM 64-bit'
        : 'CPU Bus';
    const cacheInfo = region.dtsMeta?.nonCacheable
      ? { policy: 'nocache-mpu' as const, label: 'MPU 不可缓存 (EXTMEM/NOCACHE)' }
      : ctx?.dcacheEnabled
        ? { policy: 'cached' as const, label: '经 L1 Cache' }
        : { policy: 'uncached' as const, label: '片外直接映射' };
    return {
      tier: 3,
      tierLabel: TIER_LABELS[3],
      corePort: port,
      busName: clockBus ? `${clockBus} → ${extCtrl}` : extCtrl,
      domain: 'External',
      speedSummary: '片外高延迟 · 带宽受限于外部接口',
      accessPerm: region.kind === 'flash' ? 'RX' : 'RWX',
      executable: true,
      dBusOnly: false,
      cachePolicy: cacheInfo.policy,
      cacheLabel: cacheInfo.label,
      dmaReachability: 'restricted',
      dmaControllers: family?.startsWith('stm32h7') ? ['MDMA', 'DMA1', 'DMA2'] : ['DMA'],
      generalPeripheralDmaAccessible: true,
      dmaLabel: '⚠ 片外总线 DMA（高延迟，注意 Cache 一致性）',
    };
  }

  // 2. STM32H7 系列 (RM0468 / RM0433 / RM0455)
  if (family === 'stm32h7_23' || family === 'stm32h7_45' || family === 'stm32h7_ab') {
    const d1Name = family === 'stm32h7_ab' ? 'CD' : 'D1';
    const d2Name = family === 'stm32h7_ab' ? 'CD-AHB' : 'D2';
    const d3Name = family === 'stm32h7_ab' ? 'SRD' : 'D3 (SRD)';

    if (base < 0x00100000 || isItcmCompat) {
      return {
        tier: 0,
        tierLabel: TIER_LABELS[0],
        corePort: 'ITCM 64-bit 指令直连口',
        busName: '核内紧耦合直连（不经 AXI 矩阵）',
        domain: 'Core',
        speedSummary: `0-Wait · ${cpuFreq ? `同核频 ${cpuFreq}` : '同 CPU 核频'} · 64-bit`,
        accessPerm: 'RWX',
        executable: true,
        dBusOnly: false,
        cachePolicy: 'bypass',
        cacheLabel: '直连绕过 L1 Cache（零一致性隐患）',
        dmaReachability: 'restricted',
        dmaControllers: ['MDMA'],
        generalPeripheralDmaAccessible: false,
        dmaLabel: '⚠ 仅 MDMA 可达（DMA1/DMA2/BDMA 不可达）',
        note: '适合放置极高频 ISR、电机电流环/姿态解算热函数；切勿放置 SPI/UART/CAN 的 DMA1/DMA2 缓冲区。',
      };
    }
    if ((base >= 0x20000000 && base < 0x20040000) || isDtcmCompat) {
      return {
        tier: 0,
        tierLabel: TIER_LABELS[0],
        corePort: 'DTCM 2×32-bit 数据直连口',
        busName: '核内紧耦合直连（含 AHBS 从口）',
        domain: 'Core',
        speedSummary: `0-Wait · ${cpuFreq ? `同核频 ${cpuFreq}` : '同 CPU 核频'} · 双 32-bit 并行`,
        accessPerm: 'RWX',
        executable: true,
        dBusOnly: false,
        cachePolicy: 'bypass',
        cacheLabel: '直连绕过 L1 Cache（零一致性隐患）',
        dmaReachability: 'restricted',
        dmaControllers: ['MDMA'],
        generalPeripheralDmaAccessible: false,
        dmaLabel: '⚠ 仅 MDMA 可达（DMA1/DMA2/BDMA 不可达）',
        note: '适合放置线程栈、PID/EKF 实时状态变量；外设 DMA1/DMA2 无法访问 DTCM，DMA 缓冲请移至 D2 SRAM 或 AXI SRAM。',
      };
    }
    if (region.kind === 'flash' || (base >= 0x08000000 && base < 0x0c000000)) {
      const icLabel = ctx?.icacheEnabled === false ? 'Flash 等待周期（I-Cache 未开）' : '经 L1 I/D-Cache + 64-bit AXI 预取';
      return {
        tier: 1,
        tierLabel: TIER_LABELS[1],
        corePort: 'AXIM 64-bit',
        busName: `${d1Name} 64-bit AXI 总线矩阵`,
        domain: d1Name,
        speedSummary: `${busFreq ? `AXI ${busFreq}` : '64-bit AXI'} · 带 Flash Wait-State`,
        accessPerm: 'RX',
        executable: true,
        dBusOnly: false,
        cachePolicy: ctx?.icacheEnabled === false ? 'uncached' : 'cached',
        cacheLabel: icLabel,
        dmaReachability: 'full',
        dmaControllers: ['MDMA', 'DMA1', 'DMA2'],
        generalPeripheralDmaAccessible: true,
        dmaLabel: '✅ MDMA / DMA1 / DMA2 可读',
      };
    }
    if (base >= 0x24000000 && base < 0x28000000) {
      const cache = resolveCacheStateForL1Ram(ctx, region, 'L1 D-Cache');
      return {
        tier: 1,
        tierLabel: TIER_LABELS[1],
        corePort: 'AXIM 64-bit',
        busName: `${d1Name} 64-bit AXI 总线矩阵`,
        domain: d1Name,
        speedSummary: `${busFreq ? `AXI ${busFreq}` : '高速主域'} · 64-bit 宽总线`,
        accessPerm: 'RWX',
        executable: true,
        dBusOnly: false,
        cachePolicy: cache.policy,
        cacheLabel: cache.label,
        dmaReachability: 'full',
        dmaControllers: ['MDMA', 'DMA1', 'DMA2'],
        generalPeripheralDmaAccessible: true,
        dmaLabel: '✅ MDMA / DMA1 / DMA2（BDMA 不可达）',
        note: '大容量主系统 RAM；若开启 D-Cache 用于 DMA1/DMA2，需按 32B Cache 行对齐并维护缓存或配置 MPU NOCACHE。',
      };
    }
    if ((base >= 0x30000000 && base < 0x34000000) || (base >= 0x10000000 && base < 0x10080000)) {
      const cache = resolveCacheStateForL1Ram(ctx, region, 'L1 D-Cache');
      return {
        tier: 2,
        tierLabel: TIER_LABELS[2],
        corePort: 'AXIM 64-bit',
        busName: `${d1Name} AXI → AXI-to-AHB 桥 → ${d2Name} 32-bit AHB`,
        domain: d2Name,
        speedSummary: `${busFreq ? `AHB ${busFreq}` : '32-bit AHB'} · 跨桥多 1 跳延迟`,
        accessPerm: 'RWX',
        executable: true,
        dBusOnly: false,
        cachePolicy: cache.policy,
        cacheLabel: cache.label,
        dmaReachability: 'full',
        dmaControllers: ['DMA1', 'DMA2', 'MDMA'],
        generalPeripheralDmaAccessible: true,
        dmaLabel: '✅ DMA1 / DMA2 同域直达 · MDMA 可达',
        note: '与 SPI1~3 / USART / FDCAN 及 DMA1/DMA2 同处 D2 域，配合 MPU NOCACHE 是外设 DMA 缓冲区的最佳位置。',
      };
    }
    if (base >= 0x38000000 && base < 0x39000000) {
      const cache = resolveCacheStateForL1Ram(ctx, region, 'L1 D-Cache');
      const isBkp = base >= 0x38800000 || isBackupCompat;
      return {
        tier: 2,
        tierLabel: TIER_LABELS[2],
        corePort: 'AXIM 64-bit',
        busName: `${d1Name} AXI → AXI-to-AHB 桥 → ${d3Name} AHB4`,
        domain: isBkp ? `${d3Name} · VBAT` : d3Name,
        speedSummary: isBkp ? '低功耗 VBAT 掉电保持域 · 离 CPU 最远片内 RAM' : '低功耗自主域 (SRD) · 跨桥 32-bit AHB4',
        accessPerm: isBkp ? 'RW' : 'RWX',
        executable: !isBkp,
        dBusOnly: false,
        cachePolicy: cache.policy,
        cacheLabel: cache.label,
        dmaReachability: 'full',
        dmaControllers: ['BDMA', 'DMA1', 'DMA2', 'MDMA'],
        generalPeripheralDmaAccessible: true,
        dmaLabel: '✅ BDMA 同域唯一可达 · DMA1/2/MDMA 可达',
        note: 'D3 外设（SPI6 / LPUART1 / I2C4 / ADC3 / SAI4）使用 BDMA 时只能访问此 D3 域 SRAM。',
      };
    }
  }

  // 3. STM32H7RS / STM32N6 (RM0477 / RM0486)
  if (family === 'stm32h7rs' || family === 'stm32n6') {
    const nsBase = family === 'stm32n6' && base >= 0x10000000 && base < 0x40000000 ? base & ~0x10000000 : base;
    if (nsBase === 0x00000000 || isItcmCompat) {
      return {
        tier: 0,
        tierLabel: TIER_LABELS[0],
        corePort: 'ITCM 64-bit 指令直连口',
        busName: '核内紧耦合直连',
        domain: 'Core',
        speedSummary: `0-Wait · ${cpuFreq ? `同核频 ${cpuFreq}` : '同 CPU 核频'}`,
        accessPerm: 'RWX',
        executable: true,
        dBusOnly: false,
        cachePolicy: 'bypass',
        cacheLabel: '直连绕过 L1 Cache',
        dmaReachability: 'restricted',
        dmaControllers: ['HPDMA1'],
        generalPeripheralDmaAccessible: false,
        dmaLabel: '⚠ 仅 HPDMA1（GPDMA1 不可达）',
      };
    }
    if ((nsBase >= 0x20000000 && nsBase < 0x20080000) || isDtcmCompat) {
      return {
        tier: 0,
        tierLabel: TIER_LABELS[0],
        corePort: 'DTCM 2×32-bit 数据直连口',
        busName: '核内紧耦合直连',
        domain: 'Core',
        speedSummary: `0-Wait · ${cpuFreq ? `同核频 ${cpuFreq}` : '同 CPU 核频'}`,
        accessPerm: 'RWX',
        executable: true,
        dBusOnly: false,
        cachePolicy: 'bypass',
        cacheLabel: '直连绕过 L1 Cache',
        dmaReachability: 'restricted',
        dmaControllers: ['HPDMA1'],
        generalPeripheralDmaAccessible: false,
        dmaLabel: '⚠ 仅 HPDMA1（GPDMA1 不可达）',
      };
    }
    if (nsBase >= 0x24000000 && nsBase < 0x28000000) {
      const cache = resolveCacheStateForL1Ram(ctx, region, 'L1 D-Cache');
      return {
        tier: 1,
        tierLabel: TIER_LABELS[1],
        corePort: family === 'stm32n6' ? 'M-AXI 64-bit' : 'AXIM 64-bit',
        busName: '64-bit AXI 总线矩阵',
        domain: 'AXI',
        speedSummary: `${busFreq ? `AXI ${busFreq}` : '64-bit 高速 AXI'}`,
        accessPerm: 'RWX',
        executable: true,
        dBusOnly: false,
        cachePolicy: cache.policy,
        cacheLabel: cache.label,
        dmaReachability: 'full',
        dmaControllers: ['HPDMA1', 'GPDMA1'],
        generalPeripheralDmaAccessible: true,
        dmaLabel: '✅ HPDMA1 / GPDMA1 可达',
      };
    }
  }

  // 4. STM32F4 家族 (RM0090: CCM 仅连 CPU D-Bus，既不能取指也不能 DMA！)
  if (family === 'stm32f4') {
    if ((base >= 0x10000000 && base < 0x10020000) || isStm32CcmCompat) {
      return {
        tier: 0,
        tierLabel: TIER_LABELS[0],
        corePort: '仅 CPU D-Bus',
        busName: '核心 D-Bus 直连（未接入 AHB 总线矩阵）',
        domain: 'Core',
        speedSummary: `0-Wait · ${cpuFreq ? `同核频 ${cpuFreq}` : '同 CPU 核频'} · 零总线仲裁争抢`,
        accessPerm: 'RW',
        executable: false,
        dBusOnly: true,
        cachePolicy: 'bypass',
        cacheLabel: 'CPU D-Bus 独占直连（无 DMA 抢总线）',
        dmaReachability: 'none',
        dmaControllers: [],
        generalPeripheralDmaAccessible: false,
        dmaLabel: '❌ 不可 DMA（未接入 AHB 矩阵）',
        note: 'RM0090: F4 64KB CCM 仅挂在 Cortex-M4 D-Bus 上，适合放高频控制变量/线程栈；严禁放可执行代码（触发 IACCVIOL）或任何 DMA 缓冲区！',
      };
    }
    if (region.kind === 'flash' || (base >= 0x08000000 && base < 0x08400000)) {
      return {
        tier: 1,
        tierLabel: TIER_LABELS[1],
        corePort: 'I-Bus + D-Bus',
        busName: 'I-Code / D-Code → Flash 接口 (ART)',
        domain: 'System',
        speedSummary: `${cpuFreq ? `${cpuFreq} ` : ''}ART 0-Wait 等效预取 (128-bit 行宽)`,
        accessPerm: 'RX',
        executable: true,
        dBusOnly: false,
        cachePolicy: 'art-accel',
        cacheLabel: 'Flash ART 加速器（64 行 I-Cache + 8 行 D-Cache + 预取）',
        dmaReachability: 'restricted',
        dmaControllers: ['DMA2'],
        generalPeripheralDmaAccessible: true,
        dmaLabel: '✅ DMA2 可读（DMA1 不可访 Flash）',
      };
    }
    if (base >= 0x20000000 && base < 0x20100000) {
      return {
        tier: 1,
        tierLabel: TIER_LABELS[1],
        corePort: 'CPU S-Bus',
        busName: '32-bit 多层 AHB 总线矩阵',
        domain: 'AHB1',
        speedSummary: `${busFreq ? `AHB ${busFreq}` : '0-Wait AHB'}（与 DMA 并行仲裁）`,
        accessPerm: 'RWX',
        executable: true,
        dBusOnly: false,
        cachePolicy: 'uncached',
        cacheLabel: '无数据 Cache（DMA 天然一致）',
        dmaReachability: 'full',
        dmaControllers: ['DMA1', 'DMA2'],
        generalPeripheralDmaAccessible: true,
        dmaLabel: '✅ DMA1 / DMA2 可达',
      };
    }
    if (base === 0x40024000 || isBackupCompat) {
      return {
        tier: 2,
        tierLabel: TIER_LABELS[2],
        corePort: 'CPU S-Bus',
        busName: 'AHB1 备份域 (VBAT)',
        domain: 'VBAT',
        speedSummary: '4 KB 掉电保持备份 RAM',
        accessPerm: 'RW',
        executable: false,
        dBusOnly: false,
        cachePolicy: 'uncached',
        cacheLabel: '无 Cache',
        dmaReachability: 'none',
        dmaControllers: [],
        generalPeripheralDmaAccessible: false,
        dmaLabel: '❌ 外设 DMA 不可用',
      };
    }
  }

  // 5. STM32F3 家族 (RM0316: CCM 连 I-Bus + D-Bus 可执行代码，但仍不接入 AHB 矩阵，不可 DMA)
  if (family === 'stm32f3') {
    if ((base >= 0x10000000 && base < 0x10010000) || isStm32CcmCompat) {
      return {
        tier: 0,
        tierLabel: TIER_LABELS[0],
        corePort: 'I-Bus + D-Bus',
        busName: '核心 I/D-Bus 直连（未接入 AHB 总线矩阵）',
        domain: 'Core',
        speedSummary: `0-Wait · ${cpuFreq ?? '同核频'} · 零等待取指/数据`,
        accessPerm: 'RWX',
        executable: true,
        dBusOnly: false,
        cachePolicy: 'bypass',
        cacheLabel: '核心直连（无总线矩阵争抢）',
        dmaReachability: 'none',
        dmaControllers: [],
        generalPeripheralDmaAccessible: false,
        dmaLabel: '❌ 不可 DMA（未接入 AHB 矩阵）',
      };
    }
  }

  // 6. STM32G4 家族 (RM0440: CCM SRAM 同时接入 I-Code / D-Code / S-Bus 与 AHB 矩阵，既可执行也可 DMA！)
  if (family === 'stm32g4') {
    if ((base >= 0x10000000 && base < 0x10010000) || isStm32CcmCompat) {
      return {
        tier: 0,
        tierLabel: TIER_LABELS[0],
        corePort: 'I-Code + D-Code + S-Bus',
        busName: '核心直连 + 32-bit AHB 总线矩阵',
        domain: 'Core / AHB',
        speedSummary: `0-Wait · ${cpuFreq ?? '同核频'} · 支持零等待代码与数据`,
        accessPerm: 'RWX',
        executable: true,
        dBusOnly: false,
        cachePolicy: 'uncached',
        cacheLabel: '无数据 Cache（DMA 天然一致）',
        dmaReachability: 'full',
        dmaControllers: ['DMA1', 'DMA2'],
        generalPeripheralDmaAccessible: true,
        dmaLabel: '✅ DMA1 / DMA2 可达（RM0440 已入矩阵）',
      };
    }
    if (region.kind === 'flash' || (base >= 0x08000000 && base < 0x08200000)) {
      return {
        tier: 1,
        tierLabel: TIER_LABELS[1],
        corePort: 'I-Code + D-Code',
        busName: 'Flash 接口 (ART 加速器)',
        domain: 'System',
        speedSummary: `${cpuFreq ? `${cpuFreq} ` : ''}ART 0-Wait 等效预取`,
        accessPerm: 'RX',
        executable: true,
        dBusOnly: false,
        cachePolicy: 'art-accel',
        cacheLabel: 'Flash ART 加速器 + 预取',
        dmaReachability: 'full',
        dmaControllers: ['DMA1', 'DMA2'],
        generalPeripheralDmaAccessible: true,
        dmaLabel: '✅ DMA1 / DMA2 可读',
      };
    }
    if (base >= 0x20000000 && base < 0x20040000) {
      return {
        tier: 1,
        tierLabel: TIER_LABELS[1],
        corePort: 'CPU S-Bus',
        busName: '32-bit 多层 AHB 总线矩阵',
        domain: 'AHB',
        speedSummary: `${busFreq ? `AHB ${busFreq}` : '0-Wait AHB'}`,
        accessPerm: 'RWX',
        executable: true,
        dBusOnly: false,
        cachePolicy: 'uncached',
        cacheLabel: '无数据 Cache（DMA 天然一致）',
        dmaReachability: 'full',
        dmaControllers: ['DMA1', 'DMA2'],
        generalPeripheralDmaAccessible: true,
        dmaLabel: '✅ DMA1 / DMA2 可达',
      };
    }
  }

  // 7. STM32F7 家族 (RM0410 / RM0385: DTCM 的 AHBS 口连在 AHB 矩阵上，DMA1/DMA2 可访 DTCM 但不可访 ITCM RAM)
  if (family === 'stm32f7') {
    if (base < 0x00100000 || isItcmCompat) {
      return {
        tier: 0,
        tierLabel: TIER_LABELS[0],
        corePort: 'ITCM 64-bit 指令直连口',
        busName: '核内紧耦合指令 RAM',
        domain: 'Core',
        speedSummary: `0-Wait · ${cpuFreq ?? '同核频'}`,
        accessPerm: 'RWX',
        executable: true,
        dBusOnly: false,
        cachePolicy: 'bypass',
        cacheLabel: '直连绕过 L1 Cache',
        dmaReachability: 'none',
        dmaControllers: [],
        generalPeripheralDmaAccessible: false,
        dmaLabel: '❌ 外设 DMA 不可达（仅 CPU 可访）',
      };
    }
    if (base >= 0x00200000 && base < 0x00400000) {
      return {
        tier: 1,
        tierLabel: TIER_LABELS[1],
        corePort: 'ITCM 64-bit',
        busName: 'ITCM Flash 接口 (ART 加速器)',
        domain: 'System',
        speedSummary: 'ART 预取加速 Flash 通道',
        accessPerm: 'RX',
        executable: true,
        dBusOnly: false,
        cachePolicy: 'art-accel',
        cacheLabel: 'ART 加速器 (64-bit ITCM 通路)',
        dmaReachability: 'full',
        dmaControllers: ['DMA1', 'DMA2'],
        generalPeripheralDmaAccessible: true,
        dmaLabel: '✅ DMA1 / DMA2 经 AXI/AHB 可读',
      };
    }
    if ((base >= 0x20000000 && base < 0x20020000 && isDtcmCompat) || (base === 0x20000000 && region.sizeBytes <= 128 * 1024 && upperName.includes('DTCM'))) {
      return {
        tier: 0,
        tierLabel: TIER_LABELS[0],
        corePort: 'DTCM 2×32-bit 数据口',
        busName: '核内紧耦合直连（AHBS 从口接入 AHB 矩阵）',
        domain: 'Core',
        speedSummary: `0-Wait · ${cpuFreq ?? '同核频'}`,
        accessPerm: 'RWX',
        executable: true,
        dBusOnly: false,
        cachePolicy: 'bypass',
        cacheLabel: '直连绕过 L1 Cache',
        dmaReachability: 'full',
        dmaControllers: ['DMA1', 'DMA2'],
        generalPeripheralDmaAccessible: true,
        dmaLabel: '✅ DMA1 / DMA2（经 AHBS 从口可达）',
      };
    }
    if (region.kind === 'flash' || (base >= 0x08000000 && base < 0x08400000)) {
      return {
        tier: 1,
        tierLabel: TIER_LABELS[1],
        corePort: 'AXIM 64-bit',
        busName: 'AXI Flash 接口',
        domain: 'System',
        speedSummary: `${cpuFreq ?? '高速 AXI'} · 经 L1 Cache`,
        accessPerm: 'RX',
        executable: true,
        dBusOnly: false,
        cachePolicy: ctx?.icacheEnabled === false ? 'uncached' : 'cached',
        cacheLabel: '经 L1 I/D-Cache',
        dmaReachability: 'full',
        dmaControllers: ['DMA1', 'DMA2'],
        generalPeripheralDmaAccessible: true,
        dmaLabel: '✅ DMA1 / DMA2 可读',
      };
    }
    if (base >= 0x20000000 && base < 0x20100000) {
      const cache = resolveCacheStateForL1Ram(ctx, region, 'L1 D-Cache');
      return {
        tier: 1,
        tierLabel: TIER_LABELS[1],
        corePort: 'AXIM 64-bit',
        busName: 'AXIM → AXI-to-AHB 桥 → 多层 AHB 矩阵',
        domain: 'AHB',
        speedSummary: `${busFreq ? `AHB ${busFreq}` : '高速系统 SRAM'}`,
        accessPerm: 'RWX',
        executable: true,
        dBusOnly: false,
        cachePolicy: cache.policy,
        cacheLabel: cache.label,
        dmaReachability: 'full',
        dmaControllers: ['DMA1', 'DMA2'],
        generalPeripheralDmaAccessible: true,
        dmaLabel: '✅ DMA1 / DMA2 可达',
      };
    }
  }

  // 8. STM32U5 / H5 / L5 (Cortex-M33 + TrustZone S/NS 别名 + 系统级 ICACHE/DCACHE)
  if (family === 'stm32u5' || family === 'stm32h5' || family === 'stm32l5') {
    const isSecure = (base >= 0x0c000000 && base < 0x10000000) || (base >= 0x30000000 && base < 0x40000000);
    const nsAddr = isSecure
      ? base >= 0x30000000
        ? base - 0x10000000
        : base - 0x04000000
      : base;
    const tzTag = isSecure ? ' (Secure)' : '';

    if (region.kind === 'flash' || (nsAddr >= 0x08000000 && nsAddr < 0x0c000000)) {
      return {
        tier: 1,
        tierLabel: TIER_LABELS[1],
        corePort: 'C-AHB (Code)',
        busName: `C-AHB → 系统 ICACHE → Flash${tzTag}`,
        domain: isSecure ? 'Secure' : 'System',
        speedSummary: `${cpuFreq ? `${cpuFreq} ` : ''}经系统级 ICACHE 加速`,
        accessPerm: 'RX',
        executable: true,
        dBusOnly: false,
        cachePolicy: ctx?.icacheEnabled === false ? 'uncached' : 'cached',
        cacheLabel: '系统级 ICACHE',
        dmaReachability: 'full',
        dmaControllers: family === 'stm32h5' ? ['GPDMA1', 'GPDMA2'] : ['GPDMA1'],
        generalPeripheralDmaAccessible: true,
        dmaLabel: family === 'stm32h5' ? '✅ GPDMA1 / GPDMA2' : '✅ GPDMA1',
      };
    }
    if (family === 'stm32u5' && nsAddr >= 0x28000000 && nsAddr < 0x29000000) {
      const cache = resolveCacheStateForL1Ram(ctx, region, '系统 DCACHE1');
      return {
        tier: 2,
        tierLabel: TIER_LABELS[2],
        corePort: 'S-AHB (System)',
        busName: `AHB 矩阵 → AHB3 智能自主低功耗域 (SRD)${tzTag}`,
        domain: 'SRD (AHB3)',
        speedSummary: '跨桥低功耗域 · Stop 模式自主运行',
        accessPerm: 'RWX',
        executable: true,
        dBusOnly: false,
        cachePolicy: cache.policy,
        cacheLabel: cache.label,
        dmaReachability: 'full',
        dmaControllers: ['LPDMA1', 'GPDMA1'],
        generalPeripheralDmaAccessible: true,
        dmaLabel: '✅ LPDMA1 同域唯一可达 · GPDMA1 可达',
        note: 'RM0456: SRAM4 是唯一能被低功耗 LPDMA1 访问的 SRAM。',
      };
    }
    if (nsAddr >= 0x20000000 && nsAddr < 0x28000000) {
      const hasSysDcache = family !== 'stm32l5';
      const cache = hasSysDcache
        ? resolveCacheStateForL1Ram(ctx, region, '系统 DCACHE1')
        : { policy: 'uncached' as const, label: '无数据 Cache' };
      const dmas = family === 'stm32h5' ? ['GPDMA1', 'GPDMA2'] : family === 'stm32u5' ? ['GPDMA1'] : ['DMA1', 'DMA2'];
      return {
        tier: 1,
        tierLabel: TIER_LABELS[1],
        corePort: 'C-AHB / S-AHB',
        busName: `32-bit 多层 AHB 总线矩阵${tzTag}`,
        domain: isSecure ? 'Secure AHB' : 'AHB1/AHB2',
        speedSummary: `${busFreq ? `AHB ${busFreq}` : '高速主域 SRAM'}`,
        accessPerm: 'RWX',
        executable: true,
        dBusOnly: false,
        cachePolicy: cache.policy,
        cacheLabel: cache.label,
        dmaReachability: 'full',
        dmaControllers: dmas,
        generalPeripheralDmaAccessible: true,
        dmaLabel: `✅ ${dmas.join(' / ')} 可达`,
      };
    }
  }

  // 9. STM32L4 / WB / WL (0x10000000 SRAM2 接入 I/D/S-Bus + AHB 矩阵，支持 0-Wait 取指与 DMA)
  if (family === 'stm32l4_wb_wl' && base >= 0x10000000 && base < 0x10020000) {
    return {
      tier: 0,
      tierLabel: TIER_LABELS[0],
      corePort: 'I-Code + D-Code + S-Bus',
      busName: '核心紧耦合 + AHB 总线矩阵 (SRAM2)',
      domain: 'Core / AHB',
      speedSummary: `0-Wait · ${cpuFreq ?? '同核频'} · 硬件奇偶校验`,
      accessPerm: 'RWX',
      executable: true,
      dBusOnly: false,
      cachePolicy: 'uncached',
      cacheLabel: '无数据 Cache（DMA 天然一致）',
      dmaReachability: 'full',
      dmaControllers: ['DMA1', 'DMA2'],
      generalPeripheralDmaAccessible: true,
      dmaLabel: '✅ DMA1 / DMA2 可达',
    };
  }

  // 10. 其余 STM32 家族（F0/F1/F2/F3/G0/C0/L0/L1/L4/WB/WL 常规 Flash & AHB SRAM）与非 STM32 通用 Zephyr 芯片推导
  if (isItcmCompat || (base === 0x00000000 && region.kind === 'ram')) {
    return {
      tier: 0,
      tierLabel: TIER_LABELS[0],
      corePort: 'ITCM 指令直连口',
      busName: '核内紧耦合指令总线',
      domain: 'Core',
      speedSummary: `0-Wait · ${cpuFreq ?? '同 CPU 核频'}`,
      accessPerm: 'RWX',
      executable: true,
      dBusOnly: false,
      cachePolicy: 'bypass',
      cacheLabel: '直连绕过 Cache',
      dmaReachability: 'none',
      dmaControllers: [],
      generalPeripheralDmaAccessible: false,
      dmaLabel: '❌ 外设 DMA 通常不可达',
    };
  }

  if (isStm32CcmCompat) {
    return {
      tier: 0,
      tierLabel: TIER_LABELS[0],
      corePort: '仅 CPU D-Bus',
      busName: '核心耦合 CCM 直连',
      domain: 'Core',
      speedSummary: `0-Wait · ${cpuFreq ?? '同 CPU 核频'}`,
      accessPerm: 'RW',
      executable: false,
      dBusOnly: true,
      cachePolicy: 'bypass',
      cacheLabel: '核心直连（无 Cache）',
      dmaReachability: 'none',
      dmaControllers: [],
      generalPeripheralDmaAccessible: false,
      dmaLabel: '❌ 不可 DMA',
    };
  }

  if (isDtcmCompat || chosen.includes('zephyr,dtcm')) {
    return {
      tier: 0,
      tierLabel: TIER_LABELS[0],
      corePort: 'DTCM 数据直连口',
      busName: '核内紧耦合数据总线',
      domain: 'Core',
      speedSummary: `0-Wait · ${cpuFreq ?? '同 CPU 核频'}`,
      accessPerm: 'RWX',
      executable: true,
      dBusOnly: false,
      cachePolicy: 'bypass',
      cacheLabel: '直连绕过 Cache',
      dmaReachability: 'restricted',
      dmaControllers: [],
      generalPeripheralDmaAccessible: false,
      dmaLabel: '⚠ 紧耦合区（请核对芯片 DMA 矩阵）',
    };
  }

  if (isBackupCompat || (base >= 0x40000000 && base < 0x60000000)) {
    return {
      tier: 2,
      tierLabel: TIER_LABELS[2],
      corePort: 'System Bus',
      busName: clockBus ? `${clockBus} 备份/外设域总线` : '低功耗备份域总线',
      domain: 'Backup',
      speedSummary: '备份保持域 · 低速访问',
      accessPerm: 'RW',
      executable: false,
      dBusOnly: false,
      cachePolicy: 'uncached',
      cacheLabel: '无 Cache',
      dmaReachability: 'restricted',
      dmaControllers: [],
      generalPeripheralDmaAccessible: false,
      dmaLabel: '⚠ 备份域（常规外设 DMA 受限）',
    };
  }

  if (region.kind === 'flash') {
    const isArt = family === 'stm32f2' || family === 'stm32l4_wb_wl';
    const hasIc = ctx?.icacheEnabled === true;
    return {
      tier: 1,
      tierLabel: TIER_LABELS[1],
      corePort: family ? 'I-Code / D-Code' : 'Code Bus',
      busName: family ? '片内 Flash 总线接口' : '片内非易失存储总线',
      domain: 'System',
      speedSummary: `${cpuFreq ? `${cpuFreq} · ` : ''}${isArt ? 'ART 预取加速' : hasIc ? '经 I-Cache 加速' : '片内预取 + Wait-State'}`,
      accessPerm: 'RX',
      executable: true,
      dBusOnly: false,
      cachePolicy: isArt ? 'art-accel' : hasIc ? 'cached' : 'uncached',
      cacheLabel: isArt ? 'Flash ART 加速器' : hasIc ? '经 I-Cache' : 'Flash 预取缓冲',
      dmaReachability: 'full',
      dmaControllers: family ? ['DMA1', 'DMA2'] : ['DMA'],
      generalPeripheralDmaAccessible: true,
      dmaLabel: family ? '✅ AHB DMA 可读' : '✅ 总线 DMA 可读',
    };
  }

  // 默认片内主/次级 SRAM
  const isSecondaryBus = Boolean(clockBus && /AHB[34]/.test(clockBus)) || (base >= 0x28000000 && base < 0x40000000);
  const tier: MemoryTierLevel = isSecondaryBus ? 2 : 1;
  const cache = region.dtsMeta?.nonCacheable
    ? { policy: 'nocache-mpu' as const, label: 'MPU 不可缓存 (NOCACHE)' }
    : ctx?.dcacheEnabled
      ? { policy: 'cached' as const, label: '经 D-Cache' }
      : { policy: 'uncached' as const, label: '无数据 Cache（DMA 天然一致）' };

  return {
    tier,
    tierLabel: TIER_LABELS[tier],
    corePort: family ? 'CPU S-Bus' : 'System Bus',
    busName: clockBus ? `${clockBus} 系统总线矩阵` : '32-bit AHB 系统总线矩阵',
    domain: clockBus || 'System',
    speedSummary: `${busFreq ? `${busFreq} ` : ''}主系统 SRAM`,
    accessPerm: 'RWX',
    executable: true,
    dBusOnly: false,
    cachePolicy: cache.policy,
    cacheLabel: cache.label,
    dmaReachability: 'full',
    dmaControllers: family ? ['DMA1', 'DMA2'] : ['DMA'],
    generalPeripheralDmaAccessible: true,
    dmaLabel: family ? '✅ DMA1 / DMA2 可达' : '✅ 系统 DMA 可达',
  };
}
