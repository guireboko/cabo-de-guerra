import type { LockStrength, TableSchema } from './sql.ts';

/** `ru` is accepted because SQL has it; PostgreSQL runs it as READ COMMITTED. */
export type Level = 'ru' | 'rc' | 'rr' | 'ser';

export interface Step {
  lane: number;
  sql: string;
}

export interface Schedule {
  table: TableSchema & { rows: number[][] };
  /** One isolation level per lane; its length is the number of lanes (2 or 3). */
  levels: Level[];
  steps: Step[];
}

export interface MvccSnapshot {
  /** Every xid below this had finished. */
  xmin: number;
  /** Every xid from here on is invisible. */
  xmax: number;
  /** Xids between the two that were still running. */
  xip: number[];
}

export type StatementResult =
  | { kind: 'rows'; columns: string[]; rows: (number | null)[][] }
  | { kind: 'tag'; tag: 'BEGIN' | 'COMMIT' | 'ROLLBACK' }
  | { kind: 'count'; tag: 'INSERT' | 'UPDATE' | 'DELETE'; count: number };

export type ErrorKind =
  | 'concurrent-update'
  | 'concurrent-delete'
  | 'rw-dependency'
  | 'unique'
  | 'deadlock'
  | 'lock-not-available'
  | 'in-failed-transaction';

export interface EngineError {
  kind: ErrorKind;
  /** SQLSTATE */
  code: string;
  /** The message PostgreSQL sends. */
  message: string;
}

/** What happened inside a statement, in order. The UI turns these into prose. */
export type EngineEvent =
  | { type: 'begin'; level: Level }
  | { type: 'nested-begin' }
  | { type: 'no-transaction' }
  | { type: 'autocommit' }
  | { type: 'snapshot'; scope: 'statement' | 'transaction'; snapshot: MvccSnapshot }
  | { type: 'snapshot-reused'; snapshot: MvccSnapshot }
  | { type: 'sees-old-version'; id: number; vid: number; writer: string; writerState: 'running' | 'committed'; deleted: boolean }
  | { type: 'row-hidden'; id: number; vid: number; writer: string; writerState: 'running' | 'committed' }
  | { type: 'wait'; id: number; on: string; reason: 'row' | 'queue' | 'unique' }
  | { type: 'woke'; id: number; on: string; outcome: 'committed' | 'rolled-back' | 'queue' }
  | { type: 'recheck'; id: number; vid: number; passed: boolean }
  | { type: 'row-gone'; id: number }
  | { type: 'row-skipped'; id: number; on: string }
  | { type: 'locked'; id: number; vid: number; mode: LockStrength }
  | { type: 'wrote'; op: 'insert' | 'update' | 'delete'; id: number; vid: number; xid: number }
  | { type: 'rw-edge'; from: string; to: string }
  | { type: 'doomed'; tx: string }
  | { type: 'committed'; xid: number | null }
  | { type: 'rolled-back'; xid: number | null; afterError: boolean }
  | { type: 'closed-failed' };

export interface Outcome {
  step: number;
  lane: number;
  status: 'done' | 'blocked' | 'queued' | 'error';
  result: StatementResult | null;
  error: EngineError | null;
  events: EngineEvent[];
}

export type TxStatus = 'running' | 'failed' | 'committed' | 'rolled-back';

export interface TxView {
  label: string;
  lane: number;
  level: Level;
  xid: number | null;
  status: TxStatus;
  snapshot: MvccSnapshot | null;
  doomed: boolean;
}

export interface VersionView {
  vid: number;
  id: number;
  vals: number[];
  xmin: number;
  xminState: 'running' | 'committed' | 'aborted';
  /** Set by an UPDATE or DELETE that is running or committed. */
  xmax: number | null;
  xmaxState: 'running' | 'committed' | null;
  deleted: boolean;
  /** Running transactions holding a row lock without having changed the row. */
  lockers: { xid: number; mode: LockStrength }[];
  /** Lanes with an open transaction that would read this version right now. */
  seenBy: number[];
}

export interface WaitView {
  lane: number;
  step: number;
  id: number;
  on: number[];
  reason: 'row' | 'queue' | 'unique';
}

export interface ReadLockView {
  tx: string;
  scope: 'table' | 'page' | 'row' | 'index';
  id: number | null;
}

export interface EngineState {
  versions: VersionView[];
  /** Every transaction so far, oldest first. */
  transactions: TxView[];
  /** The open transaction of each lane, as an index into `transactions`. */
  open: (number | null)[];
  waits: WaitView[];
  readLocks: ReadLockView[];
  rwEdges: { from: string; to: string }[];
  committed: number[][];
}

export interface Frame {
  /** The scheduled step that produced this frame; -1 for the starting state. */
  step: number;
  /** That step first, then anything it unblocked, in the order it happened. */
  outcomes: Outcome[];
  state: EngineState;
}

export interface Trace {
  frames: Frame[];
  /**
   * When one event wakes several sessions they really do run at the same time.
   * This lists how many could have gone next at each such point, row by row.
   * The default trace always lets the one that waited longest go first.
   */
  races: number[];
}
