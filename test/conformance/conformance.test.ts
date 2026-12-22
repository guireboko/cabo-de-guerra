import { isDeepStrictEqual } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAll } from '../../src/engine/engine.ts';
import type { Level, Schedule } from '../../src/engine/types.ts';
import { scenarios } from '../../src/scenarios.ts';
import { randomSchedule } from '../support/random.ts';
import { PostgresRunner, predict, type ObservedFrame } from './postgres.ts';

const url = process.env['CABO_PG_URL'];
const count = Number(process.env['CABO_SCHEDULES'] ?? 500);
const firstSeed = Number(process.env['CABO_SEED'] ?? 1);
const BATCH = 50;

if (!url) {
  console.warn('\nSKIPPED: CABO_PG_URL is not set, so nothing was compared with a real PostgreSQL.\n');
}

/** The first point where the server and the closest engine trace part ways. */
function firstDifference(expected: ObservedFrame[], actual: ObservedFrame[]): number {
  return actual.findIndex((frame, i) => !isDeepStrictEqual(frame, expected[i]));
}

describe.skipIf(!url)('the engine agrees with PostgreSQL', () => {
  const pg = new PostgresRunner(url ?? '');
  const stats = { schedules: 0, steps: 0, races: 0, notDefaultOrder: 0, waits: 0, errors: {} as Record<string, number> };

  beforeAll(() => pg.connect());
  afterAll(async () => {
    await pg.close();
    console.log(
      [
        `\nPostgreSQL ${pg.version}: ${stats.schedules} schedules, ${stats.steps} steps compared`,
        `row versions (xmin, xmax) compared: ${pg.pageinspect ? 'yes, through pageinspect' : 'no, pageinspect is not available'}`,
        `steps with a session waiting: ${stats.waits}`,
        `errors matched: ${JSON.stringify(stats.errors)}`,
        `schedules with a wake-up race: ${stats.races}, of which ${stats.notDefaultOrder} did not follow the default order\n`,
      ].join('\n'),
    );
  });

  async function check(name: string, schedule: Schedule): Promise<void> {
    const actual = await pg.play(schedule);
    const traces = runAll(schedule).map((t) => predict(t, pg.pageinspect, Number.parseInt(pg.version)));
    const at = traces.map((t) => firstDifference(t, actual));
    const match = at.indexOf(-1);
    if (match === -1) {
      const best = at.indexOf(Math.max(...at));
      const frame = at[best] as number;
      const script = schedule.steps.map((s, i) => `${i === frame ? '>' : ' '} ${i} T${s.lane + 1} ${s.sql}`).join('\n');
      expect(
        traces[best]?.[frame],
        `${name} (${schedule.levels.join(', ')}; rows ${JSON.stringify(schedule.table.rows)}; ${traces.length} legal orders)\n${script}\n`,
      ).toEqual(actual[frame]);
    }
    stats.schedules++;
    stats.steps += schedule.steps.length;
    stats.waits += actual.filter((f) => f.waits.length > 0).length;
    if (traces.length > 1) stats.races++;
    if (match > 0) stats.notDefaultOrder++;
    for (const f of actual) {
      for (const o of Object.values(f.finished)) if ('code' in o) stats.errors[o.code] = (stats.errors[o.code] ?? 0) + 1;
    }
  }

  describe('built-in scenarios, at every level', () => {
    for (const scenario of scenarios) {
      it(
        scenario.id,
        async () => {
          await check(scenario.id, scenario);
          for (const level of ['ru', 'rc', 'rr', 'ser'] satisfies Level[]) {
            await check(`${scenario.id} at ${level}`, { ...scenario, levels: scenario.levels.map(() => level) });
          }
        },
        60_000,
      );
    }
  });

  describe('random schedules', () => {
    for (let start = firstSeed; start < firstSeed + count; start += BATCH) {
      const end = Math.min(start + BATCH, firstSeed + count);
      it(`seeds ${start} to ${end - 1}`, async () => {
        for (let seed = start; seed < end; seed++) await check(`seed ${seed}`, randomSchedule(seed));
      }, 300_000);
    }
  });
});
