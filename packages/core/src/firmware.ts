// SPDX-License-Identifier: Apache-2.0
// Firmware validation and board metadata shared by GDB, flash and editor tools.
import { assertMagicBytes } from './gzip-loader.ts';
import {
  ALL_STM32_SRAM_REGIONS, isAddressInSram,
  type BoardSpec, type MemoryUsageSummary, type SupportedBoardId,
} from './types.ts';

const ELF_MAGIC = 0x464c457f; // "\x7fELF" LE
const EM_ARM = 40;
const PT_LOAD = 1;

export const BUILD_OUTPUT_PATHS = {
  compileCommands: 'build/compile_commands.json',
  dotConfig: 'build/zephyr/.config',
  zephyrDts: 'build/zephyr/zephyr.dts',
  autoconfH: 'build/zephyr/include/generated/zephyr/autoconf.h',
  devicetreeGeneratedH: 'build/zephyr/include/generated/zephyr/devicetree_generated.h',
  linkerCleanedCmd: 'build/zephyr/linker.cleaned.cmd',
  zephyrMap: 'build/zephyr/zephyr.map',
  zephyrElf: 'build/zephyr/zephyr.elf',
  zephyrBin: 'build/zephyr/zephyr.bin',
  buildLog: 'build/build.log',
  westTrace: 'build/west-trace.json',
} as const;

export interface BuildSourceUnit {
  path: string;
  tier?: 'tier2-sdk' | 'user' | 'override';
  whenAll?: readonly string[];
  whenAny?: readonly string[];
  extraFlags?: readonly string[];
  extraIncludes?: readonly string[];
  extraDefines?: readonly string[];
}

export interface PipelineBoardManifest {
  board: SupportedBoardId;
  /** Tier-1 架构级静态库（如 picolibc/libc.a, libm.a, libgcc.a） */
  tier1Archives: readonly string[];
  commonFlags: readonly string[];
  commonDefines: readonly string[];
  includeDirs: readonly string[];
  linkerScriptPath: string;
  linkerFlags?: readonly string[];
  /** Tier-2 HAL / Zephyr / Mambo 源码单元 */
  sources: readonly BuildSourceUnit[];
}

export interface ToolchainExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  files: Record<string, Uint8Array>;
}

/** 可插拔工具链执行器（接入 WASI LLVM Worker 池或测试 Mock） */
export interface PipelineToolchainRunner {
  readonly maxWorkers?: number;
  runClang(args: string[], files: Record<string, Uint8Array>): Promise<ToolchainExecResult>;
  runLld(args: string[], files: Record<string, Uint8Array>): Promise<ToolchainExecResult>;
  runObjcopy(args: string[], files: Record<string, Uint8Array>): Promise<ToolchainExecResult>;
  runSize(args: string[], files: Record<string, Uint8Array>): Promise<ToolchainExecResult>;
}

export interface FirmwareValidationResult {
  valid: boolean;
  initialMsp: number;
  resetHandler: number;
  flashBase: number;
  binSizeBytes: number;
  errors: string[];
  warnings: string[];
}

/**
 * 预处理 Zephyr/GNU 链接脚本（`linker.cmd`）：
 * - 剥离 GNU ld 专有修饰符 `ALIGN_WITH_INPUT`（`ld.lld` 不支持该关键字）
 * - 保留 `picolibc` / `libc.a` 引用路径，确保标准 C 库符号完整链接
 */
export function preprocessLinkerScript(rawLinkerCmd: string): string {
  const withoutAlignWithInput = rawLinkerCmd.replace(/\bALIGN_WITH_INPUT\b/g, '');
  // 规范换行并清除多余连续空白（不破坏 GROUP/INPUT 中的 picolibc/libc.a 引用）
  return withoutAlignWithInput
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]{2,}(?=[{;])/g, ' ');
}

/**
 * 解析 `llvm-size -B` 或 `llvm-size -A` 输出并结合板卡容量生成 FLASH/RAM/CCM 占用摘要
 */
