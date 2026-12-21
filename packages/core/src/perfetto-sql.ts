// SPDX-License-Identifier: Apache-2.0
/**
 * 零依赖、纯 TypeScript 的 Google Perfetto `.pftrace` Protobuf 解码器与只读 PerfettoSQL 查询引擎。
 *
 * 供 HAJIMI Web IDE 的 `hajimi_trace_query` MCP 工具及离线测试直接对内存中的 `.pftrace`
 * 二进制流（含 Mode A/B/C 录制、导入的 `.pftrace`/`.SVDat` 及叠加的 ARES Plotter CSV 波形）
 * 执行标准只读 SQL 分析。
 *
 * 暴露标准关系表（8 张）：
 *   - slice       : TrackEvent BEGIN/END/INSTANT 切片（含 dur/depth/args_json）
 *   - sched_slice : Ftrace sched_switch 调度切片（按 CPU 配对计算 dur）
 *   - counter     : TrackEvent COUNTER 标量波形（含 SWD 监视变量与 Plotter CSV 通道）
 *   - thread      : 线程元数据 + 调度聚合 + 可选摘要中的 CPU%/栈水位
 *   - track       : TrackDescriptor 轨道清单
 *   - flow        : TrackEvent flow_ids 与 sched_waking->sched_switch 唤醒延迟
 *   - irq         : IRQ 统计（优先来自摘要，缺失时从 slice 自动统计）
 *   - hotspot     : CPU PC 采样热点函数统计
 */

export type SqlScalar = number | string | null;
export type SqlRow = Record<string, SqlScalar>;

export interface PerfettoSummaryHint {
  threads?: ReadonlyArray<{
    name: string;
    cpuPercent?: number;
    stackSize?: number;
    stackUsed?: number;
    stackPercent?: number;
    highRisk?: boolean;
  }>;
  hotspots?: ReadonlyArray<{
    name: string;
    samples: number;
    percent: number;
  }>;
  irqs?: ReadonlyArray<{
    irqNumber: number;
    name: string;
    count: number;
    percent?: number;
  }>;
}

export interface PerfettoTableSchema {
  name: string;
  columns: string[];
  rows: SqlRow[];
}

export interface PerfettoTraceDatabase {
  tables: Record<string, PerfettoTableSchema>;
  minTsNs: number;
  maxTsNs: number;
  packetCount: number;
}

export interface PerfettoSqlQueryOptions {
  /** 返回行数上限（默认 200，硬上限 1000） */
  maxRows?: number;
  /** 可选录制摘要，用于补充线程栈水位、CPU%、IRQ 与热点统计 */
  summary?: PerfettoSummaryHint;
}

export interface PerfettoSqlQueryResult {
  ok: true;
  sql: string;
  columns: string[];
  rows: SqlRow[];
  rowCount: number;
  totalRows: number;
  truncated: boolean;
  durationMs: number;
  availableTables: Array<{ name: string; rowCount: number }>;
}

const MAX_HARD_ROWS = 1000;
const DEFAULT_MAX_ROWS = 200;

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

// ==================== 1. 轻量级 Protobuf Wire 解码器 ====================

class ProtoReader {
  readonly buf: Uint8Array;
  private readonly dv: DataView;
  pos: number;
  readonly end: number;

  constructor(buf: Uint8Array, start = 0, end = buf.byteLength) {
    this.buf = buf;
    this.dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    this.pos = start;
    this.end = Math.min(end, buf.byteLength);
  }

  hasMore(): boolean {
    return this.pos < this.end;
  }

  readTag(): { fieldNumber: number; wireType: number } | null {
    if (this.pos >= this.end) return null;
    const tag = this.readVarintNumber();
    if (tag <= 0) return null;
    const wireType = tag & 0x7;
    const fieldNumber = Math.floor(tag / 8);
    if (fieldNumber <= 0) return null;
    return { fieldNumber, wireType };
  }

  readVarintBigInt(): bigint {
    let result = 0n;
    let shift = 0n;
    while (this.pos < this.end && shift < 70n) {
      const b = this.buf[this.pos++];
      result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result;
      shift += 7n;
    }
    return result;
  }

  readVarintNumber(): number {
    let result = 0;
    let multiplier = 1;
    let count = 0;
    while (this.pos < this.end && count < 10) {
      const b = this.buf[this.pos++];
      result += (b & 0x7f) * multiplier;
      if ((b & 0x80) === 0) return result;
      multiplier *= 128;
      count++;
    }
    return result;
  }

  readSignedVarintNumber(): number {
    const raw = this.readVarintBigInt();
    // 64-bit two's complement
    const signed = raw >= (1n << 63n) ? raw - (1n << 64n) : raw;
    return Number(signed);
  }

  readFixed64BigInt(): bigint {
    if (this.pos + 8 > this.end) {
      this.pos = this.end;
      return 0n;
    }
    const lo = BigInt(this.dv.getUint32(this.pos, true));
    const hi = BigInt(this.dv.getUint32(this.pos + 4, true));
    this.pos += 8;
    return (hi << 32n) | lo;
  }

  readFixed64Double(): number {
    if (this.pos + 8 > this.end) {
      this.pos = this.end;
      return 0;
    }
    const val = this.dv.getFloat64(this.pos, true);
    this.pos += 8;
    return val;
  }

  readFixed32(): number {
    if (this.pos + 4 > this.end) {
      this.pos = this.end;
      return 0;
    }
    const val = this.dv.getUint32(this.pos, true);
    this.pos += 4;
    return val;
  }

  readBytesSlice(): Uint8Array {
    const len = this.readVarintNumber();
    if (len <= 0 || this.pos >= this.end) return new Uint8Array(0);
    const sliceEnd = Math.min(this.pos + len, this.end);
    const out = this.buf.subarray(this.pos, sliceEnd);
    this.pos = sliceEnd;
    return out;
  }

  readString(): string {
    const bytes = this.readBytesSlice();
    if (bytes.byteLength === 0) return '';
    return utf8Decoder.decode(bytes);
  }

  skipField(wireType: number): void {
    switch (wireType) {
      case 0:
        this.readVarintBigInt();
        return;
      case 1:
        this.pos = Math.min(this.pos + 8, this.end);
        return;
      case 2: {
        const len = this.readVarintNumber();
        this.pos = Math.min(this.pos + Math.max(0, len), this.end);
        return;
      }
      case 5:
        this.pos = Math.min(this.pos + 4, this.end);
        return;
      default:
        // 不支持已废弃的 group wire type (3/4)，直接结束当前消息避免死循环
        this.pos = this.end;
        return;
    }
  }
}

// ==================== 2. `.pftrace` 解码为关系表 ====================

interface TrackMeta {
  uuid: string;
  parentUuid: string | null;
  name: string;
  kind: 'process' | 'thread' | 'counter' | 'custom';
  tid: number | null;
  pid: number | null;
  unit: string | null;
}

interface RawTrackEvent {
  tsNs: number;
  type: number; // 1=BEGIN, 2=END, 3=INSTANT, 4=COUNTER
  trackUuid: string;
  name: string;
  categories: string[];
  counterValue?: number;
  annotations: Record<string, SqlScalar | boolean>;
  flowIds: string[];
  terminatingFlowIds: string[];
}

interface RawSchedSwitch {
  tsNs: number;
  cpu: number;
  prevComm: string;
  prevPid: number;
  prevPrio: number;
  prevState: number;
  nextComm: string;
  nextPid: number;
  nextPrio: number;
}

interface RawSchedWaking {
  tsNs: number;
  cpu: number;
  comm: string;
  pid: number;
  prio: number;
  targetCpu: number;
}

function parseProcessTree(
  bytes: Uint8Array,
  threadNames: Map<number, { pid: number | null; name: string }>
): void {
  const r = new ProtoReader(bytes);
  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;
    if (tag.fieldNumber === 1 && tag.wireType === 2) {
      // Process { pid=1, cmdline=3 }
      const pr = new ProtoReader(r.readBytesSlice());
      let pid: number | null = null;
      let cmdline = '';
      while (pr.hasMore()) {
        const pt = pr.readTag();
        if (!pt) break;
        if (pt.fieldNumber === 1 && pt.wireType === 0) pid = pr.readSignedVarintNumber();
        else if (pt.fieldNumber === 3 && pt.wireType === 2 && !cmdline) cmdline = pr.readString();
        else pr.skipField(pt.wireType);
      }
      if (pid !== null && cmdline && !threadNames.has(pid)) {
        threadNames.set(pid, { pid, name: cmdline });
      }
    } else if (tag.fieldNumber === 2 && tag.wireType === 2) {
      // Thread { tid=1, tgid=3, name=5 }
      const tr = new ProtoReader(r.readBytesSlice());
      let tid: number | null = null;
      let tgid: number | null = null;
      let name = '';
      while (tr.hasMore()) {
        const tt = tr.readTag();
        if (!tt) break;
        if (tt.fieldNumber === 1 && tt.wireType === 0) tid = tr.readSignedVarintNumber();
        else if (tt.fieldNumber === 3 && tt.wireType === 0) tgid = tr.readSignedVarintNumber();
        else if (tt.fieldNumber === 5 && tt.wireType === 2) name = tr.readString();
        else tr.skipField(tt.wireType);
      }
      if (tid !== null) {
        const prev = threadNames.get(tid);
        threadNames.set(tid, {
          pid: tgid ?? prev?.pid ?? null,
          name: name || prev?.name || `tid_${tid}`,
        });
      }
    } else {
      r.skipField(tag.wireType);
    }
  }
}

