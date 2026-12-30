// SPDX-License-Identifier: Apache-2.0
import type { BuildOptions } from './types.ts';
import { parseCompilerDiagnostics } from '../../core/src/types.ts';

export function boardDiagnostics(app: string, output: string) {
  const path = (file: string) => file
    .replace(/^\/work\/mambo\/hajimi_app\//, () => app.replace(/\/$/, '') + '/')
    .replace(/^\/work\/(?:mambo\/)?/, '');
  const seen = new Set<string>();
  return parseCompilerDiagnostics(output, 'compile').map(d => ({
    ...d, file: path(d.file),
    notes: d.notes?.map(note => ({ ...note, file: path(note.file) })),
  })).filter(d => {
    const key = JSON.stringify(d);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export type BoardRequest = {
  board: string;
  app: string;
  files: Record<string, string>;
  overrides: Record<string, string>;
  flags: string[];
  pristine: boolean;
  family: boolean;
  sysbuild: boolean;
  dryRun: boolean;
  verbose: boolean;
  compressed: boolean;
  revision: string;
  seedHash?: string;
  jobs?: number;
};
type Result = {
  plan?: string;
  mode: 'seeded' | 'dry-run' | 'incremental' | 'full' | 'unchanged' | 'prewarmed';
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
  const flags: string[] = [...(options.cmakeArgs ?? [])];
  for (const arg of flags) {
    if (!/^-D[A-Za-z_][\w.-]*(?::[A-Za-z]+)?=/.test(arg) ||
        /^-D(?:CMAKE_(?:MAKE_PROGRAM|GENERATOR|TOOLCHAIN_FILE|EXPORT_COMPILE_COMMANDS)|ZEPHYR_BASE|BOARD|BOARD_ROOT|SOC_ROOT|DTS_ROOT|ZEPHYR_MODULES|EXTRA_ZEPHYR_MODULES|ZEPHYR_TOOLCHAIN_VARIANT|Zephyr_DIR|WEST_PYTHON(?:_PROPERTIES)?|GEN_KOBJECT_LIST)(?:[:=])/.test(arg))
      throw Error('Unsupported CMake argument ' + arg);
  }
  const level = options.optLevel && options.optLevel !== 'default'
    ? options.optLevel : options.debug ? 'Og' : undefined;
  if (level && !/^(Og|O0|O2|Os)$/.test(level)) throw Error('Invalid optimization level');
  if (level || options.debug) {
    if (!files['CMakeLists.txt']) throw Error('Missing application CMakeLists.txt');
    // Express overrides in CMake so Ninja, dependency tracking and the compilation
    // database all see the same command. Do not rewrite a compiled command in JS.
    const args = [level && '-' + level, options.debug && '-g'].filter(Boolean);
    const opts = options.optAll ? args : args.map((arg) =>
      '"$<$<STREQUAL:$<TARGET_PROPERTY:NAME>,app>:' + arg + '>"');
    files['CMakeLists.txt'] += '\nzephyr_compile_options(' + opts.join(' ') + ')\n';
  }
  // CMake keeps only the last -D for each key. Preserve explicit file lists.
  function appendFiles(key: string, paths: string[]) {
    const index = flags.map((arg) => arg.split(/[=:]/, 1)[0]).lastIndexOf('-D' + key);
    if (index >= 0) flags[index] += ';' + paths.join(';');
    else flags.push('-D' + key + '=' + paths.join(';'));
  }
  const conf = options.tracing ? ['/work/hajimi-tracing.conf'] : [];
  if (extraConf) {
    files['.hajimi-extra.conf'] = extraConf;
    conf.push('/work/mambo/hajimi_app/.hajimi-extra.conf');
  }
  if (conf.length) appendFiles('EXTRA_CONF_FILE', conf);
  if (extraOverlay) {
    files['.hajimi-extra.overlay'] = extraOverlay;
    appendFiles('EXTRA_DTC_OVERLAY_FILE', ['/work/mambo/hajimi_app/.hajimi-extra.overlay']);
  }
  return {
    board: options.board,
    // Scheduling policy belongs to the IDE, outside SDK and firmware cache keys.
    jobs: options.jobs ?? Math.min(globalThis.navigator?.hardwareConcurrency || 1, 16),
    app: options.app,
    overrides: patches,
    flags,
    files,
    family: true,
    sysbuild: Boolean(options.sysbuild),
    dryRun: Boolean(options.dryRun),
    verbose: Boolean(options.verbose),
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

  private building = false;
  private abort?: (reason: string) => void;

  cancel(): boolean {
    if (!this.abort) return false;
    this.abort('West build cancelled');
    return true;
  }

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

  build(url: string, project: BoardRequest, onLog?: (line: string) => void): Promise<Result> {
    if (this.building) return Promise.reject(new Error('West 构建正在进行，重复请求未排队。'));
    this.building = true;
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
          this.abort = fail;
          worker.onmessage = ({ data }: MessageEvent<Result | { progress: string }>) => {
            if ('progress' in data) onLog?.(data.progress);
            else if (data.error) reject(new Error(data.error));
            else resolve(data);
          };
          worker.onerror = (e) =>
            fail(e.message || 'Failed to load Board SDK Worker');
          worker.onmessageerror = () =>
            fail('Invalid Board SDK Worker message');
          worker.postMessage(starting ? { url, project } : project);
        }),
    );
    const finished = () => { this.abort = undefined; this.building = false; };
    this.queue = job.then(finished, finished);
    return job;
  }
}
