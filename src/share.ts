import { MAX_NUMBER, parseSql } from './engine/sql.ts';
import type { Level, Schedule, Step } from './engine/types.ts';
import { scenarios, type Scenario } from './scenarios.ts';

/**
 * The address says everything needed to rebuild the view:
 *   #write-skew?levels=ser,ser&at=5     a built-in scenario
 *   #custom?s=<base64url JSON>&at=5     an edited one
 * It is untrusted input, so decoding checks every field.
 */
export interface View {
  scenario: Scenario | null;
  schedule: Schedule;
  at: number;
}

export const LIMITS = { steps: 40, rows: 8, columns: 4 };

const LEVELS: Level[] = ['ru', 'rc', 'rr', 'ser'];
const NAME = /^[a-z_][a-z0-9_]{0,23}$/;

const sameLevels = (a: Level[], b: Level[]): boolean => a.join() === b.join();

export function sameSchedule(a: Schedule, b: Schedule): boolean {
  return JSON.stringify([a.table, a.steps]) === JSON.stringify([b.table, b.steps]);
}

export function encodeView(view: View): string {
  const at = view.at > 0 ? `at=${view.at}` : '';
  if (view.scenario && sameSchedule(view.scenario, view.schedule)) {
    const levels = sameLevels(view.scenario.levels, view.schedule.levels) ? '' : `levels=${view.schedule.levels.join(',')}`;
    const query = [levels, at].filter(Boolean).join('&');
    return `#${view.scenario.id}${query ? `?${query}` : ''}`;
  }
  const { table, levels, steps } = view.schedule;
  const compact = [table.name, table.cols, table.rows, levels, steps.map((s) => [s.lane, s.sql])];
  const from = view.scenario ? `from=${view.scenario.id}` : '';
  return `#custom?${[`s=${toBase64Url(JSON.stringify(compact))}`, from, at].filter(Boolean).join('&')}`;
}

export function decodeView(hash: string): View | null {
  const [id = '', query = ''] = hash.replace(/^#/, '').split('?', 2);
  const params = new URLSearchParams(query);
  const at = Math.max(0, Math.trunc(Number(params.get('at') ?? 0)) || 0);
  const known = (wanted: string | null): Scenario | null => scenarios.find((s) => s.id === wanted) ?? null;
  if (id === 'custom') {
    const schedule = decodeSchedule(params.get('s') ?? '');
    return schedule && { scenario: known(params.get('from')), schedule, at: Math.min(at, schedule.steps.length) };
  }
  const scenario = known(id);
  if (!scenario) return null;
  const levels = (params.get('levels') ?? '').split(',').filter(isLevel);
  return {
    scenario,
    schedule: {
      table: scenario.table,
      steps: scenario.steps,
      levels: levels.length === scenario.levels.length ? levels : scenario.levels,
    },
    at: Math.min(at, scenario.steps.length),
  };
}

function isLevel(value: unknown): value is Level {
  return LEVELS.includes(value as Level);
}

function isNumber(value: unknown): value is number {
  return Number.isInteger(value) && Math.abs(value as number) <= MAX_NUMBER;
}

export function decodeSchedule(encoded: string): Schedule | null {
  try {
    const data: unknown = JSON.parse(fromBase64Url(encoded));
    if (!Array.isArray(data) || data.length !== 5) return null;
    const [name, cols, rows, levels, rawSteps] = data as unknown[];
    if (typeof name !== 'string' || !NAME.test(name)) return null;
    if (!Array.isArray(cols) || cols[0] !== 'id' || cols.length < 2 || cols.length > LIMITS.columns) return null;
    if (!cols.every((c): c is string => typeof c === 'string' && NAME.test(c)) || new Set(cols).size !== cols.length) return null;
    if (!Array.isArray(rows) || rows.length > LIMITS.rows) return null;
    if (!rows.every((r): r is number[] => Array.isArray(r) && r.length === cols.length && r.every(isNumber))) return null;
    if (new Set(rows.map((r) => r[0])).size !== rows.length) return null;
    if (!Array.isArray(levels) || levels.length < 2 || levels.length > 3 || !levels.every(isLevel)) return null;
    if (!Array.isArray(rawSteps) || rawSteps.length > LIMITS.steps) return null;
    const table = { name, cols, rows };
    const steps: Step[] = [];
    for (const raw of rawSteps as unknown[]) {
      if (!Array.isArray(raw) || raw.length !== 2) return null;
      const [lane, sql] = raw as unknown[];
      if (!Number.isInteger(lane) || (lane as number) < 0 || (lane as number) >= levels.length) return null;
      if (typeof sql !== 'string' || sql.length > 300) return null;
      parseSql(sql, table);
      steps.push({ lane: lane as number, sql });
    }
    return { table, levels, steps };
  } catch {
    return null;
  }
}

function toBase64Url(text: string): string {
  const binary = Array.from(new TextEncoder().encode(text), (b) => String.fromCharCode(b)).join('');
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): string {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
}