function parseTrackDescriptor(
  bytes: Uint8Array,
  tracks: Map<string, TrackMeta>,
  threadNames: Map<number, { pid: number | null; name: string }>
): void {
  const r = new ProtoReader(bytes);
  let uuid = '';
  let parentUuid: string | null = null;
  let name = '';
  let kind: TrackMeta['kind'] = 'custom';
  let tid: number | null = null;
  let pid: number | null = null;
  let unit: string | null = null;

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;
    if (tag.fieldNumber === 1 && tag.wireType === 0) {
      uuid = r.readVarintBigInt().toString();
    } else if (tag.fieldNumber === 2 && tag.wireType === 2) {
      name = r.readString();
    } else if (tag.fieldNumber === 3 && tag.wireType === 2) {
      // ProcessDescriptor { pid=1, process_name=6 }
      kind = 'process';
      const pr = new ProtoReader(r.readBytesSlice());
      while (pr.hasMore()) {
        const pt = pr.readTag();
        if (!pt) break;
        if (pt.fieldNumber === 1 && pt.wireType === 0) pid = pr.readSignedVarintNumber();
        else if (pt.fieldNumber === 6 && pt.wireType === 2) {
          const pname = pr.readString();
          if (pname && !name) name = pname;
        } else pr.skipField(pt.wireType);
      }
    } else if (tag.fieldNumber === 4 && tag.wireType === 2) {
      // ThreadDescriptor { pid=1, tid=2, thread_name=5 }
      kind = 'thread';
      const tr = new ProtoReader(r.readBytesSlice());
      while (tr.hasMore()) {
        const tt = tr.readTag();
        if (!tt) break;
        if (tt.fieldNumber === 1 && tt.wireType === 0) pid = tr.readSignedVarintNumber();
        else if (tt.fieldNumber === 2 && tt.wireType === 0) tid = tr.readSignedVarintNumber();
        else if (tt.fieldNumber === 5 && tt.wireType === 2) {
          const tname = tr.readString();
          if (tname && !name) name = tname;
        } else tr.skipField(tt.wireType);
      }
    } else if (tag.fieldNumber === 5 && tag.wireType === 0) {
      parentUuid = r.readVarintBigInt().toString();
    } else if (tag.fieldNumber === 8 && tag.wireType === 2) {
      // CounterDescriptor { unit_name=6 }
      kind = 'counter';
      const cr = new ProtoReader(r.readBytesSlice());
      while (cr.hasMore()) {
        const ct = cr.readTag();
        if (!ct) break;
        if (ct.fieldNumber === 6 && ct.wireType === 2) unit = cr.readString();
        else cr.skipField(ct.wireType);
      }
    } else {
      r.skipField(tag.wireType);
    }
  }

  if (!uuid) return;
  const prev = tracks.get(uuid);
  tracks.set(uuid, {
    uuid,
    parentUuid: parentUuid ?? prev?.parentUuid ?? null,
    name: name || prev?.name || `track_${uuid}`,
    kind: kind !== 'custom' ? kind : prev?.kind ?? 'custom',
    tid: tid ?? prev?.tid ?? null,
    pid: pid ?? prev?.pid ?? null,
    unit: unit ?? prev?.unit ?? null,
  });

  if (tid !== null) {
    const existing = threadNames.get(tid);
    threadNames.set(tid, {
      pid: pid ?? existing?.pid ?? null,
      name: name || existing?.name || `tid_${tid}`,
    });
  }
}

function parseDebugAnnotation(bytes: Uint8Array): { key: string; value: SqlScalar | boolean } | null {
  const r = new ProtoReader(bytes);
  let key = '';
  let value: SqlScalar | boolean = null;
  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;
    if (tag.fieldNumber === 10 && tag.wireType === 2) {
      key = r.readString();
    } else if (tag.fieldNumber === 2 && tag.wireType === 0) {
      value = r.readVarintNumber() !== 0;
    } else if (tag.fieldNumber === 3 && tag.wireType === 0) {
      value = r.readVarintNumber();
    } else if (tag.fieldNumber === 4 && tag.wireType === 0) {
      value = r.readSignedVarintNumber();
    } else if (tag.fieldNumber === 5 && tag.wireType === 1) {
      value = r.readFixed64Double();
    } else if (tag.fieldNumber === 6 && tag.wireType === 2) {
      value = r.readString();
    } else if (tag.fieldNumber === 7 && tag.wireType === 0) {
      value = r.readVarintNumber();
    } else {
      r.skipField(tag.wireType);
    }
  }
  if (!key) return null;
  return { key, value };
}

function parseTrackEvent(bytes: Uint8Array, tsNs: number): RawTrackEvent {
  const r = new ProtoReader(bytes);
  let type = 0;
  let trackUuid = '0';
  let name = '';
  const categories: string[] = [];
  let counterValue: number | undefined;
  const annotations: Record<string, SqlScalar | boolean> = {};
  const flowIds: string[] = [];
  const terminatingFlowIds: string[] = [];

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;
    if (tag.fieldNumber === 4 && tag.wireType === 2) {
      const ann = parseDebugAnnotation(r.readBytesSlice());
      if (ann) annotations[ann.key] = ann.value;
    } else if (tag.fieldNumber === 9 && tag.wireType === 0) {
      type = r.readVarintNumber();
    } else if (tag.fieldNumber === 11 && tag.wireType === 0) {
      trackUuid = r.readVarintBigInt().toString();
    } else if (tag.fieldNumber === 22 && tag.wireType === 2) {
      categories.push(r.readString());
    } else if (tag.fieldNumber === 23 && tag.wireType === 2) {
      name = r.readString();
    } else if (tag.fieldNumber === 30 && tag.wireType === 0) {
      counterValue = r.readSignedVarintNumber();
    } else if (tag.fieldNumber === 44 && tag.wireType === 1) {
      counterValue = r.readFixed64Double();
    } else if (tag.fieldNumber === 47 && tag.wireType === 1) {
      flowIds.push(r.readFixed64BigInt().toString());
    } else if (tag.fieldNumber === 47 && tag.wireType === 2) {
      // packed fixed64
      const sub = new ProtoReader(r.readBytesSlice());
      while (sub.hasMore()) flowIds.push(sub.readFixed64BigInt().toString());
    } else if (tag.fieldNumber === 48 && tag.wireType === 1) {
      terminatingFlowIds.push(r.readFixed64BigInt().toString());
    } else if (tag.fieldNumber === 48 && tag.wireType === 2) {
      const sub = new ProtoReader(r.readBytesSlice());
      while (sub.hasMore()) terminatingFlowIds.push(sub.readFixed64BigInt().toString());
    } else {
      r.skipField(tag.wireType);
    }
  }

  return {
    tsNs,
    type,
    trackUuid,
    name,
    categories,
    counterValue,
    annotations,
    flowIds,
    terminatingFlowIds,
  };
}

function parseFtraceEventBundle(
  bytes: Uint8Array,
  packetTsNs: number,
  schedSwitches: RawSchedSwitch[],
  schedWakings: RawSchedWaking[]
): void {
  const r = new ProtoReader(bytes);
  let cpu = 0;
  const eventSlices: Uint8Array[] = [];

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;
    if (tag.fieldNumber === 1 && tag.wireType === 0) {
      cpu = r.readVarintNumber();
    } else if (tag.fieldNumber === 2 && tag.wireType === 2) {
      eventSlices.push(r.readBytesSlice());
    } else {
      r.skipField(tag.wireType);
    }
  }

  for (const evBytes of eventSlices) {
    const er = new ProtoReader(evBytes);
    let evTsNs = packetTsNs;
    let swBytes: Uint8Array | null = null;
    let wkBytes: Uint8Array | null = null;

    while (er.hasMore()) {
      const et = er.readTag();
      if (!et) break;
      if (et.fieldNumber === 1 && et.wireType === 0) {
        evTsNs = er.readVarintNumber();
      } else if (et.fieldNumber === 4 && et.wireType === 2) {
        swBytes = er.readBytesSlice();
      } else if (et.fieldNumber === 20 && et.wireType === 2) {
        wkBytes = er.readBytesSlice();
      } else {
        er.skipField(et.wireType);
      }
    }

    if (swBytes) {
      const sr = new ProtoReader(swBytes);
      let prevComm = '';
      let prevPid = 0;
      let prevPrio = 0;
      let prevState = 0;
      let nextComm = '';
      let nextPid = 0;
      let nextPrio = 0;
      while (sr.hasMore()) {
        const st = sr.readTag();
        if (!st) break;
        if (st.fieldNumber === 1 && st.wireType === 2) prevComm = sr.readString();
        else if (st.fieldNumber === 2 && st.wireType === 0) prevPid = sr.readSignedVarintNumber();
        else if (st.fieldNumber === 3 && st.wireType === 0) prevPrio = sr.readSignedVarintNumber();
        else if (st.fieldNumber === 4 && st.wireType === 0) prevState = sr.readSignedVarintNumber();
        else if (st.fieldNumber === 5 && st.wireType === 2) nextComm = sr.readString();
        else if (st.fieldNumber === 6 && st.wireType === 0) nextPid = sr.readSignedVarintNumber();
        else if (st.fieldNumber === 7 && st.wireType === 0) nextPrio = sr.readSignedVarintNumber();
        else sr.skipField(st.wireType);
      }
      schedSwitches.push({
        tsNs: evTsNs,
        cpu,
        prevComm,
        prevPid,
        prevPrio,
        prevState,
        nextComm,
        nextPid,
        nextPrio,
      });
    }

    if (wkBytes) {
      const wr = new ProtoReader(wkBytes);
      let comm = '';
      let pid = 0;
      let prio = 0;
      let targetCpu = cpu;
      while (wr.hasMore()) {
        const wt = wr.readTag();
        if (!wt) break;
        if (wt.fieldNumber === 1 && wt.wireType === 2) comm = wr.readString();
        else if (wt.fieldNumber === 2 && wt.wireType === 0) pid = wr.readSignedVarintNumber();
        else if (wt.fieldNumber === 3 && wt.wireType === 0) prio = wr.readSignedVarintNumber();
        else if (wt.fieldNumber === 5 && wt.wireType === 0) targetCpu = wr.readSignedVarintNumber();
        else wr.skipField(wt.wireType);
      }
      schedWakings.push({
        tsNs: evTsNs,
        cpu,
        comm,
        pid,
        prio,
        targetCpu,
      });
    }
  }
}

