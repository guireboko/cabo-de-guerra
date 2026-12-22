import {
  indexKey,
  matches,
  parseSql,
  type Condition,
  type LockStrength,
  type SelectStatement,
  type Statement,
  type TableSchema,
  type WaitPolicy,
} from './sql.ts';
import { DangerousStructure, isConcurrent, Ssi, type SerializableTx } from './ssi.ts';
import type {
  EngineError,
  EngineEvent,
  EngineState,
  ErrorKind,
  Frame,
  Level,
  MvccSnapshot,
  Outcome,
  ReadLockView,
  Schedule,
  StatementResult,
  Trace,
  TxStatus,
} from './types.ts';

/** The transaction that loaded the starting rows. */
export const SETUP_XID = 100;

interface Version {
  vid: number;
  id: number;
  vals: number[];
  xmin: number;
  cmin: number;
  updater: { xid: number; cid: number; deleted: boolean } | null;
  /** ctid: the version that replaced this one. */
  next: number | null;
  lockers: { xid: number; mode: LockStrength }[];
  /** Created by INSERT, so the primary key index points straight at it. */
  indexed: boolean;
}

interface Tx {
  label: string;
  lane: number;
  level: Level;
  auto: boolean;
  xid: number | null;
  status: TxStatus;
  /** Transaction-wide snapshot (REPEATABLE READ and SERIALIZABLE). */
  snapshot: MvccSnapshot | null;
  /** Snapshot of the latest statement. */
  latest: MvccSnapshot | null;
  cid: number;
  ssi: SerializableTx | null;
}

type Wait =
  | { kind: 'xid'; xid: number; id: number; reason: 'row' | 'unique' }
  | { kind: 'tuple'; vid: number; mode: LockStrength; id: number; reason: 'queue' };

/**
 * A statement in progress. It yields when it has to wait, and also at a gap: a
 * point where it holds nothing in a half-finished state, so another session
 * that woke up at the same moment may cut in. There is one after each row, and
 * one between giving up an outdated version and locking the newest.
 */
type Task<T> = Generator<Wait | 'gap', T, void>;

interface Lane {
  tx: Tx | null;
  task: Task<StatementResult> | null;
  wait: Wait | null;
  /** At a gap, while another session is ready to run too. */
  paused: boolean;
  /** What the current statement has done since it was last reported. */
  events: EngineEvent[];
  waitingSince: number;
  outcomeOf: number;
  queue: number[];
  txCount: number;
}

class Failure extends Error {
  readonly error: EngineError;
  constructor(kind: ErrorKind, code: string, message: string) {
    super(message);
    this.error = { kind, code, message };
  }
}

const failures = {
  concurrentUpdate: () => new Failure('concurrent-update', '40001', 'could not serialize access due to concurrent update'),
  concurrentDelete: () => new Failure('concurrent-delete', '40001', 'could not serialize access due to concurrent delete'),
  /** Locking a deleted row. PostgreSQL 19 says "delete" here; up to 18 it says "update". */
  lockedDeleted: () => new Failure('concurrent-delete', '40001', 'could not serialize access due to concurrent update'),
  rwDependency: () =>
    new Failure('rw-dependency', '40001', 'could not serialize access due to read/write dependencies among transactions'),
  deadlock: () => new Failure('deadlock', '40P01', 'deadlock detected'),
  unique: (table: string) => new Failure('unique', '23505', `duplicate key value violates unique constraint "${table}_pkey"`),
  lockNotAvailable: (table: string) =>
    new Failure('lock-not-available', '55P03', `could not obtain lock on row in relation "${table}"`),
  inFailed: () =>
    new Failure(
      'in-failed-transaction',
      '25P02',
      'current transaction is aborted, commands ignored until end of transaction block',
    ),
};

type LockResult = 'ok' | 'updated' | 'deleted' | 'would-block';

const conflicts = (a: LockStrength, b: LockStrength): boolean => a === 'update' || b === 'update';

class Machine {
  private readonly table: TableSchema;
  private readonly heap: Version[] = [];
  private readonly lanes: Lane[];
  private readonly levels: Level[];
  private readonly transactions: Tx[] = [];
  private readonly statuses = new Map<number, 'running' | 'committed' | 'aborted'>([[SETUP_XID, 'committed']]);
  private readonly owners = new Map<number, Tx>();
  private nextXid = SETUP_XID + 1;
  private latestCompleted = SETUP_XID;
  private readonly tupleLocks: { vid: number; mode: LockStrength; lane: number }[] = [];
  private readonly ssi: Ssi;
  private readonly edges: { from: string; to: string }[] = [];
  /** The lane whose statement is executing right now. */
  private current = 0;
  private outcomes: Outcome[] = [];
  private clock = 0;
  private readonly choices: number[];
  readonly races: number[] = [];
  private readonly schedule: Schedule;