export function parseLlvmSizeOutput(output: string, board: BoardSpec): MemoryUsageSummary {
  let flashUsedBytes = 0;
  let ramUsedBytes = 0;
  let ccmUsedBytes = 0;

  const lines = output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let parsedSysV = false;

  // 优先解析 SysV (`-A`) 分段表，兼容 Zephyr 无前导点段名（rom_start/text/rodata/datas/bss/noinit）
  const sysvRe = /^([A-Za-z_.][A-Za-z0-9_.-]*)\s+(\d+)\s+(\d+|0x[0-9a-fA-F]+)$/;
  for (const line of lines) {
    const m = line.match(sysvRe);
    if (!m) continue;
    const [, secName, sizeStr, addrStr] = m;
    if (
      secName === 'Total' ||
      secName === 'section' ||
      secName.startsWith('.debug') ||
      secName.startsWith('.comment') ||
      secName.startsWith('.ARM') ||
      secName.startsWith('.gnu')
    ) {
      continue;
    }
    const size = Number(sizeStr);
    const addr = addrStr.startsWith('0x') ? Number.parseInt(addrStr, 16) : Number(addrStr);
    if (!Number.isFinite(size) || size <= 0) continue;
    parsedSysV = true;

    const inFlash = addr >= board.flashBase && addr < board.flashBase + board.flashSizeBytes;
    const inCcm =
      board.ccmRamBase !== undefined &&
      board.ccmRamSizeBytes !== undefined &&
      addr >= board.ccmRamBase &&
      addr < board.ccmRamBase + board.ccmRamSizeBytes;
    const inRam = addr >= board.sramBase && addr < board.sramBase + board.sramSizeBytes;

    if (inFlash) {
      flashUsedBytes += size;
    } else if (inCcm) {
      ccmUsedBytes += size;
    } else if (inRam) {
      ramUsedBytes += size;
    } else if (secName === '.text' || secName === '.rodata') {
      flashUsedBytes += size;
    } else if (secName === '.bss' || secName === '.data') {
      ramUsedBytes += size;
    }
  }

  // 回退解析 Berkeley (`-B`) 摘要格式：`text data bss dec hex filename`
  if (!parsedSysV) {
    for (const line of lines) {
      const m = line.match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+[0-9a-fA-F]+\s+/);
      if (m) {
        const text = Number(m[1]);
        const data = Number(m[2]);
        const bss = Number(m[3]);
        flashUsedBytes = text + data;
        ramUsedBytes = data + bss;
        break;
      }
    }
  }

  const flashTotalBytes = board.flashSizeBytes;
  const ramTotalBytes = board.sramSizeBytes;
  const ccmTotalBytes = board.ccmRamSizeBytes ?? 0;

  return {
    flashUsedBytes,
    flashTotalBytes,
    flashPercent: Number(((flashUsedBytes / flashTotalBytes) * 100).toFixed(2)),
    ramUsedBytes,
    ramTotalBytes,
    ramPercent: Number(((ramUsedBytes / ramTotalBytes) * 100).toFixed(2)),
    ccmUsedBytes,
    ccmTotalBytes,
    ccmPercent: ccmTotalBytes === 0 ? 0 : Number(((ccmUsedBytes / ccmTotalBytes) * 100).toFixed(2)),
  };
}

/**
 * 静态安全校验 ARM Cortex-M 固件 ELF / BIN 向量表
 * - ELF：魔数、32-bit LE、EM_ARM、至少一个 PT_LOAD 段
 * - BIN：非空、>= 8B、不超 Flash 容量、Initial MSP 落在合法 SRAM、Reset_Handler 处于 Thumb 态且落在 Flash 区间
 */