/**
 * 将 `.pftrace` 二进制流解码为可供 SQL 查询的内存关系表集合。
 */
export function decodePerfettoTraceToTables(
  pftraceBytes: Uint8Array,
  summary?: PerfettoSummaryHint
): PerfettoTraceDatabase {
  const tracks = new Map<string, TrackMeta>();
  const threadNames = new Map<number, { pid: number | null; name: string }>();
  const trackEvents: RawTrackEvent[] = [];
  const schedSwitches: RawSchedSwitch[] = [];
  const schedWakings: RawSchedWaking[] = [];

  let packetCount = 0;
  let minTsNs = Number.POSITIVE_INFINITY;
  let maxTsNs = 0;

  const root = new ProtoReader(pftraceBytes);
  while (root.hasMore()) {
    const tag = root.readTag();
    if (!tag) break;
    if (tag.fieldNumber !== 1 || tag.wireType !== 2) {
      root.skipField(tag.wireType);
      continue;
    }
    const packetBytes = root.readBytesSlice();
    packetCount++;

    const pr = new ProtoReader(packetBytes);
    let tsNs = 0;
    let hasTs = false;
    let trackEventBytes: Uint8Array | null = null;
    let ftraceBytes: Uint8Array | null = null;

    while (pr.hasMore()) {
      const pt = pr.readTag();
      if (!pt) break;
      if (pt.fieldNumber === 8 && pt.wireType === 0) {
        tsNs = pr.readVarintNumber();
        hasTs = true;
      } else if (pt.fieldNumber === 2 && pt.wireType === 2) {
        parseProcessTree(pr.readBytesSlice(), threadNames);
      } else if (pt.fieldNumber === 60 && pt.wireType === 2) {
        parseTrackDescriptor(pr.readBytesSlice(), tracks, threadNames);
      } else if (pt.fieldNumber === 11 && pt.wireType === 2) {
        trackEventBytes = pr.readBytesSlice();
      } else if (pt.fieldNumber === 1 && pt.wireType === 2) {
        ftraceBytes = pr.readBytesSlice();
      } else {
        pr.skipField(pt.wireType);
      }
    }

    if (hasTs) {
      if (tsNs < minTsNs) minTsNs = tsNs;
      if (tsNs > maxTsNs) maxTsNs = tsNs;
    }

    if (trackEventBytes) {
      trackEvents.push(parseTrackEvent(trackEventBytes, tsNs));
    }
    if (ftraceBytes) {
      parseFtraceEventBundle(ftraceBytes, tsNs, schedSwitches, schedWakings);
    }
  }

  for (const sw of schedSwitches) {
    if (sw.tsNs < minTsNs) minTsNs = sw.tsNs;
    if (sw.tsNs > maxTsNs) maxTsNs = sw.tsNs;
    if (sw.prevPid >= 0 && sw.prevComm) {
      const existing = threadNames.get(sw.prevPid);
      if (!existing || existing.name.startsWith('tid_')) {
        threadNames.set(sw.prevPid, { pid: existing?.pid ?? null, name: sw.prevComm });
      }
    }
    if (sw.nextPid >= 0 && sw.nextComm) {
      const existing = threadNames.get(sw.nextPid);
      if (!existing || existing.name.startsWith('tid_')) {
        threadNames.set(sw.nextPid, { pid: existing?.pid ?? null, name: sw.nextComm });
      }
    }
  }
  for (const wk of schedWakings) {
    if (wk.tsNs < minTsNs) minTsNs = wk.tsNs;
    if (wk.tsNs > maxTsNs) maxTsNs = wk.tsNs;
    if (wk.pid >= 0 && wk.comm && !threadNames.has(wk.pid)) {
      threadNames.set(wk.pid, { pid: null, name: wk.comm });
    }
  }

  if (!Number.isFinite(minTsNs)) minTsNs = 0;

  // ---- 构建 slice / counter / flow 表 ----
  const sliceRows: SqlRow[] = [];
  const counterRows: SqlRow[] = [];
  const flowRows: SqlRow[] = [];

  interface OpenSlice {
    id: number;
    ts: number;
    name: string;
    category: string;
    trackUuid: string;
    trackName: string;
    tid: number | null;
    threadName: string | null;
    depth: number;
    argsJson: string | null;
  }

  const openStacks = new Map<string, OpenSlice[]>();
  const flowSources = new Map<string, { ts: number; name: string; trackName: string }>();

  let nextSliceId = 1;
  let nextCounterId = 1;
  let nextFlowId = 1;

  for (const ev of trackEvents) {
    const tMeta = tracks.get(ev.trackUuid);
    const trackName = tMeta?.name ?? `track_${ev.trackUuid}`;
    const tid = tMeta?.tid ?? null;
    const threadName = tid !== null ? threadNames.get(tid)?.name ?? trackName : null;
    const category = ev.categories.join(',');
    const hasAnn = Object.keys(ev.annotations).length > 0;
    const argsJson = hasAnn ? JSON.stringify(ev.annotations) : null;

    for (const fid of ev.flowIds) {
      flowSources.set(fid, { ts: ev.tsNs, name: ev.name || trackName, trackName });
    }
    for (const tfid of ev.terminatingFlowIds) {
      const src = flowSources.get(tfid);
      if (src) {
        flowRows.push({
          id: nextFlowId++,
          flow_id: tfid,
          src_ts: src.ts,
          dst_ts: ev.tsNs,
          latency_ns: Math.max(0, ev.tsNs - src.ts),
          src_name: src.name,
          dst_name: ev.name || trackName,
          src_track: src.trackName,
          dst_track: trackName,
        });
      }
    }

    if (ev.type === 4) {
      // TYPE_COUNTER
      counterRows.push({
        id: nextCounterId++,
        ts: ev.tsNs,
        track_uuid: ev.trackUuid,
        track_name: trackName,
        unit: tMeta?.unit ?? null,
        value: ev.counterValue ?? 0,
      });
      continue;
    }

    if (ev.type === 1) {
      // TYPE_SLICE_BEGIN
      let stack = openStacks.get(ev.trackUuid);
      if (!stack) {
        stack = [];
        openStacks.set(ev.trackUuid, stack);
      }
      const open: OpenSlice = {
        id: nextSliceId++,
        ts: ev.tsNs,
        name: ev.name || trackName,
        category,
        trackUuid: ev.trackUuid,
        trackName,
        tid,
        threadName,
        depth: stack.length,
        argsJson,
      };
      stack.push(open);
    } else if (ev.type === 2) {
      // TYPE_SLICE_END
      const stack = openStacks.get(ev.trackUuid);
      const open = stack?.pop();
      if (open) {
        const dur = Math.max(0, ev.tsNs - open.ts);
        sliceRows.push({
          id: open.id,
          ts: open.ts,
          dur,
          end_ts: open.ts + dur,
          name: open.name,
          category: open.category,
          track_uuid: open.trackUuid,
          track_name: open.trackName,
          tid: open.tid,
          thread_name: open.threadName,
          depth: open.depth,
          event_type: 'slice',
          args_json: open.argsJson,
        });
      }
    } else if (ev.type === 3) {
      // TYPE_INSTANT
      sliceRows.push({
        id: nextSliceId++,
        ts: ev.tsNs,
        dur: 0,
        end_ts: ev.tsNs,
        name: ev.name || trackName,
        category,
        track_uuid: ev.trackUuid,
        track_name: trackName,
        tid,
        thread_name: threadName,
        depth: openStacks.get(ev.trackUuid)?.length ?? 0,
        event_type: 'instant',
        args_json: argsJson,
      });
    }
  }

  // 未显式闭合的 BEGIN 切片用 maxTsNs 兜底闭合
  for (const stack of openStacks.values()) {
    while (stack.length > 0) {
      const open = stack.pop()!;
      const dur = Math.max(0, maxTsNs - open.ts);
      sliceRows.push({
        id: open.id,
        ts: open.ts,
        dur,
        end_ts: open.ts + dur,
        name: open.name,
        category: open.category,
        track_uuid: open.trackUuid,
        track_name: open.trackName,
        tid: open.tid,
        thread_name: open.threadName,
        depth: open.depth,
        event_type: 'slice_unclosed',
        args_json: open.argsJson,
      });
    }
  }
  sliceRows.sort((a, b) => Number(a.ts) - Number(b.ts) || Number(a.id) - Number(b.id));

  // ---- 构建 sched_slice 表与唤醒延迟 flow ----
  schedSwitches.sort((a, b) => a.tsNs - b.tsNs);
  schedWakings.sort((a, b) => a.tsNs - b.tsNs);

  const schedSliceRows: SqlRow[] = [];
  const activeByCpu = new Map<
    number,
    { ts: number; tid: number; name: string; prio: number }
  >();
  const threadSchedStats = new Map<number, { slices: number; totalDurNs: number }>();
  const pendingWakingByPid = new Map<number, RawSchedWaking>();

  let wakingIdx = 0;
  let nextSchedId = 1;

  for (const sw of schedSwitches) {
    while (wakingIdx < schedWakings.length && schedWakings[wakingIdx].tsNs <= sw.tsNs) {
      const wk = schedWakings[wakingIdx++];
      pendingWakingByPid.set(wk.pid, wk);
    }

    const prevRunning = activeByCpu.get(sw.cpu);
    if (prevRunning) {
      const dur = Math.max(0, sw.tsNs - prevRunning.ts);
      schedSliceRows.push({
        id: nextSchedId++,
        ts: prevRunning.ts,
        dur,
        end_ts: prevRunning.ts + dur,
        cpu: sw.cpu,
        tid: prevRunning.tid,
        thread_name: prevRunning.name,
        prev_state: sw.prevState,
        prio: prevRunning.prio,
      });
      const stat = threadSchedStats.get(prevRunning.tid) ?? { slices: 0, totalDurNs: 0 };
      stat.slices++;
      stat.totalDurNs += dur;
      threadSchedStats.set(prevRunning.tid, stat);
    }

    const pendingWk = pendingWakingByPid.get(sw.nextPid);
    if (pendingWk) {
      pendingWakingByPid.delete(sw.nextPid);
      flowRows.push({
        id: nextFlowId++,
        flow_id: `wake_${pendingWk.pid}_${pendingWk.tsNs}`,
        src_ts: pendingWk.tsNs,
        dst_ts: sw.tsNs,
        latency_ns: Math.max(0, sw.tsNs - pendingWk.tsNs),
        src_name: `sched_waking:${pendingWk.comm || sw.nextComm}`,
        dst_name: `sched_switch:${sw.nextComm}`,
        src_track: `cpu_${pendingWk.cpu}`,
        dst_track: `cpu_${sw.cpu}`,
      });
    }

    activeByCpu.set(sw.cpu, {
      ts: sw.tsNs,
      tid: sw.nextPid,
      name: sw.nextComm || threadNames.get(sw.nextPid)?.name || `tid_${sw.nextPid}`,
      prio: sw.nextPrio,
    });
  }

  // ---- 构建 thread 表 ----
  const summaryThreadByName = new Map<string, NonNullable<PerfettoSummaryHint['threads']>[number]>();
  for (const st of summary?.threads ?? []) {
    summaryThreadByName.set(st.name, st);
  }
  const seenSummaryNames = new Set<string>();
  const threadRows: SqlRow[] = [];

  for (const [tid, meta] of threadNames.entries()) {
    const stat = threadSchedStats.get(tid) ?? { slices: 0, totalDurNs: 0 };
    const st = summaryThreadByName.get(meta.name);
    if (st) seenSummaryNames.add(st.name);
    threadRows.push({
      tid,
      pid: meta.pid,
      name: meta.name,
      cpu_percent: st?.cpuPercent ?? null,
      stack_size: st?.stackSize ?? null,
      stack_used: st?.stackUsed ?? null,
      stack_percent: st?.stackPercent ?? null,
      high_risk: st ? (st.highRisk ? 1 : 0) : null,
      sched_slices: stat.slices,
      total_sched_dur_ns: stat.totalDurNs,
    });
  }
  for (const st of summary?.threads ?? []) {
    if (seenSummaryNames.has(st.name)) continue;
    threadRows.push({
      tid: null,
      pid: null,
      name: st.name,
      cpu_percent: st.cpuPercent ?? null,
      stack_size: st.stackSize ?? null,
      stack_used: st.stackUsed ?? null,
      stack_percent: st.stackPercent ?? null,
      high_risk: st.highRisk ? 1 : 0,
      sched_slices: 0,
      total_sched_dur_ns: 0,
    });
  }

  // ---- 构建 track 表 ----
  const trackRows: SqlRow[] = Array.from(tracks.values()).map((t) => ({
    uuid: t.uuid,
    parent_uuid: t.parentUuid,
    name: t.name,
    kind: t.kind,
    tid: t.tid,
    pid: t.pid,
    unit: t.unit,
  }));

  // ---- 构建 irq 表 ----
  const irqRows: SqlRow[] = [];
  if (summary?.irqs && summary.irqs.length > 0) {
    for (const q of summary.irqs) {
      irqRows.push({
        irq_number: q.irqNumber,
        name: q.name,
        count: q.count,
        percent: q.percent ?? null,
      });
    }
  } else {
    const irqCounts = new Map<string, number>();
    let totalIrq = 0;
    for (const s of sliceRows) {
      const cat = String(s.category ?? '').toLowerCase();
      const tname = String(s.track_name ?? '').toLowerCase();
      if (cat.includes('irq') || tname.includes('irq')) {
        const key = String(s.name ?? 'IRQ');
        irqCounts.set(key, (irqCounts.get(key) ?? 0) + 1);
        totalIrq++;
      }
    }
    for (const [name, count] of irqCounts.entries()) {
      const numMatch = /(?:#|irq\s*[_#]?)(\d+)/i.exec(name);
      irqRows.push({
        irq_number: numMatch ? Number(numMatch[1]) : null,
        name,
        count,
        percent: totalIrq > 0 ? Number(((count * 100) / totalIrq).toFixed(2)) : 0,
      });
    }
  }

  // ---- 构建 hotspot 表 ----
  const hotspotRows: SqlRow[] = [];
  if (summary?.hotspots && summary.hotspots.length > 0) {
    for (const h of summary.hotspots) {
      hotspotRows.push({
        name: h.name,
        samples: h.samples,
        percent: h.percent,
      });
    }
  } else {
    const counts = new Map<string, number>();
    let total = 0;
    for (const s of sliceRows) {
      const cat = String(s.category ?? '').toLowerCase();
      if (cat.includes('sample') || cat.includes('hotspot') || cat.includes('pc')) {
        const key = String(s.name ?? '');
        if (!key) continue;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        total++;
      }
    }
    for (const [name, samples] of counts.entries()) {
      hotspotRows.push({
        name,
        samples,
        percent: total > 0 ? Number(((samples * 100) / total).toFixed(2)) : 0,
      });
    }
    hotspotRows.sort((a, b) => Number(b.samples) - Number(a.samples));
  }

  const tables: Record<string, PerfettoTableSchema> = {
    slice: {
      name: 'slice',
      columns: [
        'id',
        'ts',
        'dur',
        'end_ts',
        'name',
        'category',
        'track_uuid',
        'track_name',
        'tid',
        'thread_name',
        'depth',
        'event_type',
        'args_json',
      ],
      rows: sliceRows,
    },
    sched_slice: {
      name: 'sched_slice',
      columns: ['id', 'ts', 'dur', 'end_ts', 'cpu', 'tid', 'thread_name', 'prev_state', 'prio'],
      rows: schedSliceRows,
    },
    counter: {
      name: 'counter',
      columns: ['id', 'ts', 'track_uuid', 'track_name', 'unit', 'value'],
      rows: counterRows,
    },
    thread: {
      name: 'thread',
      columns: [
        'tid',
        'pid',
        'name',
        'cpu_percent',
        'stack_size',
        'stack_used',
        'stack_percent',
        'high_risk',
        'sched_slices',
        'total_sched_dur_ns',
      ],
      rows: threadRows,
    },
    track: {
      name: 'track',
      columns: ['uuid', 'parent_uuid', 'name', 'kind', 'tid', 'pid', 'unit'],
      rows: trackRows,
    },
    flow: {
      name: 'flow',
      columns: ['id', 'flow_id', 'src_ts', 'dst_ts', 'latency_ns', 'src_name', 'dst_name', 'src_track', 'dst_track'],
      rows: flowRows,
    },
    irq: {
      name: 'irq',
      columns: ['irq_number', 'name', 'count', 'percent'],
      rows: irqRows,
    },
    hotspot: {
      name: 'hotspot',
      columns: ['name', 'samples', 'percent'],
      rows: hotspotRows,
    },
  };

  return { tables, minTsNs, maxTsNs, packetCount };
}

// ==================== 3. 零依赖只读 SQL 词法/语法分析与执行引擎 ====================

type TokenKind = 'word' | 'number' | 'string' | 'op' | 'punct' | 'eof';

interface Token {
  kind: TokenKind;
  value: string;
  upper: string;
  pos: number;
}

const READONLY_FORBIDDEN_KEYWORDS = new Set([
  'INSERT',
  'UPDATE',
  'DELETE',
  'DROP',
  'ALTER',
  'CREATE',
  'REPLACE',
  'TRUNCATE',
  'ATTACH',
  'DETACH',
  'PRAGMA',
  'VACUUM',
  'REINDEX',
]);

function tokenizeSql(sql: string): Token[] {
  const tokens: Token[] = [];
  const len = sql.length;
  let i = 0;

  while (i < len) {
    const ch = sql[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    // 单行注释 --
    if (ch === '-' && sql[i + 1] === '-') {
      i += 2;
      while (i < len && sql[i] !== '\n') i++;
      continue;
    }
    // 块注释 /* ... */
    if (ch === '/' && sql[i + 1] === '*') {
      i += 2;
      while (i < len && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    // 字符串字面量 '...'
    if (ch === "'") {
      const start = i++;
      let val = '';
      while (i < len) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          val += "'";
          i += 2;
        } else if (sql[i] === "'") {
          i++;
          break;
        } else {
          val += sql[i++];
        }
      }
      tokens.push({ kind: 'string', value: val, upper: val.toUpperCase(), pos: start });
      continue;
    }
    // 引号标识符 "..." 或 `...`
    if (ch === '"' || ch === '`') {
      const quote = ch;
      const start = i++;
      let val = '';
      while (i < len && sql[i] !== quote) {
        val += sql[i++];
      }
      if (sql[i] === quote) i++;
      tokens.push({ kind: 'word', value: val, upper: val.toUpperCase(), pos: start });
      continue;
    }
    // 数字
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(sql[i + 1] ?? ''))) {
      const start = i;
      if (ch === '0' && (sql[i + 1] === 'x' || sql[i + 1] === 'X')) {
        i += 2;
        while (i < len && /[0-9a-fA-F]/.test(sql[i])) i++;
      } else {
        while (i < len && /[0-9]/.test(sql[i])) i++;
        if (sql[i] === '.') {
          i++;
          while (i < len && /[0-9]/.test(sql[i])) i++;
        }
        if (sql[i] === 'e' || sql[i] === 'E') {
          i++;
          if (sql[i] === '+' || sql[i] === '-') i++;
          while (i < len && /[0-9]/.test(sql[i])) i++;
        }
      }
      const raw = sql.slice(start, i);
      tokens.push({ kind: 'number', value: raw, upper: raw.toUpperCase(), pos: start });
      continue;
    }
    // 标识符 / 关键字
    if (/[a-zA-Z_]/.test(ch)) {
      const start = i++;
      while (i < len && /[a-zA-Z0-9_$]/.test(sql[i])) i++;
      const raw = sql.slice(start, i);
      tokens.push({ kind: 'word', value: raw, upper: raw.toUpperCase(), pos: start });
      continue;
    }
    // 双字符操作符
    const two = sql.slice(i, i + 2);
    if (two === '<=' || two === '>=' || two === '!=' || two === '<>' || two === '||') {
      tokens.push({ kind: 'op', value: two, upper: two, pos: i });
      i += 2;
      continue;
    }
    if ('=<>+-*/%'.includes(ch)) {
      tokens.push({ kind: 'op', value: ch, upper: ch, pos: i });
      i++;
      continue;
    }
    if ('(),.;'.includes(ch)) {
      tokens.push({ kind: 'punct', value: ch, upper: ch, pos: i });
      i++;
      continue;
    }
    throw new Error(`SQL 词法错误（位置 ${i}）：无法识别字符 "${ch}"`);
  }

  tokens.push({ kind: 'eof', value: '', upper: '', pos: len });
  return tokens;
}

