import { describe, expect, it } from 'vitest';
import { run, runAll } from '../src/engine/engine.ts';
import type { Level, Outcome, Schedule, Trace } from '../src/engine/types.ts';
import { judge } from '../src/engine/verdict.ts';
import { scenarios } from '../src/scenarios.ts';
import { randomSchedule } from './support/random.ts';

function scenario(id: string, change: { levels?: Level; steps?: Record<number, string> } = {}): Schedule {
  const found = scenarios.find((s) => s.id === id);
  if (!found) throw new Error(id);
  return {
    table: found.table,
    levels: change.levels ? found.levels.map(() => change.levels as Level) : found.levels,
    steps: found.steps.map((s, i) => ({ ...s, sql: change.steps?.[i] ?? s.sql })),
  };
}

const last = (trace: Trace) => trace.frames.at(-1)?.state;
const outcomes = (trace: Trace): Outcome[] => trace.frames.flatMap((f) => f.outcomes);
const errors = (trace: Trace): string[] =>
  outcomes(trace).flatMap((o) => (o.error ? [`${o.step} T${o.lane + 1} ${o.error.kind}`] : []));
const rows = (trace: Trace, step: number) => {
  const result = outcomes(trace).findLast((o) => o.step === step)?.result;
  return result?.kind === 'rows' ? result.rows : result;
};

describe('what each scenario claims', () => {
  it('non-repeatable read: gone at REPEATABLE READ', () => {
    const rc = run(scenario('non-repeatable-read'));
    expect([rows(rc, 1), rows(rc, 5)]).toEqual([[[100]], [[70]]]);
    const rr = run(scenario('non-repeatable-read', { levels: 'rr' }));
    expect([rows(rr, 1), rows(rr, 5)]).toEqual([[[100]], [[100]]]);
  });

  it('phantom: PostgreSQL has none at REPEATABLE READ', () => {
    expect(rows(run(scenario('phantom')), 5)).toEqual([[3]]);
    expect(rows(run(scenario('phantom', { levels: 'rr' })), 5)).toEqual([[2]]);
  });

  it('the DELETE that misses: zero rows, or an error at REPEATABLE READ', () => {
    const rc = run(scenario('where-recheck'));
    expect(rows(rc, 3)).toEqual({ kind: 'count', tag: 'DELETE', count: 0 });
    expect(last(rc)?.committed).toEqual([
      [1, 10],
      [2, 11],
    ]);
    expect(errors(run(scenario('where-recheck', { levels: 'rr' })))[0]).toBe('3 T2 concurrent-update');
  });

  it('lost update: the anomaly, then three fixes', () => {
    const lost = scenario('lost-update');
    expect(judge(lost, run(lost))).toEqual({ kind: 'anomaly' });
    expect(last(run(lost))?.committed).toEqual([[1, 9]]);
    for (const id of ['fix-atomic', 'fix-for-update', 'fix-repeatable-read']) {
      const fixed = scenario(id);
      expect(last(run(fixed))?.committed, id).toEqual([[1, 8]]);
      expect(judge(fixed, run(fixed)).kind, id).toBe('serial');
    }
    expect(errors(run(scenario('fix-for-update', { levels: 'rr' })))[0]).toBe('3 T2 concurrent-update');
  });

  it('write skew: allowed at REPEATABLE READ, stopped at SERIALIZABLE', () => {
    const skew = scenario('write-skew');
    expect(judge(skew, run(skew))).toEqual({ kind: 'anomaly' });
    expect(last(run(skew))?.committed).toEqual([
      [1, 0],
      [2, 0],
    ]);
    expect(errors(run(scenario('write-skew', { levels: 'ser' })))).toEqual(['7 T2 rw-dependency']);
  });

  it('read-only anomaly: needs T3 to go wrong', () => {
    const all = scenario('read-only-anomaly');
    expect(judge(all, run(all))).toEqual({ kind: 'anomaly' });
    const withoutT3 = { ...all, steps: all.steps.filter((s) => s.lane !== 2) };
    expect(judge(withoutT3, run(withoutT3))).toEqual({ kind: 'serial', order: ['T2', 'T1'] });
    expect(errors(run(scenario('read-only-anomaly', { levels: 'ser' })))[0]).toBe('8 T2 rw-dependency');
    const serWithoutT3: Schedule = { ...withoutT3, levels: ['ser', 'ser', 'ser'] };
    expect(errors(run(serWithoutT3))).toEqual([]);
  });

  it('cancelled for nothing: harmless in fact, and fine through the primary key', () => {
    const relaxed = scenario('false-positive', { levels: 'rr' });
    expect(judge(relaxed, run(relaxed)).kind).toBe('serial');
    expect(errors(run(scenario('false-positive')))).toHaveLength(1);
    const byId = scenario('false-positive', {
      steps: { 2: 'UPDATE notes SET likes = likes + 1 WHERE id = 1', 3: 'UPDATE notes SET likes = likes + 1 WHERE id = 2' },
    });
    expect(errors(run(byId))).toEqual([]);
  });

  it('deadlock: the last one to wait is cancelled, and one agreed order avoids it', () => {
    const trace = run(scenario('deadlock'));
    expect(errors(trace)).toEqual(['5 T2 deadlock']);
    expect(last(trace)?.committed).toEqual([
      [1, 90],
      [2, 110],
    ]);
    const ordered = scenario('deadlock', {
      steps: {
        3: 'UPDATE accounts SET balance = balance + 20 WHERE id = 1',
        5: 'UPDATE accounts SET balance = balance - 20 WHERE id = 2',
        7: 'COMMIT',
      },
    });
    expect(errors(run(ordered))).toEqual([]);
    expect(last(run(ordered))?.committed).toEqual([
      [1, 110],
      [2, 90],
    ]);
  });

  it('job queue: three jobs for three workers, and a wait without SKIP LOCKED', () => {
    const trace = run(scenario('job-queue'));
    expect([rows(trace, 1), rows(trace, 3), rows(trace, 5)]).toEqual([[[1]], [[2]], [[3]]]);
    expect(outcomes(trace).some((o) => o.status === 'blocked')).toBe(false);
    const waiting = run(scenario('job-queue', { steps: { 3: 'SELECT id FROM jobs WHERE done = 0 LIMIT 1 FOR UPDATE' } }));
    expect(waiting.frames[4]?.state.waits).toMatchObject([{ lane: 1, on: [0], id: 1 }]);
  });

  it('two inserts, one key: the outcome depends on T1', () => {
    expect(errors(run(scenario('unique-race')))).toEqual(['3 T2 unique']);
    expect(errors(run(scenario('unique-race', { steps: { 4: 'ROLLBACK', 5: 'COMMIT' } })))).toEqual([]);
  });
});

