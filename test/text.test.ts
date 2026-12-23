import { describe, expect, it } from 'vitest';
import { run } from '../src/engine/engine.ts';
import { scenarios } from '../src/scenarios.ts';
import { announcement } from '../src/ui/Panels.tsx';
import { strings, type Lang } from '../src/ui/i18n.ts';
import { randomSchedule } from './support/random.ts';

describe.each(['en', 'pt'] satisfies Lang[])('text in %s', (lang) => {
  const t = strings[lang];

  it('explains everything the engine can report', () => {
    const seen = new Set<string>();
    for (const schedule of [...scenarios, ...Array.from({ length: 800 }, (_, i) => randomSchedule(i + 1))]) {
      const trace = run(schedule);
      for (const frame of trace.frames) {
        const texts = [announcement(schedule, frame, schedule.steps.length, t)];
        for (const o of frame.outcomes) {
          for (const e of o.events) {
            seen.add(e.type);
            texts.push(t.event(e));
          }
          if (o.error) {
            seen.add(o.error.kind);
            texts.push(t.error(o.error));
          }
        }
        for (const text of texts) {
          expect(text.trim()).not.toBe('');
          expect(text).not.toMatch(/undefined|null|NaN|\[object/);
        }
      }
    }
    for (const kind of [
      'recheck',
      'row-gone',
      'row-skipped',
      'rw-edge',
      'doomed',
      'autocommit',
      'deadlock',
      'concurrent-delete',
      'unique',
    ]) {
      expect(seen, kind).toContain(kind);
    }
  });

  it('does not call a duplicate committed when the same transaction inserted it', () => {
    const trace = run({
      table: { name: 't', cols: ['id', 'v'], rows: [] },
      levels: ['rc', 'rc'],
      steps: ['BEGIN', 'INSERT INTO t VALUES (7, 1)', 'INSERT INTO t VALUES (7, 2)'].map((sql) => ({ lane: 0, sql })),
    });
    const error = trace.frames.at(-1)?.outcomes[0]?.error;
    expect(error?.kind).toBe('unique');
    expect(error && t.error(error)).toMatch(/this same transaction|esta mesma transação/);
  });
});