type ExprNode =
  | { type: 'literal'; value: SqlScalar }
  | { type: 'column'; table?: string; name: string }
  | { type: 'star'; table?: string }
  | { type: 'unary'; op: 'NOT' | '-'; expr: ExprNode }
  | { type: 'binary'; op: string; left: ExprNode; right: ExprNode }
  | { type: 'is_null'; expr: ExprNode; negated: boolean }
  | { type: 'in'; expr: ExprNode; list: ExprNode[]; negated: boolean }
  | { type: 'between'; expr: ExprNode; low: ExprNode; high: ExprNode; negated: boolean }
  | { type: 'func'; name: string; distinct: boolean; args: ExprNode[] }
  | { type: 'case'; whens: Array<{ cond: ExprNode; result: ExprNode }>; elseExpr?: ExprNode };

interface SelectItem {
  expr: ExprNode;
  alias?: string;
  rawLabel: string;
}

interface TableRef {
  tableName: string;
  alias: string;
}

interface JoinClause {
  kind: 'INNER' | 'LEFT';
  ref: TableRef;
  on: ExprNode;
}

interface OrderByItem {
  expr: ExprNode;
  direction: 'ASC' | 'DESC';
}

interface SelectAst {
  distinct: boolean;
  items: SelectItem[];
  from?: TableRef;
  joins: JoinClause[];
  where?: ExprNode;
  groupBy: ExprNode[];
  having?: ExprNode;
  orderBy: OrderByItem[];
  limit?: number;
  offset?: number;
}

