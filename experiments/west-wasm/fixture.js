// SPDX-License-Identifier: Apache-2.0
self.onmessage = async ({ data }) => {
  try {
    if (
      ![
        'project',
        'process-test',
        'boards',
        'board-c',
        'board-full',
        'board-full-4',
        'board-full-8',
        'board-full-16',
      ].includes(data)
    )
      throw Error('unexpected fixture');
    const start = performance.now();
    const jobs = Number(data.match(/^board-full-(\d+)$/)?.[1] ?? 1);
    const full = jobs > 1 || data === 'board-full';
    const { test } = await import('./' + (full ? 'board-c' : data) + '.js');
    const result = await test(full, jobs);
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