  constructor(schedule: Schedule, choices: number[]) {
    this.schedule = schedule;
    this.table = schedule.table;
    this.levels = schedule.levels;
    this.choices = [...choices];
    this.lanes = schedule.levels.map(() => ({
      tx: null,
      task: null,
      wait: null,
      paused: false,
      events: [],
      waitingSince: 0,
      outcomeOf: -1,
      queue: [],
      txCount: 0,
    }));
    for (const row of schedule.table.rows) this.addVersion(row, SETUP_XID, 0, true);
    this.ssi = new Ssi((event) => {
      if (event.type === 'edge') {
        this.edges.push({ from: event.from, to: event.to });
        this.emit({ type: 'rw-edge', from: event.from, to: event.to });
      } else this.emit(event);
    });
  }

  private emit(event: EngineEvent): void {
    this.lane(this.current).events.push(event);
  }

  // --- scheduling ---------------------------------------------------------

  play(index: number): Frame {
    this.outcomes = [];
    const step = this.schedule.steps[index];
    if (!step) throw new RangeError(`no step ${index}`);
    const lane = this.lane(step.lane);
    if (lane.wait || lane.queue.length > 0) {
      lane.queue.push(index);
      this.outcomes.push({ step: index, lane: step.lane, status: 'queued', result: null, error: null, events: [] });
    } else {
      this.start(index);
      this.settle();
      // Statements that arrived while their session was blocked run as soon as
      // it is free, in schedule order.
      for (;;) {
        const free = this.lanes.filter((l) => !l.wait && l.queue.length > 0).map((l) => l.queue[0] as number);
        if (free.length === 0) break;
        const next = Math.min(...free);
        this.lanes.find((l) => l.queue[0] === next)?.queue.shift();
        this.start(next);
        this.settle();
      }
    }
    return { step: index, outcomes: this.outcomes, state: this.view() };
  }

  private lane(index: number): Lane {
    const lane = this.lanes[index];
    if (!lane) throw new RangeError(`no lane ${index}`);
    return lane;
  }

  private start(index: number): void {
    const { lane: laneIndex, sql } = this.schedule.steps[index] as { lane: number; sql: string };
    const lane = this.lane(laneIndex);
    this.current = laneIndex;
    lane.outcomeOf = index;
    lane.task = this.execute(laneIndex, parseSql(sql, this.table));
    this.advance(laneIndex);
  }

  /** Sessions that could run now, in the order they started waiting. */
  private runnable(): number[] {
    return this.lanes
      .map((lane, index) => ({ lane, index }))
      .filter(({ lane, index }) => lane.paused || (lane.wait !== null && this.blockers(index).length === 0))
      .sort((x, y) => x.lane.waitingSince - y.lane.waitingSince)
      .map(({ index }) => index);
  }

  /** Let every session whose wait is over continue. */
  private settle(): void {
    for (;;) {
      const ready = this.runnable();
      if (ready.length === 0) return;
      let pick = 0;
      if (ready.length > 1) {
        this.races.push(ready.length);
        pick = Math.min(this.choices.shift() ?? 0, ready.length - 1);
      }
      this.current = ready[pick] as number;
      const lane = this.lane(this.current);
      lane.paused = false;
      const wait = lane.wait;
      if (wait) {
        const committed = wait.kind === 'xid' && this.statuses.get(wait.xid) === 'committed';
        this.emit({
          type: 'woke',
          id: wait.id,
          on: wait.kind === 'xid' ? (this.owners.get(wait.xid)?.label ?? '') : '',
          outcome: wait.kind === 'tuple' ? 'queue' : committed ? 'committed' : 'rolled-back',
        });
        lane.wait = null;
      }
      this.advance(this.current);
    }
  }