const AGGREGATE_FUNCS = new Set(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX']);

const CLAUSE_STOP_WORDS = new Set([
  'FROM',
  'WHERE',
  'GROUP',
  'HAVING',
  'ORDER',
  'LIMIT',
  'OFFSET',
  'INNER',
  'LEFT',
  'RIGHT',
  'JOIN',
  'ON',
  'ASC',
  'DESC',
  'AND',
  'OR',
  'THEN',
  'WHEN',
  'ELSE',
  'END',
]);

class SqlParser {
  private readonly tokens: Token[];
  private idx = 0;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  peek(offset = 0): Token {
    return this.tokens[Math.min(this.idx + offset, this.tokens.length - 1)];
  }

  next(): Token {
    const t = this.peek();
    if (this.idx < this.tokens.length - 1) this.idx++;
    return t;
  }

  matchWord(word: string): boolean {
    const t = this.peek();
    if (t.kind === 'word' && t.upper === word) {
      this.next();
      return true;
    }
    return false;
  }

  expectPunct(ch: string): void {
    const t = this.next();
    if (t.kind !== 'punct' || t.value !== ch) {
      throw new Error(`SQL 语法错误（位置 ${t.pos}）：期望 "${ch}"，实际得到 "${t.value || 'EOF'}"`);
    }
  }

  parseSelect(): SelectAst {
    if (!this.matchWord('SELECT')) {
      throw new Error('仅支持 SELECT / SHOW TABLES / DESCRIBE 只读查询语句。');
    }
    const distinct = this.matchWord('DISTINCT');
    const items: SelectItem[] = [];
    do {
      const startTok = this.peek();
      const expr = this.parseSelectExpr();
      let alias: string | undefined;
      if (this.matchWord('AS')) {
        const aTok = this.next();
        if (aTok.kind !== 'word' && aTok.kind !== 'string') {
          throw new Error(`AS 后缺少有效列名（位置 ${aTok.pos}）。`);
        }
        alias = aTok.value;
      } else if (
        this.peek().kind === 'word' &&
        !CLAUSE_STOP_WORDS.has(this.peek().upper) &&
        expr.type !== 'star'
      ) {
        alias = this.next().value;
      }
      const rawLabel = alias ?? this.defaultLabel(expr, startTok.value);
      items.push({ expr, alias, rawLabel });
    } while (this.peek().kind === 'punct' && this.peek().value === ',' && this.next());

    let from: TableRef | undefined;
    const joins: JoinClause[] = [];
    if (this.matchWord('FROM')) {
      from = this.parseTableRef();
      while (true) {
        let kind: 'INNER' | 'LEFT' | null = null;
        if (this.matchWord('INNER')) {
          if (!this.matchWord('JOIN')) throw new Error('INNER 后缺少 JOIN 关键字。');
          kind = 'INNER';
        } else if (this.matchWord('LEFT')) {
          this.matchWord('OUTER');
          if (!this.matchWord('JOIN')) throw new Error('LEFT 后缺少 JOIN 关键字。');
          kind = 'LEFT';
        } else if (this.matchWord('JOIN')) {
          kind = 'INNER';
        }
        if (!kind) break;
        const ref = this.parseTableRef();
        if (!this.matchWord('ON')) throw new Error(`JOIN ${ref.tableName} 缺少 ON 条件。`);
        const on = this.parseOrExpr();
        joins.push({ kind, ref, on });
      }
    }

    let where: ExprNode | undefined;
    if (this.matchWord('WHERE')) {
      where = this.parseOrExpr();
    }

    const groupBy: ExprNode[] = [];
    if (this.matchWord('GROUP')) {
      if (!this.matchWord('BY')) throw new Error('GROUP 后缺少 BY。');
      do {
        groupBy.push(this.parseOrExpr());
      } while (this.peek().kind === 'punct' && this.peek().value === ',' && this.next());
    }

    let having: ExprNode | undefined;
    if (this.matchWord('HAVING')) {
      having = this.parseOrExpr();
    }

    const orderBy: OrderByItem[] = [];
    if (this.matchWord('ORDER')) {
      if (!this.matchWord('BY')) throw new Error('ORDER 后缺少 BY。');
      do {
        const expr = this.parseOrExpr();
        let direction: 'ASC' | 'DESC' = 'ASC';
        if (this.matchWord('DESC')) direction = 'DESC';
        else this.matchWord('ASC');
        orderBy.push({ expr, direction });
      } while (this.peek().kind === 'punct' && this.peek().value === ',' && this.next());
    }

    let limit: number | undefined;
    let offset: number | undefined;
    if (this.matchWord('LIMIT')) {
      const limTok = this.next();
      if (limTok.kind !== 'number') throw new Error('LIMIT 后需要整数。');
      limit = Math.max(0, Math.floor(Number(limTok.value)));
      if (this.matchWord('OFFSET')) {
        const offTok = this.next();
        if (offTok.kind !== 'number') throw new Error('OFFSET 后需要整数。');
        offset = Math.max(0, Math.floor(Number(offTok.value)));
      }
    }

    while (this.peek().kind === 'punct' && this.peek().value === ';') this.next();
    if (this.peek().kind !== 'eof') {
      throw new Error(`SQL 末尾存在无法解析的片段："${this.peek().value}"（位置 ${this.peek().pos}）。`);
    }

    return { distinct, items, from, joins, where, groupBy, having, orderBy, limit, offset };
  }

  private parseTableRef(): TableRef {
    const t = this.next();
    if (t.kind !== 'word') {
      throw new Error(`期望表名，实际得到 "${t.value || 'EOF'}"。`);
    }
    const tableName = t.value.toLowerCase();
    let alias = tableName;
    if (this.matchWord('AS')) {
      const a = this.next();
      if (a.kind !== 'word') throw new Error('表别名无效。');
      alias = a.value.toLowerCase();
    } else if (this.peek().kind === 'word' && !CLAUSE_STOP_WORDS.has(this.peek().upper)) {
      alias = this.next().value.toLowerCase();
    }
    return { tableName, alias };
  }

  private parseSelectExpr(): ExprNode {
    if (this.peek().kind === 'op' && this.peek().value === '*') {
      this.next();
      return { type: 'star' };
    }
    if (
      this.peek().kind === 'word' &&
      this.peek(1).kind === 'punct' &&
      this.peek(1).value === '.' &&
      this.peek(2).kind === 'op' &&
      this.peek(2).value === '*'
    ) {
      const tbl = this.next().value.toLowerCase();
      this.next(); // .
      this.next(); // *
      return { type: 'star', table: tbl };
    }
    return this.parseOrExpr();
  }

  private parseOrExpr(): ExprNode {
    let left = this.parseAndExpr();
    while (this.matchWord('OR')) {
      const right = this.parseAndExpr();
      left = { type: 'binary', op: 'OR', left, right };
    }
    return left;
  }

  private parseAndExpr(): ExprNode {
    let left = this.parseNotExpr();
    while (this.matchWord('AND')) {
      const right = this.parseNotExpr();
      left = { type: 'binary', op: 'AND', left, right };
    }
    return left;
  }

  private parseNotExpr(): ExprNode {
    if (this.matchWord('NOT')) {
      return { type: 'unary', op: 'NOT', expr: this.parseNotExpr() };
    }
    return this.parseComparison();
  }

  private parseComparison(): ExprNode {
    let left = this.parseAdditive();

    while (true) {
      if (this.matchWord('IS')) {
        const negated = this.matchWord('NOT');
        if (!this.matchWord('NULL')) throw new Error('IS [NOT] 后必须跟 NULL。');
        left = { type: 'is_null', expr: left, negated };
        continue;
      }

      const negated = this.matchWord('NOT');
      if (this.matchWord('IN')) {
        this.expectPunct('(');
        const list: ExprNode[] = [];
        if (!(this.peek().kind === 'punct' && this.peek().value === ')')) {
          do {
            list.push(this.parseAdditive());
          } while (this.peek().kind === 'punct' && this.peek().value === ',' && this.next());
        }
        this.expectPunct(')');
        left = { type: 'in', expr: left, list, negated };
        continue;
      }
      if (this.matchWord('LIKE')) {
        const right = this.parseAdditive();
        left = { type: 'binary', op: negated ? 'NOT LIKE' : 'LIKE', left, right };
        continue;
      }
      if (this.matchWord('BETWEEN')) {
        const low = this.parseAdditive();
        if (!this.matchWord('AND')) throw new Error('BETWEEN 缺少 AND。');
        const high = this.parseAdditive();
        left = { type: 'between', expr: left, low, high, negated };
        continue;
      }
      if (negated) {
        throw new Error(`NOT 后不支持的操作符："${this.peek().value}"。`);
      }

      const t = this.peek();
      if (t.kind === 'op' && ['=', '!=', '<>', '<', '<=', '>', '>='].includes(t.value)) {
        this.next();
        const right = this.parseAdditive();
        left = { type: 'binary', op: t.value === '<>' ? '!=' : t.value, left, right };
        continue;
      }
      break;
    }
    return left;
  }

  private parseAdditive(): ExprNode {
    let left = this.parseMultiplicative();
    while (this.peek().kind === 'op' && ['+', '-', '||'].includes(this.peek().value)) {
      const op = this.next().value;
      const right = this.parseMultiplicative();
      left = { type: 'binary', op, left, right };
    }
    return left;
  }

  private parseMultiplicative(): ExprNode {
    let left = this.parseUnary();
    while (this.peek().kind === 'op' && ['*', '/', '%'].includes(this.peek().value)) {
      const op = this.next().value;
      const right = this.parseUnary();
      left = { type: 'binary', op, left, right };
    }
    return left;
  }

  private parseUnary(): ExprNode {
    if (this.peek().kind === 'op' && this.peek().value === '-') {
      this.next();
      return { type: 'unary', op: '-', expr: this.parseUnary() };
    }
    if (this.peek().kind === 'op' && this.peek().value === '+') {
      this.next();
      return this.parseUnary();
    }
    return this.parsePrimary();
  }

  private parsePrimary(): ExprNode {
    const t = this.peek();
    if (t.kind === 'number') {
      this.next();
      return { type: 'literal', value: Number(t.value) };
    }
    if (t.kind === 'string') {
      this.next();
      return { type: 'literal', value: t.value };
    }
    if (t.kind === 'punct' && t.value === '(') {
      this.next();
      const inner = this.parseOrExpr();
      this.expectPunct(')');
      return inner;
    }
    if (t.kind === 'word') {
      if (t.upper === 'NULL') {
        this.next();
        return { type: 'literal', value: null };
      }
      if (t.upper === 'TRUE') {
        this.next();
        return { type: 'literal', value: 1 };
      }
      if (t.upper === 'FALSE') {
        this.next();
        return { type: 'literal', value: 0 };
      }
      if (t.upper === 'CASE') {
        this.next();
        const whens: Array<{ cond: ExprNode; result: ExprNode }> = [];
        while (this.matchWord('WHEN')) {
          const cond = this.parseOrExpr();
          if (!this.matchWord('THEN')) throw new Error('CASE WHEN 缺少 THEN。');
          const result = this.parseOrExpr();
          whens.push({ cond, result });
        }
        let elseExpr: ExprNode | undefined;
        if (this.matchWord('ELSE')) {
          elseExpr = this.parseOrExpr();
        }
        if (!this.matchWord('END')) throw new Error('CASE 缺少 END。');
        return { type: 'case', whens, elseExpr };
      }

      // 函数调用
      if (this.peek(1).kind === 'punct' && this.peek(1).value === '(') {
        const fnName = this.next().upper;
        this.next(); // (
        if (fnName === 'CAST') {
          const inner = this.parseOrExpr();
          if (!this.matchWord('AS')) throw new Error('CAST 缺少 AS。');
          const targetType = this.next().upper;
          this.expectPunct(')');
          return {
            type: 'func',
            name: 'CAST',
            distinct: false,
            args: [inner, { type: 'literal', value: targetType }],
          };
        }
        const distinct = this.matchWord('DISTINCT');
        const args: ExprNode[] = [];
        if (!(this.peek().kind === 'punct' && this.peek().value === ')')) {
          if (this.peek().kind === 'op' && this.peek().value === '*') {
            this.next();
            args.push({ type: 'star' });
          } else {
            do {
              args.push(this.parseOrExpr());
            } while (this.peek().kind === 'punct' && this.peek().value === ',' && this.next());
          }
        }
        this.expectPunct(')');
        return { type: 'func', name: fnName, distinct, args };
      }

      // 列引用 table.col 或 col
      const first = this.next().value;
      if (this.peek().kind === 'punct' && this.peek().value === '.') {
        this.next();
        const colTok = this.next();
        if (colTok.kind !== 'word') {
          throw new Error(`期望列名，实际得到 "${colTok.value}"。`);
        }
        return { type: 'column', table: first.toLowerCase(), name: colTok.value.toLowerCase() };
      }
      return { type: 'column', name: first.toLowerCase() };
    }

    throw new Error(`SQL 表达式错误（位置 ${t.pos}）：意外的符号 "${t.value || 'EOF'}"。`);
  }

  private defaultLabel(expr: ExprNode, fallback: string): string {
    if (expr.type === 'column') return expr.name;
    if (expr.type === 'func') {
      const argStr = expr.args
        .map((a) => (a.type === 'star' ? '*' : a.type === 'column' ? a.name : '...'))
        .join(',');
      return `${expr.name.toLowerCase()}(${argStr})`;
    }
    return fallback || 'expr';
  }
}

interface JoinedRow {
  /** alias -> row */
  byAlias: Record<string, SqlRow>;
  /** 扁平回退字段（别名或无歧义列名） */
  flat: SqlRow;
}

function hasAggregate(expr: ExprNode): boolean {
  switch (expr.type) {
    case 'func':
      return AGGREGATE_FUNCS.has(expr.name) || expr.args.some(hasAggregate);
    case 'unary':
      return hasAggregate(expr.expr);
    case 'binary':
      return hasAggregate(expr.left) || hasAggregate(expr.right);
    case 'is_null':
      return hasAggregate(expr.expr);
    case 'in':
      return hasAggregate(expr.expr) || expr.list.some(hasAggregate);
    case 'between':
      return hasAggregate(expr.expr) || hasAggregate(expr.low) || hasAggregate(expr.high);
    case 'case':
      return (
        expr.whens.some((w) => hasAggregate(w.cond) || hasAggregate(w.result)) ||
        (expr.elseExpr ? hasAggregate(expr.elseExpr) : false)
      );
    default:
      return false;
  }
}

function toTruthy(v: SqlScalar): boolean {
  if (v === null) return false;
  if (typeof v === 'number') return v !== 0 && Number.isFinite(v);
  return v.length > 0 && v !== '0';
}

function compareScalars(a: SqlScalar, b: SqlScalar): number {
  if (a === null && b === null) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const na = Number(a);
  const nb = Number(b);
  if (typeof a === 'number' || typeof b === 'number') {
    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  }
  return String(a).localeCompare(String(b));
}

function sqlLikeMatch(value: string, pattern: string): boolean {
  const escaped = pattern
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/%/g, '.*')
    .replace(/_/g, '.');
  return new RegExp(`^${escaped}$`, 'is').test(value);
}

