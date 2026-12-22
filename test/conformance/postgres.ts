import pg from 'pg';
import { indexKey, parseSql, toSql } from '../../src/engine/sql.ts';
import type { EngineState, Schedule, StatementResult, Trace } from '../../src/engine/types.ts';
import { SETUP_XID } from '../../src/engine/engine.ts';

/** What one step did, reduced to what both the engine and a server can report. */
export interface ObservedFrame {
  finished: Record<number, { result: StatementResult } | { code: string; message: string }>;
  waits: { lane: number; step: number; on: number[] }[];
  committed: number[][];
  /** Physical row versions, in page order, when pageinspect is available. */
  heap: string[] | null;
}

const DEADLOCK_TIMEOUT_MS = 10;
/** A blocked session is left alone this long, so its deadlock check has run. */
const SETTLE_MS = 45;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const LOCK_ONLY = 0x0080;
const XMAX_INVALID = 0x0800;
const XMAX_IS_MULTI = 0x1000;

interface Session {
  client: pg.Client;
  pid: number;
  running: { step: number; done: boolean; since: number } | null;
  queue: number[];
}

export class PostgresRunner {
  private readonly sessions: Session[] = [];
  private readonly url: string;
  private monitor!: pg.Client;
  version = '';
  pageinspect = false;

  constructor(url: string) {
    this.url = url;
  }

  async connect(): Promise<void> {
    this.monitor = new pg.Client({ connectionString: this.url });
    await this.monitor.connect();
    this.version = (await this.monitor.query<{ v: string }>(`SELECT current_setting('server_version') AS v`)).rows[0]?.v ?? '?';
    try {
      await this.monitor.query('CREATE EXTENSION IF NOT EXISTS pageinspect');
      this.pageinspect = true;
    } catch {
      this.pageinspect = false;
    }
    for (let i = 0; i < 3; i++) {
      const client = new pg.Client({ connectionString: this.url });
      await client.connect();
      await client.query(`SET deadlock_timeout = '${DEADLOCK_TIMEOUT_MS}ms'`);
      const pid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid ?? 0;
      this.sessions.push({ client, pid, running: null, queue: [] });
    }
  }

  async close(): Promise<void> {
    for (const s of this.sessions) await s.client.end();
    await this.monitor.end();
  }

  async play(schedule: Schedule): Promise<ObservedFrame[]> {
    const { table } = schedule;
    const columns = table.cols.map((c) => (c === 'id' ? 'id int PRIMARY KEY' : `${c} int NOT NULL`)).join(', ');
    // One transaction, so that exactly one xid separates "before" from "after".
    await this.monitor.query('BEGIN');
    await this.monitor.query(`DROP TABLE IF EXISTS ${table.name}`);
    await this.monitor.query(`CREATE TABLE ${table.name} (${columns}) WITH (autovacuum_enabled = false)`);
    for (const row of table.rows) await this.monitor.query(`INSERT INTO ${table.name} VALUES (${row.join(', ')})`);
    const setup = await this.monitor.query<{ xid: string }>('SELECT pg_current_xact_id()::text AS xid');
    await this.monitor.query('COMMIT');
    const offset = Number(setup.rows[0]?.xid) - SETUP_XID;

    const names = { ru: 'read uncommitted', rc: 'read committed', rr: 'repeatable read', ser: 'serializable' };
    for (const [lane, level] of schedule.levels.entries()) {
      await this.session(lane).client.query(`SET default_transaction_isolation = '${names[level]}'`);
    }

    const frames: ObservedFrame[] = [];
    try {
      for (const [index, step] of schedule.steps.entries()) {
        const finished: ObservedFrame['finished'] = {};
        const session = this.session(step.lane);
        if (session.running || session.queue.length > 0) session.queue.push(index);
        else {
          await this.send(schedule, index, finished);
          for (;;) {
            const free = this.sessions.filter((s) => !s.running && s.queue.length > 0).map((s) => s.queue[0] as number);
            if (free.length === 0) break;
            const next = Math.min(...free);
            this.sessions.find((s) => s.queue[0] === next)?.queue.shift();
            await this.send(schedule, next, finished);
          }
        }
        frames.push({
          finished,
          waits: await this.waits(),
          committed: (await this.monitor.query<number[]>({ text: `SELECT * FROM ${table.name} ORDER BY id`, rowMode: 'array' }))
            .rows,
          heap: await this.heap(schedule, offset),
        });
      }
    } finally {
      await this.cleanUp();
    }
    return frames;
  }