  /** Run a session's statement until it finishes, fails or has to wait. */
  private advance(laneIndex: number): void {
    const lane = this.lane(laneIndex);
    const task = lane.task as Task<StatementResult>;
    let injected: Failure | null = null;
    const report = (status: Outcome['status'], result: StatementResult | null, error: EngineError | null): void => {
      this.outcomes.push({ step: lane.outcomeOf, lane: laneIndex, status, result, error, events: lane.events });
      lane.events = [];
      if (status !== 'blocked') lane.task = null;
    };
    for (;;) {
      try {
        const turn: IteratorResult<Wait | 'gap', StatementResult> = injected ? task.throw(injected) : task.next();
        injected = null;
        if (turn.done) return report('done', turn.value, null);
        if (turn.value === 'gap') {
          if (this.runnable().length === 0) continue;
          lane.paused = true;
          return;
        }
        lane.wait = turn.value;
        lane.waitingSince = ++this.clock;
        const on = this.blockers(laneIndex);
        if (on.length === 0) {
          lane.wait = null;
          continue;
        }
        this.emit({ type: 'wait', id: turn.value.id, on: this.openLabel(on[0] as number), reason: turn.value.reason });
        if (this.closesCycle(laneIndex)) {
          lane.wait = null;
          injected = failures.deadlock();
          continue;
        }
        return report('blocked', null, null);
      } catch (thrown) {
        const failure = thrown instanceof DangerousStructure ? failures.rwDependency() : thrown;
        if (!(failure instanceof Failure)) throw thrown;
        const tx = lane.tx;
        if (tx && tx.status === 'running') {
          this.end(tx, false, true);
          const statement = parseSql((this.schedule.steps[lane.outcomeOf] as { sql: string }).sql, this.table);
          if (tx.auto || statement.kind === 'commit') {
            tx.status = 'rolled-back';
            lane.tx = null;
          }
        }
        return report('error', null, failure.error);
      }
    }
  }

  private openLabel(lane: number): string {
    return this.lane(lane).tx?.label ?? `T${lane + 1}`;
  }

  /** Lanes that a waiting lane is waiting for. */
  private blockers(laneIndex: number): number[] {
    const wait = this.lane(laneIndex).wait;
    if (!wait) return [];
    if (wait.kind === 'xid') {
      const owner = this.owners.get(wait.xid);
      return owner && this.statuses.get(wait.xid) === 'running' ? [owner.lane] : [];
    }
    return this.tupleLocks
      .filter((l) => l.vid === wait.vid && l.lane !== laneIndex && conflicts(l.mode, wait.mode))
      .map((l) => l.lane);
  }

  private closesCycle(start: number): boolean {
    const seen = new Set<number>();
    const pending = [...this.blockers(start)];
    while (pending.length > 0) {
      const lane = pending.pop() as number;
      if (lane === start) return true;
      if (seen.has(lane)) continue;
      seen.add(lane);
      pending.push(...this.blockers(lane));
    }
    return false;
  }

  // --- transactions -------------------------------------------------------

  private open(laneIndex: number, auto: boolean): Tx {
    const lane = this.lane(laneIndex);
    lane.txCount++;
    const tx: Tx = {
      label: lane.txCount === 1 ? `T${laneIndex + 1}` : `T${laneIndex + 1}.${lane.txCount}`,
      lane: laneIndex,
      level: this.levels[laneIndex] as Level,
      auto,
      xid: null,
      status: 'running',
      snapshot: null,
      latest: null,
      cid: 0,
      ssi: null,
    };
    this.transactions.push(tx);
    lane.tx = tx;
    return tx;
  }

  private xidOf(tx: Tx): number {
    if (tx.xid === null) {
      tx.xid = this.nextXid++;
      this.statuses.set(tx.xid, 'running');
      this.owners.set(tx.xid, tx);
      if (tx.ssi) tx.ssi.xid = tx.xid;
    }
    return tx.xid;
  }

  private takeSnapshot(tx: Tx): MvccSnapshot {
    const running = [...this.statuses].filter(([, s]) => s === 'running').map(([xid]) => xid);
    const xmax = this.latestCompleted + 1;
    return {
      xmin: Math.min(xmax, ...running),
      xmax,
      xip: running.filter((xid) => xid < xmax && xid !== tx.xid).sort((a, b) => a - b),
    };
  }

  private snapshotFor(tx: Tx): MvccSnapshot {
    if (tx.level === 'rc' || tx.level === 'ru') {
      const snapshot = this.takeSnapshot(tx);
      tx.latest = snapshot;
      this.emit({ type: 'snapshot', scope: 'statement', snapshot });
      return snapshot;
    }
    if (tx.snapshot) {
      this.emit({ type: 'snapshot-reused', snapshot: tx.snapshot });
      return tx.snapshot;
    }
    tx.snapshot = tx.latest = this.takeSnapshot(tx);
    if (tx.level === 'ser') tx.ssi = this.ssi.begin(tx.label, tx.snapshot);
    this.emit({ type: 'snapshot', scope: 'transaction', snapshot: tx.snapshot });
    return tx.snapshot;
  }

  private end(tx: Tx, commit: boolean, afterError = false): void {
    if (commit && tx.ssi) this.ssi.prepareCommit(tx.ssi);
    if (tx.xid !== null) {
      this.statuses.set(tx.xid, commit ? 'committed' : 'aborted');
      this.latestCompleted = Math.max(this.latestCompleted, tx.xid);
    }
    if (tx.ssi) this.ssi.finish(tx.ssi, commit, this.nextXid);
    if (!commit) {
      for (let i = this.edges.length - 1; i >= 0; i--) {
        const edge = this.edges[i];
        if (edge && (edge.from === tx.label || edge.to === tx.label)) this.edges.splice(i, 1);
      }
    }
    tx.status = commit ? 'committed' : afterError ? 'failed' : 'rolled-back';
    this.emit(commit ? { type: 'committed', xid: tx.xid } : { type: 'rolled-back', xid: tx.xid, afterError });
  }