function evalScalarFunc(name: string, args: SqlScalar[]): SqlScalar {
  switch (name) {
    case 'LOWER':
      return args[0] === null || args[0] === undefined ? null : String(args[0]).toLowerCase();
    case 'UPPER':
      return args[0] === null || args[0] === undefined ? null : String(args[0]).toUpperCase();
    case 'LENGTH':
      return args[0] === null || args[0] === undefined ? null : String(args[0]).length;
    case 'ABS':
      return args[0] === null || args[0] === undefined ? null : Math.abs(Number(args[0]));
    case 'ROUND': {
      if (args[0] === null || args[0] === undefined) return null;
      const n = Number(args[0]);
      const digits = args[1] !== undefined && args[1] !== null ? Math.max(0, Math.floor(Number(args[1]))) : 0;
      const factor = Math.pow(10, digits);
      return Math.round(n * factor) / factor;
    }
    case 'COALESCE':
    case 'IFNULL':
      for (const a of args) {
        if (a !== null && a !== undefined) return a;
      }
      return null;
    case 'SUBSTR':
    case 'SUBSTRING': {
      if (args[0] === null || args[0] === undefined) return null;
      const str = String(args[0]);
      const start = Math.max(1, Math.floor(Number(args[1] ?? 1))) - 1;
      const count = args[2] !== undefined && args[2] !== null ? Math.max(0, Math.floor(Number(args[2]))) : undefined;
      return count === undefined ? str.slice(start) : str.slice(start, start + count);
    }
    case 'CAST': {
      const val = args[0] ?? null;
      const target = String(args[1] ?? '').toUpperCase();
      if (val === null) return null;
      if (target.includes('INT')) return Math.trunc(Number(val));
      if (target.includes('REAL') || target.includes('FLOAT') || target.includes('DOUBLE') || target.includes('NUM')) {
        return Number(val);
      }
      if (target.includes('TEXT') || target.includes('CHAR') || target.includes('STR')) {
        return String(val);
      }
      return val;
    }
    default:
      throw new Error(`不支持的 SQL 函数："${name}"`);
  }
}

