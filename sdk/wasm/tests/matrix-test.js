// SPDX-License-Identifier: Apache-2.0
import { DefaultMamboCoreAdapter } from './adapter.js';

export async function test() {
  const [board, app, jobs] = location.search.slice(1).split(',').map(decodeURIComponent);
  const samples = await (await fetch('./matrix.json')).json();
  const adapter = new DefaultMamboCoreAdapter({
    assetsBaseUrl: new URL('./assets/', location.href).href,
    fs: { getDirtyFiles: () => [], writeFile: async () => {} },
  });
  const result = await adapter.buildFirmware({
    board, app, jobs: Number(jobs), pristine: true,
    onLog: line => {
      for (const message of line.split('\n')) {
        if (/error:|CMake Error|Cannot find source|undefined symbol/i.test(message))
          console.error(message);
      }
    },
  }, new Map(Object.entries(samples[app])));
  if (!result.success || !result.binBytes?.length) throw Error(result.stdout.slice(-2400));
  console.log('LAB PASS', result.binBytes.length, result.durationMs);
  return { isolated: crossOriginIsolated };
}
