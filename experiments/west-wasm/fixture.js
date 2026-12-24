// SPDX-License-Identifier: Apache-2.0
self.onmessage = async ({ data }) => {
  try {
    if (
      !['project', 'process-test', 'boards', 'board-c', 'board-full'].includes(
        data,
      )
    )
      throw Error('unexpected fixture');
    const start = performance.now();
    const full = data === 'board-full';
    const { test } = await import('./' + (full ? 'board-c' : data) + '.js');
    const result = await test(full);
    self.postMessage({
      isolated: crossOriginIsolated,
      fixture: data,
      elapsedMs: Math.round(performance.now() - start),
      result,
    });
  } catch (e) {
    self.postMessage({ error: String(e) + ' ' + e.stack });
  }
};
