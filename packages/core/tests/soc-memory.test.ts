// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { generate, validateProfile } from '../../../scripts/build_soc_memory.mjs';
import { profiles } from '../src/soc-memory.generated.ts';

test('bundled SoC catalog follows YAML and rejects ambiguous routing and overlaps', () => {
  assert.equal(generate(), readFileSync(new URL('../src/soc-memory.generated.ts', import.meta.url), 'utf8').replaceAll('\r\n', '\n'));
  const p = profiles.stm32f407xx;
  const references = [{ title: 'Vendor manual', url: 'https://example.org/manual.pdf#page=3' }];
  validateProfile({ ...p, references }, 'other');
  for (const url of ['command:workbench.action.closeWindow', 'javascript:void(0)', 'file:///tmp/test']) {
    assert.throws(() => validateProfile({ ...p, references: [{ title: 'invalid', url }] }, 'bad'), /HTTPS/);
  }
  const bad = { ...p.routes.ahb, parent: 'ahb' };
  assert.throws(() => validateProfile({ ...p, routes: { ...p.routes, ahb: bad } }, 'bad'), /cycle/);
  assert.throws(() => validateProfile({ ...p, memory: { ...p.memory, EXTRA: p.memory.SRAM1 } }, 'bad'), /overlap/);
  assert.throws(() => validateProfile({ ...p, routes: {} }, 'bad'), /invalid bank/);
});