function evalExpr(expr: ExprNode, row: JoinedRow, groupRows?: JoinedRow[]): SqlScalar {
  switch (expr.type) {
    case 'literal':
      return expr.value;
    case 'star':
      return 1;
    case 'column': {
      if (expr.table) {
        const tbl = row.byAlias[expr.table];
        if (!tbl) throw new Error(`未知表别名："${expr.table}"`);
        if (expr.name in tbl) return tbl[expr.name] ?? null;
        return null;
      }
      if (expr.name in row.flat) return row.flat[expr.name] ?? null;
      for (const tbl of Object.values(row.byAlias)) {
        if (expr.name in tbl) return tbl[expr.name] ?? null;
      }
      return null;
    }
    case 'unary': {
      const v = evalExpr(expr.expr, row, groupRows);
      if (expr.op === 'NOT') return toTruthy(v) ? 0 : 1;
      if (v === null) return null;
      return -Number(v);
    }
    case 'is_null': {
      const v = evalExpr(expr.expr, row, groupRows);
      const isNull = v === null;
      return (expr.negated ? !isNull : isNull) ? 1 : 0;
    }
    case 'in': {
      const v = evalExpr(expr.expr, row, groupRows);
      if (v === null) return 0;
      const matched = expr.list.some((item) => compareScalars(v, evalExpr(item, row, groupRows)) === 0);
      return (expr.negated ? !matched : matched) ? 1 : 0;
    }
    case 'between': {
      const v = evalExpr(expr.expr, row, groupRows);
      const low = evalExpr(expr.low, row, groupRows);
      const high = evalExpr(expr.high, row, groupRows);
      if (v === null || low === null || high === null) return 0;
      const inRange = compareScalars(v, low) >= 0 && compareScalars(v, high) <= 0;
      return (expr.negated ? !inRange : inRange) ? 1 : 0;
    }
    case 'binary': {
      if (expr.op === 'AND') {
        return toTruthy(evalExpr(expr.left, row, groupRows)) && toTruthy(evalExpr(expr.right, row, groupRows))
          ? 1
          : 0;
      }
      if (expr.op === 'OR') {
        return toTruthy(evalExpr(expr.left, row, groupRows)) || toTruthy(evalExpr(expr.right, row, groupRows))
          ? 1
          : 0;
      }
      const l = evalExpr(expr.left, row, groupRows);
      const r = evalExpr(expr.right, row, groupRows);
      if (expr.op === '||') {
        if (l === null || r === null) return null;
        return `${l}${r}`;
      }
      if (expr.op === 'LIKE' || expr.op === 'NOT LIKE') {
        if (l === null || r === null) return 0;
        const ok = sqlLikeMatch(String(l), String(r));
        return (expr.op === 'NOT LIKE' ? !ok : ok) ? 1 : 0;
      }
      if (['=', '!=', '<', '<=', '>', '>='].includes(expr.op)) {
        if (l === null || r === null) return 0;
        const cmp = compareScalars(l, r);
        switch (expr.op) {
          case '=':
            return cmp === 0 ? 1 : 0;
          case '!=':
            return cmp !== 0 ? 1 : 0;
          case '<':
            return cmp < 0 ? 1 : 0;
          case '<=':
            return cmp <= 0 ? 1 : 0;
          case '>':
            return cmp > 0 ? 1 : 0;
          case '>=':
            return cmp >= 0 ? 1 : 0;
        }
      }
      if (l === null || r === null) return null;
      const ln = Number(l);
      const rn = Number(r);
      switch (expr.op) {
        case '+':
          return ln + rn;
        case '-':
          return ln - rn;
        case '*':
          return ln * rn;
        case '/':
          return rn === 0 ? null : ln / rn;
        case '%':
          return rn === 0 ? null : ln % rn;
      }
      return null;
    }
    case 'case': {
      for (const w of expr.whens) {
        if (toTruthy(evalExpr(w.cond, row, groupRows))) {
          return evalExpr(w.result, row, groupRows);
        }
      }
      return expr.elseExpr ? evalExpr(expr.elseExpr, row, groupRows) : null;
    }
    case 'func': {
      if (AGGREGATE_FUNCS.has(expr.name)) {
        const rows = groupRows ?? [row];
        if (expr.name === 'COUNT') {
          if (expr.args.length === 0 || expr.args[0].type === 'star') {
            return rows.length;
          }
          const vals = rows
            .map((gr) => evalExpr(expr.args[0], gr))
            .filter((v): v is number | string => v !== null);
          if (expr.distinct) {
            return new Set(vals.map((v) => `${typeof v}:${v}`)).size;
          }
          return vals.length;
        }
        const vals = rows
          .map((gr) => evalExpr(expr.args[0], gr))
          .filter((v): v is number | string => v !== null);
        if (vals.length === 0) return null;
        if (expr.name === 'SUM' || expr.name === 'AVG') {
          let sum = 0;
          let count = 0;
          const seen = expr.distinct ? new Set<number>() : null;
          for (const v of vals) {
            const n = Number(v);
            if (!Number.isFinite(n)) continue;
            if (seen) {
              if (seen.has(n)) continue;
              seen.add(n);
            }
            sum += n;
            count++;
          }
          if (count === 0) return null;
          return expr.name === 'SUM' ? sum : sum / count;
        }
        if (expr.name === 'MIN') {
          return vals.reduce((best, cur) => (compareScalars(cur, best) < 0 ? cur : best));
        }
        if (expr.name === 'MAX') {
          return vals.reduce((best, cur) => (compareScalars(cur, best) > 0 ? cur : best));
        }
      }
      const evaluated = expr.args.map((a) => evalExpr(a, row, groupRows));
      return evalScalarFunc(expr.name, evaluated);
    }
  }
}

function makeJoinedRow(alias: string, row: SqlRow): JoinedRow {
  return { byAlias: { [alias]: row }, flat: { ...row } };
}

function mergeJoinedRow(left: JoinedRow, alias: string, rightRow: SqlRow): JoinedRow {
  return {
    byAlias: { ...left.byAlias, [alias]: rightRow },
    flat: { ...rightRow, ...left.flat },
  };
}

function makeNullRow(columns: string[]): SqlRow {
  const out: SqlRow = {};
  for (const c of columns) out[c] = null;
  return out;
}

/**
 * 在内存 `.pftrace` 数据上执行只读 PerfettoSQL 查询。
 */
