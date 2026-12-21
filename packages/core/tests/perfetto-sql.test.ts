// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  encodePerfettoTrace,
  mergePlotterCountersIntoTrace,
  parsePlotterCsvToCounters,
  type PerfettoTraceModel,
} from '../src/perfetto-encoder.ts';
import {
  decodePerfettoTraceToTables,
  queryPerfettoTraceSql,
} from '../src/perfetto-sql.ts';

function buildFixtureTrace(): Uint8Array {
  const model: PerfettoTraceModel = {
    title: 'mambo-stm32f407',
    baseTimeNs: 1_000_000,
    processes: [{ pid: 1, name: 'mambo-stm32f407' }],
    threads: [
      { pid: 1, tid: 10, name: 'imu_task' },
      { pid: 1, tid: 20, name: 'chassis_ctrl' },
    ],
    tracks: [
      { uuid: 1001, pid: 1, tid: 10, name: 'imu_task' },
      { uuid: 1002, pid: 1, tid: 20, name: 'chassis_ctrl' },
    ],
    counters: [
      { trackUuid: 2001, name: 'g_yaw_deg', unit: 'deg' },
    ],
    slices: [
      {
        trackUuid: 1001,
        name: 'imu_read_spi',
        category: 'sensor',
        tsNs: 0,
        durNs: 120_000,
        phase: 'complete',
        flowIds: [777],
        args: { bus: 'spi1', ok: true, seq: 1 },
      },
      {
        trackUuid: 1001,
        name: 'imu_read_spi',
        category: 'sensor',
        tsNs: 1_000_000,
        durNs: 250_000,
        phase: 'complete',
        args: { bus: 'spi1', ok: true, seq: 2 },
      },
      {
        trackUuid: 1002,
        name: 'pid_update',
        category: 'control',
        tsNs: 180_000,
        durNs: 80_000,
        phase: 'complete',
        terminatingFlowIds: [777],
      },
      {
        trackUuid: 1002,
        name: 'can_tx_frame',
        category: 'bus',
        tsNs: 260_000,
        phase: 'instant',
      },
    ],
    counterSamples: [
      { trackUuid: 2001, tsNs: 0, value: 10.5 },
      { trackUuid: 2001, tsNs: 500_000, value: 12.0 },
      { trackUuid: 2001, tsNs: 1_000_000, value: 14.5 },
    ],
    schedWakings: [
      { tsNs: 150_000, pid: 20, comm: 'chassis_ctrl', prio: 5, cpu: 0, targetCpu: 0 },
    ],
    schedSwitches: [
      {
        tsNs: 0,
        cpu: 0,
        prevComm: 'idle',
        prevPid: 0,
        prevPrio: 120,
        prevState: 0,
        nextComm: 'imu_task',
        nextPid: 10,
        nextPrio: 3,
      },
      {
        tsNs: 170_000,
        cpu: 0,
        prevComm: 'imu_task',
        prevPid: 10,
        prevPrio: 3,
        prevState: 1,
        nextComm: 'chassis_ctrl',
        nextPid: 20,
        nextPrio: 5,
      },
      {
        tsNs: 320_000,
        cpu: 0,
        prevComm: 'chassis_ctrl',
        prevPid: 20,
        prevPrio: 5,
        prevState: 1,
        nextComm: 'idle',
        nextPid: 0,
        nextPrio: 120,
      },
    ],
  };

  const baseBytes = encodePerfettoTrace(model);
  const plotterCsv = [
    'time_ms,motor_iq (A),bus_volt (V)',
    '1.0,1.5,24.1',
    '1.5,2.5,23.9',
  ].join('\n');
  const parsedCsv = parsePlotterCsvToCounters(plotterCsv);
  return mergePlotterCountersIntoTrace(baseBytes, parsedCsv, { alignStartNs: 1_000_000 });
}