  private session(lane: number): Session {
    return this.sessions[lane] as Session;
  }

  private async send(schedule: Schedule, index: number, finished: ObservedFrame['finished']): Promise<void> {
    const step = schedule.steps[index] as { lane: number; sql: string };
    const session = this.session(step.lane);
    const statement = parseSql(step.sql, schedule.table);
    if ('where' in statement) {
      // The engine models "id = n" as an index scan and the rest as a
      // sequential scan; make the planner agree. Fails harmlessly when the
      // transaction is already aborted.
      const index = indexKey(statement.where) === null ? 'off' : 'on';
      const seq = index === 'on' ? 'off' : 'on';
      await session.client
        .query(
          `SET enable_indexscan = ${index}; SET enable_seqscan = ${seq}; SET enable_bitmapscan = off; SET enable_indexonlyscan = off`,
        )
        .catch(() => undefined);
    }
    const running = { step: index, done: false, since: Date.now() };
    session.running = running;
    const settle = (entry: ObservedFrame['finished'][number]): void => {
      this.current[running.step] = entry;
      running.done = true;
      session.running = null;
    };
    this.current = finished;
    session.client.query<(number | string | null)[]>({ text: toSql(statement, schedule.table, true), rowMode: 'array' }).then(
      (r) => settle({ result: toResult(r) }),
      (e: { code?: string; message: string }) => settle({ code: e.code ?? '?', message: e.message }),
    );
    await this.quiet();
  }

  private current: ObservedFrame['finished'] = {};

  /** Wait until every session is idle or has been stuck behind a lock for a while. */
  private async quiet(): Promise<void> {
    let stuckSince = 0;
    let stuckKey = '';
    for (;;) {
      const busy = this.sessions.filter((s) => s.running);
      if (busy.length === 0) return;
      const blocked = await this.blocking(busy);
      if (this.sessions.filter((s) => s.running).length !== busy.length) continue;
      if (blocked.every((b) => b.on.length > 0)) {
        const key = JSON.stringify(blocked);
        const fresh = busy.some((s) => Date.now() - (s.running?.since ?? 0) < SETTLE_MS);
        if (key !== stuckKey) {
          stuckKey = key;
          stuckSince = Date.now();
        }
        // Long-standing waits have already had their deadlock check.
        if (!fresh && this.knownWaits.has(key)) return;
        if (Date.now() - stuckSince >= SETTLE_MS) {
          this.knownWaits = new Set([key]);
          return;
        }
        await sleep(4);
      } else {
        stuckKey = '';
        await sleep(0);
      }
    }
  }

  private knownWaits = new Set<string>();

  private async blocking(sessions: Session[]): Promise<{ lane: number; on: number[] }[]> {
    const { rows } = await this.monitor.query<{ pid: number; blockers: number[] }>(
      'SELECT pid, pg_blocking_pids(pid) AS blockers FROM unnest($1::int[]) AS pid',
      [sessions.map((s) => s.pid)],
    );
    return sessions.map((s) => ({
      lane: this.sessions.indexOf(s),
      on: [...new Set(rows.find((r) => r.pid === s.pid)?.blockers ?? [])]
        .map((pid) => this.sessions.findIndex((o) => o.pid === pid))
        .sort((a, b) => a - b),
    }));
  }

  private async waits(): Promise<ObservedFrame['waits']> {
    const busy = this.sessions.filter((s) => s.running);
    if (busy.length === 0) return [];
    const blocked = await this.blocking(busy);
    return blocked.map((b) => ({ ...b, step: this.session(b.lane).running?.step ?? -1 }));
  }