  // --- visibility ---------------------------------------------------------

  private addVersion(vals: number[], xmin: number, cmin: number, indexed: boolean): Version {
    const version: Version = {
      vid: this.heap.length + 1,
      id: vals[0] as number,
      vals: [...vals],
      xmin,
      cmin,
      updater: null,
      next: null,
      lockers: [],
      indexed,
    };
    this.heap.push(version);
    return version;
  }

  private version(vid: number): Version {
    return this.heap[vid - 1] as Version;
  }

  private state(xid: number): 'running' | 'committed' | 'aborted' {
    return this.statuses.get(xid) ?? 'aborted';
  }

  /** The UPDATE or DELETE stamped on a version, unless it was rolled back. */
  private updater(v: Version): Version['updater'] {
    return v.updater && this.state(v.updater.xid) !== 'aborted' ? v.updater : null;
  }

  private lockers(v: Version): Version['lockers'] {
    return v.lockers.filter((l) => this.state(l.xid) === 'running');
  }

  private visible(v: Version, tx: Tx | null, cid: number, s: MvccSnapshot): boolean {
    const own = tx?.xid ?? null;
    if (v.xmin === own) {
      if (v.cmin >= cid) return false;
    } else if (isConcurrent(v.xmin, s) || this.state(v.xmin) !== 'committed') return false;
    const u = this.updater(v);
    if (!u) return true;
    if (u.xid === own) return u.cid >= cid;
    return isConcurrent(u.xid, s) || this.state(u.xid) !== 'committed';
  }

  /** HeapTupleSatisfiesDirty: sees uncommitted work, and says whose it is. */
  private dirty(v: Version, own: number | null): { visible: boolean; xmin: number | null; xmax: number | null } {
    const hidden = { visible: false, xmin: null, xmax: null };
    if (v.xmin !== own) {
      if (this.state(v.xmin) === 'aborted') return hidden;
      if (this.state(v.xmin) === 'running') return { visible: true, xmin: v.xmin, xmax: null };
    }
    const u = this.updater(v);
    if (!u) return { visible: true, xmin: null, xmax: null };
    if (u.xid === own || this.state(u.xid) === 'committed') return hidden;
    return { visible: true, xmin: null, xmax: u.xid };
  }

  // --- reading ------------------------------------------------------------

  /** HeapCheckForSerializableConflictOut */
  private checkConflictOut(tx: Tx, v: Version, visible: boolean): void {
    const me = tx.ssi;
    if (!me) return;
    this.ssi.checkDoomed(me);
    if (this.state(v.xmin) === 'aborted') return;
    const u = this.updater(v);
    let xid: number;
    if (this.state(v.xmin) === 'running' || !u) {
      if (visible) return;
      xid = v.xmin;
    } else {
      if (this.state(u.xid) === 'committed' && u.xid < me.snapshot.xmin) return;
      xid = visible ? u.xid : v.xmin;
    }
    if (xid === tx.xid || xid < me.snapshot.xmin) return;
    this.ssi.conflictOut(me, xid);
  }

  private explainRead(v: Version, visible: boolean, tx: Tx, cid: number, snapshot: MvccSnapshot): void {
    const who = (xid: number): { writer: string; writerState: 'running' | 'committed' } => ({
      writer: this.owners.get(xid)?.label ?? '',
      writerState: this.state(xid) === 'committed' ? 'committed' : 'running',
    });
    if (visible) {
      const u = this.updater(v);
      if (u && u.xid !== tx.xid) this.emit({ type: 'sees-old-version', id: v.id, vid: v.vid, deleted: u.deleted, ...who(u.xid) });
      return;
    }
    if (v.xmin === tx.xid || this.state(v.xmin) === 'aborted' || !isConcurrent(v.xmin, snapshot)) return;
    // Already covered by "sees-old-version" when an older version is visible.
    if (this.heap.some((o) => o.id === v.id && o.vid !== v.vid && this.visible(o, tx, cid, snapshot))) return;
    if (this.updater(v)) return;
    this.emit({ type: 'row-hidden', id: v.id, vid: v.vid, ...who(v.xmin) });
  }

