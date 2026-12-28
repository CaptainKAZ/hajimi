// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { WebHidCmsisDapDriver } from '../src/webhid-cmsis-dap.ts';

test('connectSwd clocks both line resets and all 16 idle bits before DP access', async () => {
  const driver = new WebHidCmsisDapDriver({ addEventListener() {} } as never);
  const sequences: Uint8Array[] = [];
  Object.assign(driver, {
    async dapCommand(cmd: Uint8Array) {
      if (cmd[0] === 0x12) sequences.push(cmd);
      if (cmd[0] === 0x05) return Uint8Array.of(0x05, 0, 7); // Stop at first DP access.
      return Uint8Array.of(cmd[0], cmd[0] === 0x02 ? 1 : 0);
    },
  });

  await assert.rejects(driver.connectSwd(950_000), /status=0x7/);
  const reset = Array(7).fill(0xff);
  assert.deepEqual(sequences, [
    Uint8Array.of(0x12, 144, ...reset, 0x9e, 0xe7, ...reset, 0, 0),
  ]);
});
