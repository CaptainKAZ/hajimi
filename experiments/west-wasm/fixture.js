// SPDX-License-Identifier: Apache-2.0
self.onmessage = async ({ data }) => {
  try {
    if (!['project', 'process-test', 'boards'].includes(data))
      throw Error('unexpected fixture');
    const { test } = await import('./' + data + '.js');
    self.postMessage({ isolated: crossOriginIsolated, result: await test() });
  } catch (e) {
    self.postMessage({ error: String(e) + ' ' + e.stack });
  }
};
