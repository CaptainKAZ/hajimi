// SPDX-License-Identifier: Apache-2.0
import { parseDeviceTree, type DtsNode } from './dts-pinout-analyzer.ts';
import type { MemoryRegionSpec } from './build-analyzer.ts';

// Use the resolved Zephyr tree (including board and application overlays).
// Only directly addressed 32-bit regions are supported by the ELF32 analyzer.
export function zephyrMemoryRegions(dts: string, config = ''): MemoryRegionSpec[] {
  const regions: MemoryRegionSpec[] = [];
  const add = (name: string, base: number, sizeBytes: number, kind: 'flash' | 'ram') => {
    if (!Number.isSafeInteger(base) || !Number.isSafeInteger(sizeBytes) ||
        base < 0 || sizeBytes <= 0 || base + sizeBytes > 2 ** 32) return;
    if (regions.some(r => r.base < base + sizeBytes && base < r.base + r.sizeBytes)) return;
    if (regions.some(r => r.name === name)) name += '@' + base.toString(16);
    regions.push({ name, base, sizeBytes, kind });
  };
  const setting = (key: string) => Number(config.match(new RegExp('^CONFIG_' + key + '=(\\S+)', 'm'))?.[1]);
  const visit = (node: DtsNode) => {
    const props = node.properties;
    if (props.get('status')?.strings.some(s => s !== 'okay' && s !== 'ok')) return;
    const compatible = props.get('compatible')?.strings ?? [];
    const name = props.get('zephyr,memory-region')?.strings[0];
    const flash = compatible.includes('soc-nv-flash');
    // A bare zephyr,memory-region may be a controller aperture (e.g. EXTMEM).
    // Do not count the entire mapping as installed RAM.
    const ram = compatible.some(c => c === 'mmio-sram' || c === 'arm,itcm' ||
      c === 'arm,dtcm' || c.endsWith('-sram') || c.endsWith(',sram'));
    const cells = props.get('reg')?.cellGroups[0];
    if ((ram || flash) && cells?.length === 2) {
      add(name || (flash ? 'FLASH' : node.labels[0] || node.name), Number(cells[0]), Number(cells[1]),
          flash ? 'flash' : 'ram');
    }
    node.children.forEach(visit);
  };
  if (dts) visit(parseDeviceTree(dts).root);
  add('FLASH', setting('FLASH_BASE_ADDRESS'), setting('FLASH_SIZE') * 1024, 'flash');
  add('RAM', setting('SRAM_BASE_ADDRESS'), setting('SRAM_SIZE') * 1024, 'ram');
  return regions.sort((a, b) => a.base - b.base);
}