export function validateFirmwareImage(
  binBytes: Uint8Array,
  elfBytes?: Uint8Array,
  boardSpec?: BoardSpec
): FirmwareValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const flashBase = boardSpec?.flashBase ?? 0x08000000;
  const flashSizeBytes = boardSpec?.flashSizeBytes ?? 2 * 1024 * 1024;
  const sramRegions = boardSpec?.validSramRegions ?? ALL_STM32_SRAM_REGIONS;

  // 1. 校验 ELF 头（仅当提供 ELF 文件时执行）
  if (elfBytes && elfBytes.byteLength > 0) {
    try {
      assertMagicBytes(elfBytes, 'elf', BUILD_OUTPUT_PATHS.zephyrElf);
      if (elfBytes.byteLength < 52) {
        errors.push(`ELF 文件头过短 (${elfBytes.byteLength}B < 52B)`);
      } else {
        const ev = new DataView(elfBytes.buffer, elfBytes.byteOffset, elfBytes.byteLength);
        if (ev.getUint32(0, true) !== ELF_MAGIC) {
          errors.push('ELF 魔数无效');
        }
        const elfClass = elfBytes[4];
        const elfData = elfBytes[5];
        const eMachine = ev.getUint16(18, true);
        const phoff = ev.getUint32(28, true);
        const phentsize = ev.getUint16(42, true);
        const phnum = ev.getUint16(44, true);

        if (elfClass !== 1 || elfData !== 1) {
          errors.push(`仅支持 32-bit Little-Endian ELF（实测 class=${elfClass}, data=${elfData}）`);
        }
        if (eMachine !== EM_ARM) {
          errors.push(`ELF 目标架构非 ARM（实测 e_machine=${eMachine}，期望 ${EM_ARM}）`);
        }
        let loadCount = 0;
        for (let i = 0; i < phnum; i++) {
          const off = phoff + i * phentsize;
          if (off + 4 <= elfBytes.byteLength && ev.getUint32(off, true) === PT_LOAD) {
            loadCount++;
          }
        }
        if (loadCount === 0) {
          errors.push('ELF 缺少可加载的 PT_LOAD 段');
        }
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  // 2. 校验 BIN 向量表
  let initialMsp = 0;
  let resetHandler = 0;
  if (binBytes.byteLength < 8) {
    errors.push(`BIN 镜像过小 (${binBytes.byteLength}B < 8B)，缺少 Cortex-M 初始向量表`);
  } else {
    if (binBytes.byteLength > flashSizeBytes) {
      errors.push(`BIN 镜像大小 (${binBytes.byteLength}B) 超出 Flash 容量 (${flashSizeBytes}B)`);
    }
    const bv = new DataView(binBytes.buffer, binBytes.byteOffset, binBytes.byteLength);
    initialMsp = bv.getUint32(0, true);
    resetHandler = bv.getUint32(4, true);

    if (initialMsp === 0 || initialMsp === 0xffffffff) {
      errors.push(`向量表 Initial MSP 非法: 0x${initialMsp.toString(16).padStart(8, '0')}`);
    } else {
      // Initial MSP 指向栈顶，允许等于 region.base + region.sizeBytes（所以用 msp - 4 校验区间）
      const mspValid = isAddressInSram((initialMsp - 4) >>> 0, 4, sramRegions);
      if (!mspValid) {
        errors.push(
          `向量表 Initial MSP (0x${initialMsp.toString(16).padStart(8, '0')}) 未落在合法 SRAM 区间`
        );
      }
      if ((initialMsp & 0x07) !== 0) {
        warnings.push(`向量表 Initial MSP (0x${initialMsp.toString(16).padStart(8, '0')}) 未按 AAPCS 8 字节对齐`);
      }
    }

    if ((resetHandler & 1) === 0) {
      errors.push(
        `向量表 Reset_Handler (0x${resetHandler.toString(16).padStart(8, '0')}) 缺少 Thumb 位 (bit0=1)`
      );
    }
    const resetPc = resetHandler & ~1;
    if (resetPc < flashBase || resetPc >= flashBase + flashSizeBytes) {
      errors.push(
        `向量表 Reset_Handler (0x${resetHandler.toString(16).padStart(8, '0')}) 越出 Flash 区间 [0x${flashBase.toString(16)}, 0x${(flashBase + flashSizeBytes).toString(16)})`
      );
    }
  }

  return {
    valid: errors.length === 0,
    initialMsp,
    resetHandler,
    flashBase,
    binSizeBytes: binBytes.byteLength,
    errors,
    warnings,
  };
}
