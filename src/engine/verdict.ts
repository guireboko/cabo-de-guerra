import { run } from './engine.ts';
import { parseSql } from './sql.ts';
import type { Schedule, StatementResult, Step, Trace } from './types.ts';

/**
 * Could the committed transactions have run one after another? The answer comes
 * from trying: replay them in every serial order and look for one where every
 * statement returns the same thing and the table ends up the same.
 */
export type Verdict =
  | { kind: 'serial'; order: string[] }
  | { kind: 'anomaly' }
  /** Nothing committed, or only one transaction did: no order to argue about. */
  | { kind: 'trivial'; committed: number }
  | { kind: 'too-many' };

const MAX_TRANSACTIONS = 6;

interface Committed {
  label: string;
  steps: number[];
}

/** The schedule steps that belong to each committed transaction. */
function committedTransactions(schedule: Schedule, trace: Trace): Committed[] {
  const last = trace.frames.at(-1);
  if (!last) return [];
  // Outcomes in the order they really started, which is schedule order per lane.
  const finished = new Map<number, 'done' | 'error'>();
  for (const frame of trace.frames) {
    for (const o of frame.outcomes) if (o.status === 'done' || o.status === 'error') finished.set(o.step, o.status);
  }
  const committed: Committed[] = [];
  schedule.levels.forEach((_, lane) => {
    const transactions = last.state.transactions.filter((t) => t.lane === lane);
    let index = -1;
    let open = false;
    let steps: number[] = [];
    const close = (): void => {
      const tx = transactions[index];
      if (tx?.status === 'committed') committed.push({ label: tx.label, steps });
      open = false;
      steps = [];
    };
    schedule.steps.forEach((step, i) => {
      if (step.lane !== lane || !finished.has(i)) return;
      const { kind } = parseSql(step.sql, schedule.table);
      if (kind === 'begin') {
        if (!open) {
          index++;
          open = true;
        }
      } else if (kind === 'commit' || kind === 'rollback') {
        if (open) close();
      } else if (open) steps.push(i);
      else {
        index++;
        steps = [i];
        close();
      }
    });
  });
  return committed;
}

function results(trace: Trace): Map<number, StatementResult | null> {
  const map = new Map<number, StatementResult | null>();
  for (const frame of trace.frames) for (const o of frame.outcomes) if (o.status !== 'queued') map.set(o.step, o.result);
  return map;
}

function* permutations<T>(items: T[]): Generator<T[], void, void> {
  if (items.length <= 1) {
    yield items;
    return;
  }
  for (let i = 0; i < items.length; i++) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const tail of permutations(rest)) yield [items[i] as T, ...tail];
  }
}

export function judge(schedule: Schedule, trace: Trace): Verdict {
  const committed = committedTransactions(schedule, trace);
  if (committed.length <= 1) return { kind: 'trivial', committed: committed.length };
  if (committed.length > MAX_TRANSACTIONS) return { kind: 'too-many' };
  const actual = results(trace);
  const finalRows = JSON.stringify(trace.frames.at(-1)?.state.committed);
  for (const order of permutations(committed)) {
    const steps: Step[] = [];
    const origin: number[] = [];
    for (const tx of order) {
      steps.push({ lane: 0, sql: 'BEGIN' });
      origin.push(-1);
      for (const i of tx.steps) {
        steps.push({ lane: 0, sql: (schedule.steps[i] as Step).sql });
        origin.push(i);
      }
      steps.push({ lane: 0, sql: 'COMMIT' });
      origin.push(-1);
    }
    const serial = run({ table: schedule.table, levels: ['rc'], steps });
    const got = results(serial);
    const same = origin.every((i, at) => i === -1 || JSON.stringify(got.get(at)) === JSON.stringify(actual.get(i)));
    if (same && JSON.stringify(serial.frames.at(-1)?.state.committed) === finalRows) {
      return { kind: 'serial', order: order.map((t) => t.label) };
    }
  }
  return { kind: 'anomaly' };
}