  private *scan(tx: Tx, where: Condition[], cid: number, snapshot: MvccSnapshot): Generator<Version, void, void> {
    const key = indexKey(where);
    const cols = this.table.cols;
    if (key === null) {
      if (tx.ssi) this.ssi.readTable(tx.ssi);
      const found: Version[] = [];
      for (const v of [...this.heap]) {
        const visible = this.visible(v, tx, cid, snapshot);
        this.checkConflictOut(tx, v, visible);
        const relevant = matches(where, cols, v.vals);
        if (relevant) this.explainRead(v, visible, tx, cid, snapshot);
        if (visible && relevant) found.push(v);
      }
      yield* found;
      return;
    }
    // A condition such as "id = 1 AND id = 2" never reaches the table.
    if (!where.every((c) => c.col !== 'id' || matches([c], ['id'], [key]))) return;
    if (tx.ssi) this.ssi.readIndex(tx.ssi);
    for (const root of this.heap.filter((v) => v.indexed && v.id === key)) {
      for (let v: Version | null = root; v; v = v.next === null ? null : this.version(v.next)) {
        const visible = this.visible(v, tx, cid, snapshot);
        this.checkConflictOut(tx, v, visible);
        this.explainRead(v, visible, tx, cid, snapshot);
        if (visible) {
          if (tx.ssi) this.ssi.readRow(tx.ssi, v.vid, v.xmin);
          if (matches(where, cols, v.vals)) yield v;
          break;
        }
        if (this.state(v.xmin) === 'aborted') break;
      }
    }
  }

  // --- waiting ------------------------------------------------------------

  private *waitForXid(xid: number, id: number, reason: 'row' | 'unique'): Task<void> {
    while (this.state(xid) === 'running') yield { kind: 'xid', xid, id, reason };
  }

  /**
   * The heavyweight lock PostgreSQL takes on a row before waiting for its
   * holder, so that later arrivals queue behind the first one.
   */
  private *queueForRow(tx: Tx, v: Version, mode: LockStrength, policy: WaitPolicy): Task<boolean> {
    if (this.tupleLocks.some((l) => l.vid === v.vid && l.lane === tx.lane)) return true;
    const taken = (): boolean => this.tupleLocks.some((l) => l.vid === v.vid && conflicts(l.mode, mode));
    while (taken()) {
      if (policy === 'skip') return false;
      if (policy === 'nowait') throw failures.lockNotAvailable(this.table.name);
      yield { kind: 'tuple', vid: v.vid, mode, id: v.id, reason: 'queue' };
    }
    this.tupleLocks.push({ vid: v.vid, mode, lane: tx.lane });
    return true;
  }

  private leaveQueue(tx: Tx, v: Version): void {
    const at = this.tupleLocks.findIndex((l) => l.vid === v.vid && l.lane === tx.lane);
    if (at >= 0) this.tupleLocks.splice(at, 1);
  }

  /** Who stands in the way of `tx` taking `mode` on this version, in xid order. */
  private holders(tx: Tx, v: Version, mode: LockStrength): number[] {
    const u = this.updater(v);
    if (u && this.state(u.xid) === 'running' && u.xid !== tx.xid) return [u.xid];
    return this.lockers(v)
      .filter((l) => l.xid !== tx.xid && conflicts(l.mode, mode))
      .map((l) => l.xid)
      .sort((a, b) => a - b);
  }

  /** The state of a version nobody is still working on. */
  private settledState(tx: Tx, v: Version): 'ok' | 'updated' | 'deleted' {
    const u = this.updater(v);
    if (!u || u.xid === tx.xid) return 'ok';
    return u.deleted ? 'deleted' : 'updated';
  }

  /** The wait shared by heap_update, heap_delete and heap_lock_tuple. */
  private *waitForRow(tx: Tx, v: Version, mode: LockStrength, policy: WaitPolicy, lockingOnly: boolean): Task<LockResult> {
    try {
      while (this.holders(tx, v, mode).length > 0) {
        // A session that already shares the row does not queue again.
        const sharing = this.lockers(v).some((l) => l.xid === tx.xid);
        if (!sharing && !(yield* this.queueForRow(tx, v, mode, policy))) return 'would-block';
        const updating = this.updater(v) !== null;
        for (const xid of this.holders(tx, v, mode)) {
          if (policy === 'skip') return 'would-block';
          if (policy === 'nowait') throw failures.lockNotAvailable(this.table.name);
          yield* this.waitForXid(xid, v.id, 'row');
        }
        if (lockingOnly && updating && v.next !== null) {
          const result = yield* this.lockNewerVersions(tx, v.next, mode);
          if (result !== 'ok') return result;
        }
      }
      return this.settledState(tx, v);
    } finally {
      // Released once the caller has stamped the row, which happens without
      // another session getting a turn.
      this.leaveQueue(tx, v);
    }
  }

