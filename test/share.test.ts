import { describe, expect, it } from 'vitest';
import { scenarios } from '../src/scenarios.ts';
import { decodeSchedule, decodeView, encodeView, type View } from '../src/share.ts';
import { randomSchedule } from './support/random.ts';

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
const valid = ['t', ['id', 'v'], [[1, 2]], ['rc', 'rr'], [[0, 'SELECT * FROM t']]];

describe('links', () => {
  it('stay short for built-in scenarios', () => {
    const scenario = scenarios[7] as View['scenario'] & object;
    const { table, steps } = scenario;
    expect(encodeView({ scenario, schedule: { table, steps, levels: ['ser', 'ser'] }, at: 5 })).toBe(
      `#${scenario.id}?levels=ser,ser&at=5`,
    );
  });

  it('bring back any edited schedule', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const schedule = randomSchedule(seed);
      const view: View = { scenario: scenarios[0] ?? null, schedule, at: seed % (schedule.steps.length + 1) };
      expect(decodeView(encodeView(view))).toEqual(view);
    }
  });

  it('are not trusted', () => {
    expect(decodeSchedule(encode(valid))).not.toBeNull();
    const bad: unknown[] = [
      null,
      valid.slice(1),
      valid.with(0, '<img src=x>'),
      valid.with(1, ['v', 'id']),
      valid.with(1, ['id', 'v', 'v']),
      valid.with(2, [[1, 'x']]),
      valid.with(2, [
        [1, 2],
        [1, 3],
      ]),
      valid.with(2, [[1, 1e300]]),
      valid.with(3, ['rc']),
      valid.with(3, ['rc', 'nope']),
      valid.with(4, [[2, 'BEGIN']]),
      valid.with(4, [[0, 'DROP TABLE t']]),
      valid.with(4, Array(1000).fill([0, 'BEGIN'])),
    ];
    for (const value of bad) expect(decodeSchedule(encode(value)), JSON.stringify(value)?.slice(0, 80)).toBeNull();
    expect(decodeSchedule('%%%')).toBeNull();
    expect(decodeView('#nothing-like-this')).toBeNull();
    expect(decodeView('#deadlock?at=-3')?.at).toBe(0);
    expect(decodeView('#deadlock?at=999')?.at).toBe(8);
  });
});