test('1. decodePerfettoTraceToTables 精确解码 slice / sched_slice / counter / flow / thread / track', () => {
  const bytes = buildFixtureTrace();
  const db = decodePerfettoTraceToTables(bytes, {
    threads: [
      { name: 'imu_task', cpuPercent: 35.5, stackSize: 2048, stackUsed: 1700, stackPercent: 83.0, highRisk: true },
    ],
    irqs: [{ irqNumber: 15, name: 'SysTick', count: 100, percent: 62.5 }],
    hotspots: [{ name: 'arm_mat_mult_f32', samples: 42, percent: 58.3 }],
  });

  assert.equal(db.tables.slice.rows.length, 4, '应包含 3 条区间切片 + 1 条 instant');
  assert.equal(db.tables.sched_slice.rows.length, 2, '3 次 sched_switch 应配对出 2 条调度切片');
  assert.equal(db.tables.counter.rows.length, 7, '应包含 3 条 SWD 计数器 + 4 条叠加 Plotter CSV 点');
  assert.equal(db.tables.flow.rows.length, 2, '应包含 1 条 TrackEvent flow + 1 条 sched_waking 唤醒延迟');
  assert.equal(db.tables.irq.rows.length, 1);
  assert.equal(db.tables.hotspot.rows.length, 1);

  const imuThread = db.tables.thread.rows.find((r) => r.name === 'imu_task');
  assert.ok(imuThread);
  assert.equal(imuThread.stack_percent, 83.0);
  assert.equal(imuThread.high_risk, 1);
  assert.equal(imuThread.total_sched_dur_ns, 170_000);
});

test('2. queryPerfettoTraceSql 支持 SHOW TABLES / DESCRIBE / GROUP BY / JOIN / ORDER BY / LIMIT', () => {
  const bytes = buildFixtureTrace();

  const tablesRes = queryPerfettoTraceSql(bytes, 'SHOW TABLES');
  assert.equal(tablesRes.ok, true);
  assert.equal(tablesRes.rowCount, 8);

  const descRes = queryPerfettoTraceSql(bytes, 'DESCRIBE slice');
  assert.ok(descRes.rows.some((r) => r.column_name === 'dur'));

  const aggRes = queryPerfettoTraceSql(
    bytes,
    `SELECT name, COUNT(*) AS cnt, MAX(dur) AS max_dur, AVG(dur) AS avg_dur
     FROM slice
     WHERE event_type = 'slice'
     GROUP BY name
     ORDER BY max_dur DESC`
  );
  assert.equal(aggRes.rowCount, 2);
  assert.equal(aggRes.rows[0].name, 'imu_read_spi');
  assert.equal(aggRes.rows[0].cnt, 2);
  assert.equal(aggRes.rows[0].max_dur, 250_000);
  assert.equal(aggRes.rows[0].avg_dur, 185_000);

  const joinRes = queryPerfettoTraceSql(
    bytes,
    `SELECT s.name AS slice_name, t.name AS th_name, s.dur
     FROM slice s
     INNER JOIN thread t ON s.tid = t.tid
     WHERE t.name LIKE '%chassis%' AND s.dur > 0`
  );
  assert.equal(joinRes.rowCount, 1);
  assert.equal(joinRes.rows[0].slice_name, 'pid_update');
  assert.equal(joinRes.rows[0].th_name, 'chassis_ctrl');

  const counterRes = queryPerfettoTraceSql(
    bytes,
    `SELECT track_name, COUNT(*) AS samples, MIN(value) AS min_v, MAX(value) AS max_v
     FROM counter
     GROUP BY track_name
     ORDER BY track_name ASC`
  );
  assert.equal(counterRes.rowCount, 3, '应查出 g_yaw_deg 及叠加的两个 Plotter CSV 通道');
  const iqRow = counterRes.rows.find((r) => String(r.track_name).includes('motor_iq'));
  assert.ok(iqRow);
  assert.equal(iqRow.min_v, 1.5);
  assert.equal(iqRow.max_v, 2.5);

  const flowRes = queryPerfettoTraceSql(
    bytes,
    `SELECT src_name, dst_name, latency_ns FROM flow ORDER BY latency_ns DESC`
  );
  assert.equal(flowRes.rowCount, 2);
  assert.equal(flowRes.rows[0].latency_ns, 180_000, 'TrackEvent flow 延迟应为 180us');
  assert.equal(flowRes.rows[1].latency_ns, 20_000, 'sched_waking->sched_switch 唤醒延迟应为 20us');
});

test('3. queryPerfettoTraceSql 强制拦截非只读语句并支持 maxRows 截断保护', () => {
  const bytes = buildFixtureTrace();

  for (const badSql of [
    'DELETE FROM slice',
    'DROP TABLE thread',
    'UPDATE counter SET value = 0',
    'INSERT INTO slice VALUES (1)',
    'PRAGMA table_info(slice)',
  ]) {
    assert.throws(
      () => queryPerfettoTraceSql(bytes, badSql),
      /仅允许只读 SQL 查询/,
      `危险语句必须被拒绝: ${badSql}`
    );
  }

  const capped = queryPerfettoTraceSql(bytes, 'SELECT * FROM counter ORDER BY ts ASC', { maxRows: 2 });
  assert.equal(capped.rowCount, 2);
  assert.equal(capped.totalRows, 7);
  assert.equal(capped.truncated, true);
});