  /** heap_lock_updated_tuple: carry the lock along the chain of newer versions. */
  private *lockNewerVersions(tx: Tx, from: number, mode: LockStrength): Task<'ok' | 'updated' | 'deleted'> {
    const xid = this.xidOf(tx);
    let vid: number | null = from;
    while (vid !== null) {
      const v = this.version(vid);
      for (;;) {
        if (this.state(v.xmin) === 'aborted') return 'ok';
        const blocker = this.holders(tx, v, mode)[0];
        if (blocker === undefined) break;
        yield* this.waitForXid(blocker, v.id, 'row');
      }
      const settled = this.settledState(tx, v);
      if (settled !== 'ok') return settled;
      if (!this.updater(v)) this.stampLock(v, xid, mode);
      vid = this.updater(v) ? v.next : null;
    }
    return 'ok';
  }

  private stampLock(v: Version, xid: number, mode: LockStrength): void {
    const mine = this.lockers(v).find((l) => l.xid === xid);
    const strongest = mine?.mode === 'update' ? 'update' : mode;
    v.lockers = [...this.lockers(v).filter((l) => l.xid !== xid), { xid, mode: strongest }];
    v.updater = null;
    v.next = null;
  }

  // --- row locks ----------------------------------------------------------

  /** heap_lock_tuple */
  private *lockVersion(tx: Tx, v: Version, mode: LockStrength, policy: WaitPolicy): Task<LockResult> {
    const result = yield* this.waitForRow(tx, v, mode, policy, true);
    if (result === 'ok' && !this.updater(v)) this.stampLock(v, this.xidOf(tx), mode);
    return result;
  }

  /**
   * heapam_tuple_lock. In READ COMMITTED, a row that changed while we waited is
   * followed to its newest version.
   */
  private *lockRow(
    tx: Tx,
    start: Version,
    mode: LockStrength,
    policy: WaitPolicy,
  ): Task<{ result: LockResult; version: Version; moved: boolean }> {
    let v = start;
    let moved = false;
    const follow = tx.level === 'rc' || tx.level === 'ru';
    for (;;) {
      const result = yield* this.lockVersion(tx, v, mode, policy);
      if (result !== 'updated' || !follow) return { result, version: v, moved };
      moved = true;
      yield 'gap';
      let next = this.version(v.next as number);
      for (;;) {
        const seen = this.dirty(next, tx.xid);
        if (seen.visible) {
          if (seen.xmax === null) break;
          if (policy === 'skip') return { result: 'would-block', version: next, moved };
          if (policy === 'nowait') throw failures.lockNotAvailable(this.table.name);
          yield* this.waitForXid(seen.xmax, next.id, 'row');
          continue;
        }
        if (next.next === null) return { result: 'deleted', version: next, moved };
        next = this.version(next.next);
      }
      v = next;
    }
  }

  // --- statements ---------------------------------------------------------

  private *execute(laneIndex: number, s: Statement): Task<StatementResult> {
    const lane = this.lane(laneIndex);
    const open = lane.tx;

    if (open?.status === 'failed') {
      if (s.kind !== 'commit' && s.kind !== 'rollback') throw failures.inFailed();
      open.status = 'rolled-back';
      lane.tx = null;
      this.emit({ type: 'closed-failed' });
      return { kind: 'tag', tag: 'ROLLBACK' };
    }

    switch (s.kind) {
      case 'begin': {
        if (open) this.emit({ type: 'nested-begin' });
        else this.emit({ type: 'begin', level: this.open(laneIndex, false).level });
        return { kind: 'tag', tag: 'BEGIN' };
      }
      case 'commit':
      case 'rollback': {
        if (open) {
          this.end(open, s.kind === 'commit');
          lane.tx = null;
        } else this.emit({ type: 'no-transaction' });
        return { kind: 'tag', tag: s.kind === 'commit' ? 'COMMIT' : 'ROLLBACK' };
      }
    }

    if (!open) this.emit({ type: 'autocommit' });
    const tx = open ?? this.open(laneIndex, true);
    const snapshot = this.snapshotFor(tx);
    tx.cid++;
    let result: StatementResult;
    if (s.kind === 'select') result = yield* this.select(tx, s, snapshot);
    else if (s.kind === 'insert') result = yield* this.insert(tx, s.values);
    else result = yield* this.modify(tx, s, snapshot);
    if (tx.auto) {
      this.end(tx, true);
      lane.tx = null;
    }
    return result;
  }