describe('the model as a whole', () => {
  const seeds = Array.from({ length: 1500 }, (_, i) => i + 1);

  it('is deterministic', () => {
    for (const seed of seeds.slice(0, 200)) expect(run(randomSchedule(seed))).toEqual(run(randomSchedule(seed)));
  });

  it('never lets an anomaly through at SERIALIZABLE', () => {
    let judged = 0;
    for (const seed of seeds) {
      const random = randomSchedule(seed);
      const schedule: Schedule = {
        ...random,
        levels: random.levels.map(() => 'ser'),
        // SKIP LOCKED is documented to give an inconsistent view on purpose.
        steps: random.steps.map((s) => ({ ...s, sql: s.sql.replace(' SKIP LOCKED', '') })),
      };
      for (const trace of runAll(schedule)) {
        const verdict = judge(schedule, trace);
        expect(verdict.kind, `seed ${seed}`).not.toBe('anomaly');
        if (verdict.kind === 'serial') judged++;
      }
    }
    expect(judged).toBeGreaterThan(200);
  });

  it('does find anomalies below SERIALIZABLE', () => {
    const found = (level: Level): number =>
      seeds.filter((seed) => {
        const random = randomSchedule(seed);
        const schedule = { ...random, levels: random.levels.map(() => level) };
        return judge(schedule, run(schedule)).kind === 'anomaly';
      }).length;
    expect(found('rc')).toBeGreaterThan(found('rr'));
    expect(found('rr')).toBeGreaterThan(0);
  });

  it('never leaves a circle of waiting sessions', () => {
    for (const seed of seeds) {
      for (const frame of run(randomSchedule(seed)).frames) {
        const next = new Map(frame.state.waits.map((w) => [w.lane, w.on]));
        for (const start of next.keys()) {
          let front = next.get(start) ?? [];
          for (let hops = 0; hops < 3; hops++) front = front.flatMap((lane) => next.get(lane) ?? []);
          expect(front, `seed ${seed}`).toEqual([]);
        }
      }
    }
  });
});
