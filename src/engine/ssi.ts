import type { MvccSnapshot } from './types.ts';

/**
 * Serializable Snapshot Isolation, following the bookkeeping in PostgreSQL's
 * predicate.c: SIREAD locks, rw-antidependency edges and the "dangerous
 * structure" test. Not modelled: declared READ ONLY / DEFERRABLE transactions,
 * summarising old transactions under memory pressure, and two-phase commit.
 */

/** max_pred_locks_per_page: the third row lock on a page becomes a page lock. */
const MAX_ROW_LOCKS_PER_PAGE = 2;

export interface SerializableTx {
  label: string;
  snapshot: MvccSnapshot;
  xid: number | null;
  lastCommitBeforeSnapshot: number;
  prepareSeq: number;
  commitSeq: number;
  finishedBefore: number;
  prepared: boolean;
  committed: boolean;
  doomed: boolean;
  rolledBack: boolean;
  wrote: boolean;
  readOnly: boolean;
  /** Had an out-edge to a transaction that committed before it did. */
  conflictOut: boolean;
  earliestOutConflict: number;
  outEdges: Set<SerializableTx>;
  inEdges: Set<SerializableTx>;
  lockTable: boolean;
  lockPage: boolean;
  lockIndex: boolean;
  lockRows: Set<number>;
}

export type SsiListener = (event: { type: 'edge'; from: string; to: string } | { type: 'doomed'; tx: string }) => void;

/** Thrown when the current transaction must fail with SQLSTATE 40001. */
export class DangerousStructure extends Error {}

export class Ssi {
  private readonly all = new Set<SerializableTx>();
  private lastCommitSeq = 1;
  private readonly notify: SsiListener;

  constructor(notify: SsiListener) {
    this.notify = notify;
  }

  begin(label: string, snapshot: MvccSnapshot): SerializableTx {
    const tx: SerializableTx = {
      label,
      snapshot,
      xid: null,
      lastCommitBeforeSnapshot: this.lastCommitSeq,
      prepareSeq: Infinity,
      commitSeq: Infinity,
      finishedBefore: 0,
      prepared: false,
      committed: false,
      doomed: false,
      rolledBack: false,
      wrote: false,
      readOnly: false,
      conflictOut: false,
      earliestOutConflict: Infinity,
      outEdges: new Set(),
      inEdges: new Set(),
      lockTable: false,
      lockPage: false,
      lockIndex: false,
      lockRows: new Set(),
    };
    this.all.add(tx);
    return tx;
  }

  transactions(): SerializableTx[] {
    return [...this.all];
  }

  // --- SIREAD locks -------------------------------------------------------

  readTable(me: SerializableTx): void {
    me.lockTable = true;
    me.lockPage = false;
    me.lockRows.clear();
  }

  readIndex(me: SerializableTx): void {
    me.lockIndex = true;
  }

  readRow(me: SerializableTx, vid: number, writtenBy: number): void {
    if (writtenBy === me.xid || me.lockTable || me.lockPage) return;
    me.lockRows.add(vid);
    if (me.lockRows.size > MAX_ROW_LOCKS_PER_PAGE) {
      me.lockPage = true;
      me.lockRows.clear();
    }
  }

  // --- conflicts ----------------------------------------------------------

  /** PostgreSQL checks this for every row version a scan touches. */
  checkDoomed(me: SerializableTx): void {
    if (me.doomed) throw new DangerousStructure();
  }

  /** `me` read past a version written by `writerXid` that its snapshot cannot see. */
  conflictOut(me: SerializableTx, writerXid: number): void {
    this.checkDoomed(me);
    if (writerXid === me.xid) return;
    const writer = [...this.all].find((t) => t.xid === writerXid);
    if (!writer || writer.doomed) return;
    if (me.readOnly && writer.committed && (!writer.conflictOut || me.lastCommitBeforeSnapshot < writer.earliestOutConflict)) {
      return;
    }
    if (!isConcurrent(writerXid, me.snapshot)) return;
    if (me.outEdges.has(writer)) return;
    this.addEdge(me, writer, me);
  }

  /** `me` is about to write. `target` says which SIREAD locks would notice. */
  conflictIn(me: SerializableTx, target: { vid: number } | 'insert' | 'index'): void {
    this.checkDoomed(me);
    me.wrote = true;
    if (typeof target === 'object') {
      this.conflictWith(me, (t) => t.lockRows.has(target.vid));
      me.lockRows.delete(target.vid);
      this.conflictWith(me, (t) => t.lockPage);
      this.conflictWith(me, (t) => t.lockTable);
    } else if (target === 'insert') {
      this.conflictWith(me, (t) => t.lockTable);
    } else {
      this.conflictWith(me, (t) => t.lockIndex);
    }
  }