  private *select(tx: Tx, s: SelectStatement, snapshot: MvccSnapshot): Task<StatementResult> {
    const cols = this.table.cols;
    const rows: number[][] = [];
    const source =
      indexKey(s.where) === null
        ? [...this.scan(tx, s.where, tx.cid, snapshot)].sort((a, b) => a.id - b.id)
        : this.scan(tx, s.where, tx.cid, snapshot);
    for (const v of source) {
      if (s.lock === null) rows.push(v.vals);
      else {
        const locked = yield* this.lockRow(tx, v, s.lock, s.wait);
        if (locked.result === 'would-block') {
          this.emit({ type: 'row-skipped', id: v.id, on: this.holderLabel(tx, v, s.lock) });
          continue;
        }
        if (locked.result !== 'ok') {
          if (tx.snapshot) throw locked.result === 'deleted' ? failures.lockedDeleted() : failures.concurrentUpdate();
          this.emit({ type: 'row-gone', id: v.id });
          continue;
        }
        if (locked.moved) {
          const passed = matches(s.where, cols, locked.version.vals);
          this.emit({ type: 'recheck', id: v.id, vid: locked.version.vid, passed });
          if (!passed) continue;
        }
        this.emit({ type: 'locked', id: v.id, vid: locked.version.vid, mode: s.lock });
        rows.push(locked.version.vals);
      }
      if (s.limit !== null && rows.length >= s.limit) break;
      if (s.lock !== null) yield 'gap';
    }
    if (s.aggregate) {
      const a = s.aggregate;
      if (a.fn === 'count') return { kind: 'rows', columns: ['count'], rows: [[rows.length]] };
      const values = rows.map((r) => r[cols.indexOf(a.col)] as number);
      let value: number | null = null;
      if (values.length > 0) {
        value = a.fn === 'sum' ? values.reduce((x, y) => x + y, 0) : a.fn === 'min' ? Math.min(...values) : Math.max(...values);
      }
      return { kind: 'rows', columns: [a.fn], rows: [[value]] };
    }
    const columns = s.columns ?? cols;
    return { kind: 'rows', columns: [...columns], rows: rows.map((r) => columns.map((c) => r[cols.indexOf(c)] as number)) };
  }

  private holderLabel(tx: Tx, v: Version, mode: LockStrength): string {
    const xid = this.holders(tx, v, mode)[0];
    if (xid !== undefined) return this.owners.get(xid)?.label ?? '';
    const queued = this.tupleLocks.find((l) => l.vid === v.vid && l.lane !== tx.lane);
    return queued ? this.openLabel(queued.lane) : '';
  }

  private *insert(tx: Tx, values: number[]): Task<StatementResult> {
    const xid = this.xidOf(tx);
    const id = values[0] as number;
    if (tx.ssi) this.ssi.conflictIn(tx.ssi, 'insert');
    const mine = this.addVersion(values, xid, tx.cid, false);
    // _bt_check_unique: wait for anyone whose outcome decides whether the key is free.
    for (;;) {
      let blocker: number | null = null;
      let duplicate = false;
      for (const root of this.heap.filter((v) => v.indexed && v.id === id)) {
        for (let v: Version | null = root; v; v = v.next === null ? null : this.version(v.next)) {
          const seen = this.dirty(v, xid);
          if (!seen.visible) continue;
          blocker = seen.xmin ?? seen.xmax;
          duplicate = blocker === null;
          break;
        }
        if (blocker !== null || duplicate) break;
      }
      if (duplicate) {
        if (tx.ssi) this.ssi.conflictIn(tx.ssi, 'index');
        throw failures.unique(this.table.name);
      }
      if (blocker === null) break;
      yield* this.waitForXid(blocker, id, 'unique');
    }
    if (tx.ssi) this.ssi.conflictIn(tx.ssi, 'index');
    mine.indexed = true;
    this.emit({ type: 'wrote', op: 'insert', id, vid: mine.vid, xid });
    return { kind: 'count', tag: 'INSERT', count: 1 };
  }

  private *modify(tx: Tx, s: Extract<Statement, { kind: 'update' | 'delete' }>, snapshot: MvccSnapshot): Task<StatementResult> {
    const cols = this.table.cols;
    let count = 0;
    for (const found of this.scan(tx, s.where, tx.cid, snapshot)) {
      const xid = this.xidOf(tx);
      let v = found;
      const result = yield* this.waitForRow(tx, v, 'update', 'block', false);
      if (result !== 'ok') {
        if (tx.snapshot) throw result === 'deleted' ? failures.concurrentDelete() : failures.concurrentUpdate();
        // READ COMMITTED: lock the newest version and test the WHERE again.
        yield 'gap';
        const locked = result === 'updated' ? yield* this.lockRow(tx, v, 'update', 'block') : null;
        if (!locked || locked.result !== 'ok') {
          this.emit({ type: 'row-gone', id: v.id });
          continue;
        }
        v = locked.version;
        const passed = matches(s.where, cols, v.vals);
        this.emit({ type: 'recheck', id: v.id, vid: v.vid, passed });
        if (!passed) continue;
      }
      if (tx.ssi) this.ssi.conflictIn(tx.ssi, { vid: v.vid });
      const ownLock = this.lockers(v).filter((l) => l.xid === xid);
      v.lockers = [];
      v.updater = { xid, cid: tx.cid, deleted: s.kind === 'delete' };
      v.next = null;
      if (s.kind === 'update') {
        const vals = [...v.vals];
        for (const { col, expr } of s.set) {
          vals[cols.indexOf(col)] = (expr.col === null ? 0 : (v.vals[cols.indexOf(expr.col)] as number)) + expr.value;
        }
        const created = this.addVersion(vals, xid, tx.cid, false);
        // A row this transaction had locked stays locked in its new version.
        created.lockers = ownLock;
        v.next = created.vid;
        this.emit({ type: 'wrote', op: 'update', id: v.id, vid: created.vid, xid });
      } else this.emit({ type: 'wrote', op: 'delete', id: v.id, vid: v.vid, xid });
      count++;
      yield 'gap';
    }
    return { kind: 'count', tag: s.kind === 'update' ? 'UPDATE' : 'DELETE', count };
  }

