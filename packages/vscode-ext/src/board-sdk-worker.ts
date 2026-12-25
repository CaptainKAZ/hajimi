// SPDX-License-Identifier: Apache-2.0
import type { BuildOptions } from './types.ts';

export type BoardRequest = {
  board: string;
  app: string;
  files: Record<string, string>;
  overrides: Record<string, string>;
  flags: string[];
  pristine: boolean;
  family: boolean;
  sysbuild: boolean;
  compressed: boolean;
  revision: string;
};
type Result = {
  mode: 'incremental' | 'full' | 'unchanged' | 'prewarmed';
  outputs: Record<string, Uint8Array>;
  compiled: number;
  hits: number;
  ms: number;
  error?: string;
};

export function boardRequest(
  options: BuildOptions,
  appFiles: Record<string, string>,
  overrides: Record<string, string | Uint8Array>,
  extraConf: string | undefined,
  extraOverlay: string | undefined,
  revision: string,
): BoardRequest {
  const files = { ...appFiles };
  const patches: Record<string, string> = {};
  for (const [path, value] of Object.entries(overrides)) {
    const key = path.replace(/^\/+/, '').replace(/^(?:workspace|sdk)\//, '');
    const dest = /^(zephyr|modules|mambo)\//.test(key) ? key : 'mambo/' + key;
    patches[dest] =
      typeof value === 'string'
        ? value
        : new TextDecoder('utf-8', { fatal: true }).decode(value);
  }
  const flags: string[] = [];
  if (extraConf) {
    files['.hajimi-extra.conf'] = extraConf;
    flags.push('-DEXTRA_CONF_FILE=/work/mambo/hajimi_app/.hajimi-extra.conf');
  }
  if (extraOverlay) {
    files['.hajimi-extra.overlay'] = extraOverlay;
    flags.push(
      '-DEXTRA_DTC_OVERLAY_FILE=/work/mambo/hajimi_app/.hajimi-extra.overlay',
    );
  }
  return {
    board: options.board,
    app: options.app,
    overrides: patches,
    flags,
    files,
    family: true,
    sysbuild: Boolean(options.sysbuild),
    compressed: true,
    pristine: Boolean(options.pristine),
    revision,
  };
}

// One owner per adapter. Never issue overlapping requests to the same interpreter.
export class BoardSdkWorker {
  private worker?: Worker;
  private queue = Promise.resolve();
  private url = '';

  clear(): Promise<void> {
    const job = this.queue.then(async () => {
      this.worker?.terminate();
      this.worker = undefined;
      if (typeof indexedDB === 'undefined') return;
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.deleteDatabase('hajimi-ninja');
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
        req.onblocked = () => reject(new Error('Ninja cache in use'));
      });
    });
    this.queue = job.catch(() => {});
    return job;
  }

  build(url: string, project: BoardRequest): Promise<Result> {
    const job = this.queue.then(
      () =>
        new Promise<Result>((resolve, reject) => {
          const starting = !this.worker || this.url !== url;
          if (starting) {
            this.worker?.terminate();
            this.worker = new Worker(new URL('./bootstrap.js', url).href);
            this.url = url;
          }
          const worker = this.worker!;
          const fail = (message: string) => {
            worker.terminate();
            this.worker = undefined;
            reject(new Error(message));
          };
          worker.onmessage = ({ data }: MessageEvent<Result>) =>
            data.error ? reject(new Error(data.error)) : resolve(data);
          worker.onerror = (e) =>
            fail(e.message || 'Failed to load Board SDK Worker');
          worker.onmessageerror = () =>
            fail('Invalid Board SDK Worker message');
          worker.postMessage(starting ? { url, project } : project);
        }),
    );
    this.queue = job.then(
      () => {},
      () => {},
    );
    return job;
  }
}
