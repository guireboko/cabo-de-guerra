import type { Level, Schedule, Step } from '../../src/engine/types.ts';

/** mulberry32: small, seeded, good enough to pick test cases. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A random schedule over a very small table, so that sessions collide often.
 * The seed also picks the mix: every level alone, or a different one per lane.
 */
export function randomSchedule(seed: number): Schedule {
  const random = seeded(seed);
  const int = (min: number, max: number): number => min + Math.floor(random() * (max - min + 1));
  const pick = <T>(items: readonly T[]): T => items[int(0, items.length - 1)] as T;

  const lanes = random() < 0.45 ? 2 : 3;
  const shared = pick<Level | 'mixed'>(['rc', 'rr', 'ser', 'ser', 'mixed']);
  const levels = Array.from({ length: lanes }, () => (shared === 'mixed' ? pick<Level>(['rc', 'rr', 'ser']) : shared));
  const rowCount = int(2, 4);
  const rows = Array.from({ length: rowCount }, (_, i) => [i + 1, int(0, 3)]);
  const id = (): number => int(1, rowCount + 1);
  const where = (): string => {
    const r = random();
    if (r < 0.6) return ` WHERE id = ${id()}`;
    if (r < 0.8) return ` WHERE v ${pick(['=', '<>', '<', '>='])} ${int(0, 3)}`;
    if (r < 0.88) return ` WHERE id ${pick(['>', '<', '<>'])} ${id()}`;
    if (r < 0.93) return ` WHERE id = ${id()} AND v ${pick(['>', '<='])} ${int(0, 3)}`;
    return '';
  };
  const query = (): string => {
    const r = random();
    if (r < 0.3) {
      const what = pick(['*', '*', 'v', 'count(*)', 'sum(v)', 'max(v)']);
      return `SELECT ${what} FROM t${where()}`;
    }
    if (r < 0.48) {
      const limit = random() < 0.3 ? ` LIMIT ${int(1, 2)}` : '';
      const lock = pick(['UPDATE', 'UPDATE', 'SHARE']);
      const wait = pick(['', '', '', ' SKIP LOCKED', ' NOWAIT']);
      return `SELECT * FROM t${where()}${limit} FOR ${lock}${wait}`;
    }
    if (r < 0.8) return `UPDATE t SET v = ${pick(['v + 1', 'v - 1', '5', '0'])}${where()}`;
    if (r < 0.9) return `DELETE FROM t${where()}`;
    return `INSERT INTO t VALUES (${id()}, ${int(0, 3)})`;
  };

  const perLane = Array.from({ length: lanes }, () => {
    const statements: string[] = [];
    const transactions = random() < 0.2 ? 2 : 1;
    for (let t = 0; t < transactions; t++) {
      if (random() < 0.06) {
        statements.push(query());
        continue;
      }
      statements.push('BEGIN');
      for (let n = int(1, 4); n > 0; n--) statements.push(query());
      if (random() < 0.95) statements.push(random() < 0.85 ? 'COMMIT' : 'ROLLBACK');
    }
    return statements;
  });
  const steps: Step[] = [];
  while (perLane.some((s) => s.length > 0)) {
    const lane = pick(perLane.flatMap((s, i) => (s.length > 0 ? [i] : [])));
    steps.push({ lane, sql: perLane[lane]?.shift() as string });
  }
  return { table: { name: 't', cols: ['id', 'v'], rows }, levels, steps };
}
