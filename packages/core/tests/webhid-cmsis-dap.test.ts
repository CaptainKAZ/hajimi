// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { WebHidCmsisDapDriver, type HidInputReportEventLike } from '../src/webhid-cmsis-dap.ts';

for (const ack of [0x01, 0x07]) {
  test(`connectSwd reads DPIDR before ABORT (ACK=${ack})`, async (t) => {
    const requests: number[][] = [];
    let receive: (event: HidInputReportEventLike) => void;
    const driver = new WebHidCmsisDapDriver({
      vendorId: 0, productId: 0, opened: true,
      async open() {},
      async close() {},
      addEventListener(_, listener) { receive = listener; },
      removeEventListener() {},
      async sendReport(reportId, data) {
        assert.ok(data instanceof Uint8Array);
        const command = data[0];
        let reply = [command, command === 0x02 ? 1 : 0];
        if (command === 0x12) requests.push([command]); // SWJ sequence
        if (command === 0x05) {
          const request = data[3];
          requests.push(Array.from(data.slice(0, request & 2 ? 4 : 8)));
          reply = [command, 1, 1];
          if (request === 0x02) {
            reply = ack === 1 ? [command, 1, ack, 0x77, 0x14, 0xa0, 0x2b] : [command, 0, ack];
          } else if (request === 0x06) {
            reply.push(0, 0, 0, 0xa0); // CTRL/STAT power-up acknowledgements
          }
        }
        receive({ reportId, data: new DataView(Uint8Array.from(reply).buffer) });
      },
    });
    await driver.open();
    t.after(() => driver.close());
    const expected = [[0x12], [0x05, 0, 1, 0x02]];
    if (ack === 1) {
      await driver.connectSwd();
      expected.push([0x05, 0, 1, 0x00, 0x1e, 0, 0, 0]);
      assert.deepEqual(requests.slice(0, 3), expected);
    } else {
      await assert.rejects(driver.connectSwd(), /req=0x2, status=0x7/);
      assert.deepEqual(requests, expected);
    }
  });
}