  private async heap(schedule: Schedule, offset: number): Promise<string[] | null> {
    if (!this.pageinspect) return null;
    const { rows } = await this.monitor.query<{
      xmin: string;
      xmax: string;
      mask: number;
      data: Buffer;
      members: string[] | null;
    }>(
      `SELECT t_xmin::text AS xmin, t_xmax::text AS xmax, t_infomask AS mask, t_data AS data,
              CASE WHEN t_infomask & ${XMAX_IS_MULTI} <> 0 AND t_infomask & ${XMAX_INVALID} = 0
                   THEN (SELECT array_agg(m.xid::text) FROM pg_get_multixact_members(t_xmax) m) END AS members
         FROM heap_page_items(get_raw_page('${schedule.table.name}', 0)) WHERE t_xmin IS NOT NULL ORDER BY lp`,
    );
    const status = new Map<number, string>();
    const xids = new Set<number>();
    for (const r of rows) {
      xids.add(Number(r.xmin));
      for (const x of r.members ?? [r.xmax]) if (Number(x) > 0) xids.add(Number(x));
    }
    const answer = await this.monitor.query<{ xid: string; status: string }>(
      'SELECT x::text AS xid, pg_xact_status(x::text::xid8) AS status FROM unnest($1::bigint[]) AS x',
      [[...xids]],
    );
    for (const r of answer.rows) status.set(Number(r.xid), r.status);
    return rows.map((r) => {
      const vals = schedule.table.cols.map((_, i) => r.data.readInt32LE(i * 4));
      const valid = (r.mask & XMAX_INVALID) === 0 && Number(r.xmax) > 0;
      const lockOnly = (r.mask & LOCK_ONLY) !== 0;
      // A multixact can list one transaction twice, as locker and as updater.
      const holders = valid ? [...new Set((r.members ?? [r.xmax]).map(Number))] : [];
      const alive = holders.filter((x) => (lockOnly ? status.get(x) === 'in progress' : status.get(x) !== 'aborted'));
      const xmax = alive.length
        ? `${lockOnly ? 'lock' : 'xmax'} ${alive
            .map((x) => x - offset)
            .sort((a, b) => a - b)
            .join('+')}`
        : 'live';
      return `(${vals.join(',')}) xmin ${Number(r.xmin) - offset} ${xmax}`;
    });
  }

  private async cleanUp(): Promise<void> {
    this.current = {};
    this.knownWaits.clear();
    for (const s of this.sessions) s.queue = [];
    while (this.sessions.some((s) => s.running)) {
      for (const s of this.sessions) if (!s.running) await s.client.query('ROLLBACK');
      for (const s of this.sessions) if (s.running) await this.monitor.query('SELECT pg_cancel_backend($1)', [s.pid]);
      await sleep(5);
    }
    for (const s of this.sessions) await s.client.query('ROLLBACK');
  }
}

function toResult(r: pg.QueryArrayResult<(number | string | null)[]>): StatementResult {
  if (r.command === 'SELECT') {
    return {
      kind: 'rows',
      columns: r.fields.map((f) => f.name),
      rows: r.rows.map((row) => row.map((v) => (v === null ? null : Number(v)))),
    };
  }
  if (r.command === 'BEGIN' || r.command === 'COMMIT' || r.command === 'ROLLBACK') return { kind: 'tag', tag: r.command };
  return { kind: 'count', tag: r.command as 'INSERT' | 'UPDATE' | 'DELETE', count: r.rowCount ?? 0 };
}

function heapOf(state: EngineState): string[] {
  return state.versions.map((v) => {
    const lockers = v.lockers.map((l) => l.xid).sort((a, b) => a - b);
    const xmax = v.xmax !== null ? `xmax ${v.xmax}` : lockers.length ? `lock ${lockers.join('+')}` : 'live';
    return `(${v.vals.join(',')}) xmin ${v.xmin} ${xmax}`;
  });
}

/**
 * The engine's trace in the same shape. The engine words its errors as
 * PostgreSQL 16 to 18 do; 19 changed one message, for locking a deleted row.
 */
export function predict(trace: Trace, withHeap: boolean, major: number): ObservedFrame[] {
  return trace.frames.slice(1).map((frame) => {
    const finished: ObservedFrame['finished'] = {};
    for (const o of frame.outcomes) {
      if (o.status === 'done' && o.result) finished[o.step] = { result: o.result };
      if (o.status === 'error' && o.error) {
        const reworded = major >= 19 && o.error.kind === 'concurrent-delete';
        const message = reworded ? 'could not serialize access due to concurrent delete' : o.error.message;
        finished[o.step] = { code: o.error.code, message };
      }
    }
    return {
      finished,
      waits: frame.state.waits.map((w) => ({ lane: w.lane, on: [...w.on].sort((a, b) => a - b), step: w.step })),
      committed: frame.state.committed,
      heap: withHeap ? heapOf(frame.state) : null,
    };
  });
}
