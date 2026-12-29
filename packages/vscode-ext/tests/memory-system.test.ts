// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { zephyrMemoryRegions } from '../../core/src/zephyr-memory.ts';
import { readMemorySystem } from '../src/memory-system.ts';

test('DTS provides bank names, address zero, overlays and capacity without a board ID', () => {
  const regions = zephyrMemoryRegions(`/dts-v1/;
    / {
      itcm: memory@0 { compatible = "zephyr,memory-region", "mmio-sram";
        reg = <0 0x10000>; zephyr,memory-region = "ITCM"; };
      memory@90000000 { compatible = "zephyr,memory-region"; reg = <0x90000000 0x10000000>; };
      ram: memory@30000000 { compatible = "mmio-sram";
        reg = <0x30000000 0x4000>; zephyr,memory-region = "SRAM1"; };
      memory@30004000 { compatible = "mmio-sram";
        reg = <0x30004000 0x4000>; zephyr,memory-region = "SRAM2"; };
      memory@38000000 { compatible = "mmio-sram"; status = "disabled"; reg = <0x38000000 0x4000>; };
    };
    &ram { zephyr,memory-region = "DMA"; };`, 'CONFIG_FLASH_BASE_ADDRESS=0x8000000\nCONFIG_FLASH_SIZE=512');
  assert.deepEqual(regions.map(r => [r.name, r.base, r.sizeBytes]), [
    ['ITCM', 0, 65536], ['FLASH', 0x8000000, 524288], ['DMA', 0x30000000, 16384], ['SRAM2', 0x30004000, 16384],
  ]);
  assert.deepEqual(zephyrMemoryRegions(''), []);
});

test('Cortex-M7 cache, TCM, MPU and inaccessible registers', async () => {
  const words = new Map([
    [0xe000ed00, 0x411fc271], [0xe000ed14, 1 << 17], [0xe000ed78, 3],
    [0xe000ed84, 0], [0xe000ed80, (255 << 13) | (3 << 3) | 1],
    [0xe000ef90, (7 << 3) | 1], [0xe000ed90, 16 << 8], [0xe000ed94, 1],
    [0xe000ed98, 3], [0xe000ed9c, 0x24000003], [0xe000eda0, (3 << 16) | (16 << 1) | 1],
  ]);
  const rows = await readMemorySystem(async addr => {
    if (!words.has(addr)) throw Error('unavailable');
    return words.get(addr)!;
  });
  const status = (name: string) => rows.find(r => r.label === name)?.description;
  assert.equal(status('I-Cache'), '已启用');
  assert.match(status('D-Cache')!, /已关闭 · 32 KiB/);
  assert.equal(status('ITCM'), '已启用 · 64 KiB');
  assert.equal(status('DTCM'), '未知');
  assert.equal(status('MPU #3'), '0x24000000 – 0x2401FFFF');
  assert.match(status('区域属性')!, /写回/);
});

test('M4 uses Flash SVD field offsets and does not read M7 cache registers', async () => {
  const reads: number[] = [];
  const rows = await readMemorySystem(async addr => {
    reads.push(addr);
    return addr === 0xe000ed00 ? 0x410fc241 : addr === 0x40001000 ? 2 : 0;
  }, {
    address: 0x40001000, addressOffset: 0, access: 'read-only', size: 32, resetValue: 0, name: 'ACR',
    description: '', fields: [{ name: 'PRFTEN', description: '', bitOffset: 1, bitWidth: 1 }],
  });
  assert.equal(rows[0].description, '已启用');
  assert.deepEqual(reads, [0xe000ed00, 0x40001000, 0xe000ed90]);
});