  private conflictWith(me: SerializableTx, holds: (t: SerializableTx) => boolean): void {
    for (const reader of [...this.all]) {
      if (reader === me || !holds(reader) || reader.doomed) continue;
      if (reader.committed && !(me.snapshot.xmin < reader.finishedBefore)) continue;
      if (reader.outEdges.has(me)) continue;
      this.addEdge(reader, me, me);
    }
  }

  private addEdge(reader: SerializableTx, writer: SerializableTx, me: SerializableTx): void {
    this.notify({ type: 'edge', from: reader.label, to: writer.label });
    this.failOnDangerousStructure(reader, writer, me);
    reader.outEdges.add(writer);
    writer.inEdges.add(reader);
  }

  /** OnConflict_CheckForSerializationFailure */
  private failOnDangerousStructure(reader: SerializableTx, writer: SerializableTx, me: SerializableTx): void {
    let failure = writer.committed && writer.conflictOut;

    if (!failure) {
      for (const t2 of writer.outEdges) {
        if (
          t2.prepared &&
          (!reader.committed || t2.prepareSeq <= reader.commitSeq) &&
          (!writer.committed || t2.prepareSeq <= writer.commitSeq) &&
          (!reader.readOnly || t2.prepareSeq <= reader.lastCommitBeforeSnapshot)
        ) {
          failure = true;
          break;
        }
      }
    }

    if (!failure && writer.prepared && !reader.readOnly) {
      for (const t0 of reader.inEdges) {
        if (
          !t0.doomed &&
          (!t0.committed || t0.commitSeq >= writer.prepareSeq) &&
          (!t0.readOnly || t0.lastCommitBeforeSnapshot >= writer.prepareSeq)
        ) {
          failure = true;
          break;
        }
      }
    }

    if (!failure) return;
    if (me === writer || writer.prepared) throw new DangerousStructure();
    this.doom(writer);
  }

  private doom(tx: SerializableTx): void {
    tx.doomed = true;
    this.notify({ type: 'doomed', tx: tx.label });
  }

  // --- end of transaction -------------------------------------------------

  /** PreCommit_CheckForSerializationFailure */
  prepareCommit(me: SerializableTx): void {
    this.checkDoomed(me);
    for (const near of me.inEdges) {
      if (near.committed || near.doomed) continue;
      for (const far of near.inEdges) {
        if (far === me || (!far.committed && !far.readOnly && !far.doomed)) {
          this.doom(near);
          break;
        }
      }
    }
    me.prepareSeq = ++this.lastCommitSeq;
    me.prepared = true;
  }

  /** ReleasePredicateLocks. SIREAD locks outlive the commit while others overlap. */
  finish(me: SerializableTx, committed: boolean, nextXid: number): void {
    me.finishedBefore = nextXid;
    if (committed) {
      me.committed = true;
      me.commitSeq = ++this.lastCommitSeq;
      if (!me.wrote) me.readOnly = true;
    } else {
      me.doomed = true;
      me.rolledBack = true;
    }
    for (const other of [...me.outEdges]) {
      if (committed && !me.readOnly && other.committed) {
        me.earliestOutConflict = Math.min(me.earliestOutConflict, other.prepareSeq);
        me.conflictOut = true;
      }
      if (!committed || other.committed || other.lastCommitBeforeSnapshot >= this.lastCommitSeq) unlink(me, other);
    }
    for (const other of [...me.inEdges]) {
      if (!committed || other.committed || other.readOnly) unlink(other, me);
    }
    const active = [...this.all].filter((t) => !t.committed && !t.rolledBack);
    const oldest = active.length ? Math.min(...active.map((t) => t.snapshot.xmin)) : null;
    for (const t of [...this.all]) {
      if (!t.committed && !t.rolledBack) continue;
      if (t.rolledBack || oldest === null || t.finishedBefore <= oldest) {
        for (const o of [...t.outEdges]) unlink(t, o);
        for (const o of [...t.inEdges]) unlink(o, t);
        this.all.delete(t);
      }
    }
  }
}

function unlink(from: SerializableTx, to: SerializableTx): void {
  from.outEdges.delete(to);
  to.inEdges.delete(from);
}

/** XidInMVCCSnapshot: was this xid still running (or not yet started)? */
export function isConcurrent(xid: number, s: MvccSnapshot): boolean {
  if (xid < s.xmin) return false;
  if (xid >= s.xmax) return true;
  return s.xip.includes(xid);
}