export function queryPerfettoTraceSql(
  pftraceBytes: Uint8Array,
  sql: string,
  options?: PerfettoSqlQueryOptions
): PerfettoSqlQueryResult {
  const t0 = Date.now();
  const trimmedSql = sql.trim();
  if (!trimmedSql) {
    throw new Error('SQL 查询不能为空。可先执行 `SHOW TABLES` 查看可用表。');
  }

  const tokens = tokenizeSql(trimmedSql);
  if (tokens.length <= 1) {
    throw new Error('SQL 查询为空。');
  }

  for (const tok of tokens) {
    if (tok.kind === 'word' && READONLY_FORBIDDEN_KEYWORDS.has(tok.upper)) {
      throw new Error(`安全拦截：hajimi_trace_query 仅允许只读 SQL 查询，禁止关键字 "${tok.upper}"。`);
    }
  }

  const db = decodePerfettoTraceToTables(pftraceBytes, options?.summary);
  const availableTables = Object.values(db.tables).map((t) => ({
    name: t.name,
    rowCount: t.rows.length,
  }));

  const maxRows = Math.max(
    1,
    Math.min(MAX_HARD_ROWS, Math.floor(options?.maxRows ?? DEFAULT_MAX_ROWS))
  );

  const first = tokens[0];
  // SHOW TABLES
  if (first.kind === 'word' && first.upper === 'SHOW') {
    const second = tokens[1];
    if (!second || second.upper !== 'TABLES') {
      throw new Error('目前仅支持 `SHOW TABLES`。');
    }
    const rows: SqlRow[] = Object.values(db.tables).map((t) => ({
      table_name: t.name,
      row_count: t.rows.length,
      columns: t.columns.join(', '),
    }));
    return {
      ok: true,
      sql: trimmedSql,
      columns: ['table_name', 'row_count', 'columns'],
      rows,
      rowCount: rows.length,
      totalRows: rows.length,
      truncated: false,
      durationMs: Math.max(0, Date.now() - t0),
      availableTables,
    };
  }

  // DESCRIBE <table> / DESC <table>
  if (first.kind === 'word' && (first.upper === 'DESCRIBE' || first.upper === 'DESC')) {
    const tblTok = tokens[1];
    if (!tblTok || tblTok.kind !== 'word') {
      throw new Error('DESCRIBE 后请指定表名，例如 `DESCRIBE slice`。');
    }
    const schema = db.tables[tblTok.value.toLowerCase()];
    if (!schema) {
      throw new Error(
        `未知表 "${tblTok.value}"。可用表：${Object.keys(db.tables).join(', ')}`
      );
    }
    const rows: SqlRow[] = schema.columns.map((col) => {
      let inferred = 'null';
      for (const r of schema.rows) {
        if (r[col] !== null && r[col] !== undefined) {
          inferred = typeof r[col];
          break;
        }
      }
      return { column_name: col, inferred_type: inferred };
    });
    return {
      ok: true,
      sql: trimmedSql,
      columns: ['column_name', 'inferred_type'],
      rows,
      rowCount: rows.length,
      totalRows: rows.length,
      truncated: false,
      durationMs: Math.max(0, Date.now() - t0),
      availableTables,
    };
  }

  // SELECT 查询
  const parser = new SqlParser(tokens);
  const ast = parser.parseSelect();

  // 1. FROM + JOIN
  let joinedRows: JoinedRow[];
  const tableAliasesInOrder: Array<{ alias: string; schema: PerfettoTableSchema }> = [];

  if (!ast.from) {
    joinedRows = [{ byAlias: {}, flat: {} }];
  } else {
    const baseSchema = db.tables[ast.from.tableName];
    if (!baseSchema) {
      throw new Error(
        `未知表 "${ast.from.tableName}"。可用表：${Object.keys(db.tables).join(', ')}`
      );
    }
    tableAliasesInOrder.push({ alias: ast.from.alias, schema: baseSchema });
    joinedRows = baseSchema.rows.map((r) => makeJoinedRow(ast.from!.alias, r));

    for (const j of ast.joins) {
      const rightSchema = db.tables[j.ref.tableName];
      if (!rightSchema) {
        throw new Error(
          `JOIN 未知表 "${j.ref.tableName}"。可用表：${Object.keys(db.tables).join(', ')}`
        );
      }
      tableAliasesInOrder.push({ alias: j.ref.alias, schema: rightSchema });
      const nextRows: JoinedRow[] = [];
      const nullRight = makeNullRow(rightSchema.columns);
      for (const leftRow of joinedRows) {
        let matchedAny = false;
        for (const rightRow of rightSchema.rows) {
          const candidate = mergeJoinedRow(leftRow, j.ref.alias, rightRow);
          if (toTruthy(evalExpr(j.on, candidate))) {
            nextRows.push(candidate);
            matchedAny = true;
          }
        }
        if (!matchedAny && j.kind === 'LEFT') {
          nextRows.push(mergeJoinedRow(leftRow, j.ref.alias, nullRight));
        }
      }
      joinedRows = nextRows;
    }
  }

  // 2. WHERE 过滤
  if (ast.where) {
    joinedRows = joinedRows.filter((r) => toTruthy(evalExpr(ast.where!, r)));
  }

  // 3. GROUP BY / 聚合判断
  const usesAggregate =
    ast.groupBy.length > 0 ||
    ast.items.some((it) => hasAggregate(it.expr)) ||
    (ast.having ? hasAggregate(ast.having) : false);

  interface EvalContext {
    rep: JoinedRow;
    groupRows?: JoinedRow[];
    projected: SqlRow;
  }

  let contexts: EvalContext[] = [];
  if (usesAggregate) {
    if (ast.groupBy.length === 0) {
      if (joinedRows.length > 0 || ast.items.some((it) => hasAggregate(it.expr))) {
        const emptyRep: JoinedRow = joinedRows[0] ?? { byAlias: {}, flat: {} };
        contexts = [{ rep: emptyRep, groupRows: joinedRows, projected: {} }];
      }
    } else {
      const groups = new Map<string, JoinedRow[]>();
      for (const r of joinedRows) {
        const keyParts = ast.groupBy.map((g) => {
          const v = evalExpr(g, r);
          return v === null ? '\0NULL' : `${typeof v}:${v}`;
        });
        const key = keyParts.join('\x1f');
        let bucket = groups.get(key);
        if (!bucket) {
          bucket = [];
          groups.set(key, bucket);
        }
        bucket.push(r);
      }
      for (const bucket of groups.values()) {
        contexts.push({ rep: bucket[0], groupRows: bucket, projected: {} });
      }
    }

    if (ast.having) {
      contexts = contexts.filter((ctx) => toTruthy(evalExpr(ast.having!, ctx.rep, ctx.groupRows)));
    }
  } else {
    contexts = joinedRows.map((r) => ({ rep: r, projected: {} }));
  }

  // 4. 展开 SELECT 投影列
  const columns: string[] = [];
  const expandedItems: Array<{ label: string; expr: ExprNode }> = [];

  const registerCol = (preferred: string): string => {
    let label = preferred;
    let suffix = 2;
    while (columns.includes(label)) {
      label = `${preferred}_${suffix++}`;
    }
    columns.push(label);
    return label;
  };

  for (const item of ast.items) {
    if (item.expr.type === 'star') {
      const starTable = item.expr.table;
      const targets = starTable
        ? tableAliasesInOrder.filter((t) => t.alias === starTable)
        : tableAliasesInOrder;
      if (starTable && targets.length === 0) {
        throw new Error(`未知表别名 "${starTable}.*"。`);
      }
      for (const t of targets) {
        for (const col of t.schema.columns) {
          const label = registerCol(col);
          expandedItems.push({ label, expr: { type: 'column', table: t.alias, name: col } });
        }
      }
    } else {
      const label = registerCol(item.rawLabel);
      expandedItems.push({ label, expr: item.expr });
    }
  }

  for (const ctx of contexts) {
    const out: SqlRow = {};
    for (const item of expandedItems) {
      out[item.label] = evalExpr(item.expr, ctx.rep, ctx.groupRows);
    }
    ctx.projected = out;
  }

  // 5. DISTINCT
  if (ast.distinct) {
    const seen = new Set<string>();
    contexts = contexts.filter((ctx) => {
      const sig = columns.map((c) => `${typeof ctx.projected[c]}:${ctx.projected[c]}`).join('\x1f');
      if (seen.has(sig)) return false;
      seen.add(sig);
      return true;
    });
  }

  // 6. ORDER BY（支持 SELECT 别名与 1-based 列号）
  if (ast.orderBy.length > 0) {
    const evalOrderVal = (ctx: EvalContext, expr: ExprNode): SqlScalar => {
      if (expr.type === 'literal' && typeof expr.value === 'number' && Number.isInteger(expr.value)) {
        const colName = columns[expr.value - 1];
        if (colName !== undefined) return ctx.projected[colName] ?? null;
      }
      if (expr.type === 'column' && !expr.table && expr.name in ctx.projected) {
        return ctx.projected[expr.name] ?? null;
      }
      const enrichedRep: JoinedRow = {
        byAlias: ctx.rep.byAlias,
        flat: { ...ctx.rep.flat, ...ctx.projected },
      };
      return evalExpr(expr, enrichedRep, ctx.groupRows);
    };

    contexts.sort((a, b) => {
      for (const ob of ast.orderBy) {
        const va = evalOrderVal(a, ob.expr);
        const vb = evalOrderVal(b, ob.expr);
        const cmp = compareScalars(va, vb);
        if (cmp !== 0) return ob.direction === 'DESC' ? -cmp : cmp;
      }
      return 0;
    });
  }

  // 7. OFFSET / LIMIT + 安全行数截断
  const totalRows = contexts.length;
  const offset = ast.offset ?? 0;
  const effectiveLimit = ast.limit !== undefined ? Math.min(ast.limit, maxRows) : maxRows;
  const sliced = contexts.slice(offset, offset + effectiveLimit);
  const truncated =
    ast.limit !== undefined
      ? ast.limit > maxRows && totalRows - offset > maxRows
      : totalRows - offset > effectiveLimit;

  const rows = sliced.map((c) => c.projected);

  return {
    ok: true,
    sql: trimmedSql,
    columns,
    rows,
    rowCount: rows.length,
    totalRows,
    truncated,
    durationMs: Math.max(0, Date.now() - t0),
    availableTables,
  };
}
