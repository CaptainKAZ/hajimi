// SPDX-License-Identifier: Apache-2.0
import type { SvdRegister } from '../../core/src/svd-parser.ts';

export type MemoryRow = { label: string; description: string; tooltip: string };
const hex = (v: number) => '0x' + (v >>> 0).toString(16).padStart(8, '0').toUpperCase();

function attributes(rasr: number): string {
  const tex = (rasr >>> 19) & 7;
  const cb = (rasr >>> 16) & 3;
  const policy = ['不可缓存', '写回 · 写分配', '直写', '写回'];
  if (tex >= 4) return '内层' + policy[cb] + ' / 外层' + policy[tex & 3];
  return ['强序', '设备', '直写', '写回', '不可缓存', null, null, '写回 · 写分配', '设备'][tex * 4 + cb] ?? '未知策略';
}

// ARMv7-M SCB and MPU registers, per CMSIS core_cm4.h and core_cm7.h.
// Read only the currently selected descriptors. Never change CSSELR or MPU_RNR.
export async function readMemorySystem(read32: (address: number) => Promise<number>, acr?: SvdRegister): Promise<MemoryRow[]> {
  const rows: MemoryRow[] = [];
  const read = async (address: number) => {
    try { return (await read32(address)) >>> 0; } catch { return undefined; }
  };
  const add = (label: string, description: string, tooltip: string) => rows.push({ label, description, tooltip });
  const bit = (word: number | undefined, n: number) => word == null ? '未知' : word & (1 << n) ? '已启用' : '已关闭';
  const cpuid = await read(0xe000ed00);
  const part = cpuid == null ? 0 : (cpuid >>> 4) & 0xfff;
  if (part !== 0xc27 && part !== 0xc24) {
    add('CPU', cpuid == null ? '读取失败' : '尚不支持此内核', 'SCB.CPUID');
    return rows;
  }

  if (part === 0xc27) {
    const ccr = await read(0xe000ed14);
    const clidr = await read(0xe000ed78);
    const select = await read(0xe000ed84);
    const sizeId = select != null && select <= 1 ? await read(0xe000ed80) : undefined;
    for (const i of [1, 0]) {
      const kind = i ? 'I' : 'D';
      const present = clidr == null || Boolean(clidr & (1 << (1 - i)));
      let status = present ? bit(ccr, 16 + i) : '未实现';
      if (present && select === i && sizeId != null && sizeId !== 0) {
        const line = 16 << (sizeId & 7);
        const ways = 1 + ((sizeId >>> 3) & 1023);
        const sets = 1 + ((sizeId >>> 13) & 32767);
        status += ' · ' + (line * ways * sets / 1024) + ' KiB · ' + ways + ' 路 × ' + sets + ' 组 × ' + line + ' B';
      }
      add(kind + '-Cache', status, 'SCB.CCR · 仅当前 CSSELR 选中的缓存显示 CCSIDR 容量');
    }
    for (const [name, address] of [['ITCM', 0xe000ef90], ['DTCM', 0xe000ef94]] as const) {
      const reg = await read(address);
      const size = ((reg ?? 0) >>> 3) & 15;
      add(name, reg === undefined ? '未知' : !size ? '未实现' :
        bit(reg, 0) + (size >= 3 ? ' · ' + 2 ** (size - 1) + ' KiB' : ''), 'SCB.' + name + 'CR');
    }
  }

  if (acr && acr.access !== 'write-only') {
    const fields = acr.fields.filter(f => ['ARTEN', 'PRFTEN', 'ICEN', 'DCEN'].includes(f.name));
    if (fields.length) {
      const value = await read(acr.address);
      for (const field of fields) add('Flash · ' + field.name, bit(value, field.bitOffset), field.description);
    }
  }
  const type = await read(0xe000ed90);
  const count = ((type ?? 0) >>> 8) & 255;
  if (!count) {
    add('MPU', type == null ? '未知' : '未实现', 'MPU.TYPE');
    return rows;
  }
  const ctrl = await read(0xe000ed94);
  add('MPU', bit(ctrl, 0) + ' · ' + count + ' 个区域', 'MPU.CTRL');
  if (ctrl != null && (ctrl & 1)) {
    const number = await read(0xe000ed98);
    const base = await read(0xe000ed9c);
    const rasr = await read(0xe000eda0);
    const hint = '仅显示当前 RNR 选中的区域配置。子区屏蔽、区域优先级及内核设置可能改变实际策略。';
    const exponent = 1 + (((rasr ?? 0) >>> 1) & 31);
    if (number == null || number >= count || base == null || rasr == null) add('当前 MPU 区域', '未知', hint);
    else if (!(rasr & 1)) add('MPU #' + number, '区域未启用', hint);
    else if (exponent >= 5) {
      const size = 2 ** exponent;
      const start = Math.floor(base / size) * size;
      add('MPU #' + number, hex(start) + ' – ' + hex(start + size - 1), hint);
      add('区域属性', attributes(rasr) + (rasr & (1 << 18) ? ' · 共享' : ' · 非共享'),
        hint + ' RASR=' + hex(rasr));
    }
  }
  return rows;
}