  // --- what the UI and the tests look at ----------------------------------

  view(): EngineState {
    const open = this.lanes.map((l) => (l.tx ? this.transactions.indexOf(l.tx) : null));
    const readers = this.lanes.flatMap((l, lane) =>
      l.tx && l.tx.status === 'running'
        ? [
            {
              lane,
              tx: l.tx,
              snapshot: l.tx.snapshot ?? (l.wait ? (l.tx.latest ?? this.takeSnapshot(l.tx)) : this.takeSnapshot(l.tx)),
            },
          ]
        : [],
    );
    const readLocks: ReadLockView[] = this.ssi.transactions().flatMap((t) => {
      const locks: ReadLockView[] = [];
      if (t.lockTable) locks.push({ tx: t.label, scope: 'table', id: null });
      if (t.lockPage) locks.push({ tx: t.label, scope: 'page', id: null });
      for (const vid of t.lockRows) locks.push({ tx: t.label, scope: 'row', id: this.version(vid).id });
      if (t.lockIndex) locks.push({ tx: t.label, scope: 'index', id: null });
      return locks;
    });
    return {
      versions: this.heap.map((v) => {
        const u = this.updater(v);
        return {
          vid: v.vid,
          id: v.id,
          vals: [...v.vals],
          xmin: v.xmin,
          xminState: this.state(v.xmin),
          xmax: u?.xid ?? null,
          xmaxState: u ? (this.state(u.xid) as 'running' | 'committed') : null,
          deleted: u?.deleted ?? false,
          lockers: this.lockers(v).map((l) => ({ ...l })),
          seenBy: readers.filter((r) => this.visible(v, r.tx, r.tx.cid + 1, r.snapshot)).map((r) => r.lane),
        };
      }),
      transactions: this.transactions.map((t) => ({
        label: t.label,
        lane: t.lane,
        level: t.level,
        xid: t.xid,
        status: t.status,
        snapshot: t.latest && { ...t.latest, xip: [...t.latest.xip] },
        doomed: t.status === 'running' && (t.ssi?.doomed ?? false),
      })),
      open,
      waits: this.lanes.flatMap((l, lane) =>
        l.wait ? [{ lane, step: l.outcomeOf, id: l.wait.id, on: this.blockers(lane), reason: l.wait.reason }] : [],
      ),
      readLocks,
      rwEdges: this.edges.map((e) => ({ ...e })),
      committed: this.heap
        .filter((v) => {
          const u = this.updater(v);
          return this.state(v.xmin) === 'committed' && !(u && this.state(u.xid) === 'committed');
        })
        .map((v) => [...v.vals])
        .sort((a, b) => (a[0] as number) - (b[0] as number)),
    };
  }
}

/**
 * Play a whole schedule. Pure and deterministic: the same input always gives
 * the same trace. `choices` picks who runs first at each wake-up race.
 */
export function run(schedule: Schedule, choices: number[] = []): Trace {
  const machine = new Machine(schedule, choices);
  const frames: Frame[] = [{ step: -1, outcomes: [], state: machine.view() }];
  schedule.steps.forEach((_, index) => frames.push(machine.play(index)));
  return { frames, races: machine.races };
}

/** Every trace PostgreSQL could legally produce under the model's wake-up races. */
export function runAll(schedule: Schedule, limit = 512): Trace[] {
  const traces: Trace[] = [];
  const pending: number[][] = [[]];
  while (pending.length > 0 && traces.length < limit) {
    const choices = pending.pop() as number[];
    const trace = run(schedule, choices);
    traces.push(trace);
    for (let i = trace.races.length - 1; i >= choices.length; i--) {
      for (let pick = 1; pick < (trace.races[i] as number); pick++) {
        pending.push([...choices, ...Array<number>(i - choices.length).fill(0), pick]);
      }
    }
  }
  return traces;
}
