import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { run } from '../engine/engine.ts';
import { MAX_NUMBER } from '../engine/sql.ts';
import type { Level, Schedule, Step } from '../engine/types.ts';
import { judge } from '../engine/verdict.ts';
import { scenarios, type Scenario } from '../scenarios.ts';
import { decodeView, encodeView, LIMITS, sameSchedule, type View } from '../share.ts';
import { Arena } from './Arena.tsx';
import { preferredLang, strings, type Lang, type Strings } from './i18n.ts';
import { announcement, Compare, Dependencies, Explanation, Snapshots, Versions } from './Panels.tsx';
import { Timeline } from './Timeline.tsx';

/** On GitHub Pages the address already names the repository, forks included. */
const REPOSITORY = location.hostname.endsWith('.github.io')
  ? `https://github.com/${location.hostname.split('.')[0]}/${location.pathname.split('/')[1] ?? ''}`
  : null;
type Theme = 'auto' | 'light' | 'dark';

function remember(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Private browsing: the choice lasts until the page closes.
  }
}

function recall(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function load(scenario: Scenario): View {
  return { scenario, schedule: { table: scenario.table, levels: scenario.levels, steps: scenario.steps }, at: 0 };
}

const firstView = (): View => decodeView(location.hash) ?? load(scenarios[0] as Scenario);

export function App() {
  const [lang, setLang] = useState<Lang>(() => {
    const saved = recall('cabo-lang');
    return saved === 'en' || saved === 'pt' ? saved : preferredLang();
  });
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = recall('cabo-theme');
    return saved === 'light' || saved === 'dark' ? saved : 'auto';
  });
  const [view, setView] = useState<View>(firstView);
  const [spoken, setSpoken] = useState('');
  const narrow = useNarrow();
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const t = strings[lang];
  const { schedule, scenario, at } = view;
  const total = schedule.steps.length;
  const trace = useMemo(() => run(schedule), [schedule]);
  const verdict = useMemo(() => judge(schedule, trace), [schedule, trace]);
  const frame = trace.frames[Math.min(at, total)] ?? trace.frames[0];
  const edited = scenario === null || !sameSchedule(scenario, schedule);

  useEffect(() => {
    document.documentElement.lang = lang === 'pt' ? 'pt-BR' : 'en';
  }, [lang]);

  useEffect(() => {
    if (theme === 'auto') delete document.documentElement.dataset['theme'];
    else document.documentElement.dataset['theme'] = theme;
  }, [theme]);

  // The address always describes what is on screen.
  useEffect(() => {
    const hash = encodeView(view);
    if (hash !== location.hash) history.replaceState(null, '', hash);
  }, [view]);

  useEffect(() => {
    const onHash = (): void => {
      const next = decodeView(location.hash);
      if (next) setView(next);
    };
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);

  const go = (target: number): void => {
    const next = Math.max(0, Math.min(total, target));
    setView((v) => ({ ...v, at: next }));
    const nextFrame = trace.frames[next];
    if (nextFrame) {
      const ending = next === total ? ` ${t.verdict(verdict).long}` : '';
      setSpoken(announcement(schedule, nextFrame, total, t) + ending);
    }
  };

  const latest = useRef({ go, at, total });
  latest.current = { go, at, total };
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest('input, textarea, select, .scroll')) return;
      const now = latest.current;
      const to = { ArrowLeft: now.at - 1, ArrowRight: now.at + 1, Home: 0, End: now.total }[event.key];
      if (to === undefined) return;
      event.preventDefault();
      now.go(to);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  const change = (next: Partial<Schedule>, position?: number): void =>
    setView((v) => {
      const updated = { ...v.schedule, ...next };
      return { ...v, schedule: updated, at: Math.min(position ?? v.at, updated.steps.length) };
    });

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(location.href);
      setCopied('yes');
    } catch {
      setCopied('no');
    }
    setTimeout(() => setCopied(null), 2500);
  };

  if (!frame) return null;
  return (
    <>
      <header>
        <div class="top">
          <div class="brand">
            <h1>cabo de guerra</h1>
            <p>{t.tagline}</p>
          </div>
          <div class="prefs">
            <label>
              <span>{t.langSwitch}</span>
              <select
                value={lang}
                onChange={(e) => {
                  const next = e.currentTarget.value as Lang;
                  setLang(next);
                  remember('cabo-lang', next);
                }}
              >
                <option value="en" lang="en">
                  English
                </option>
                <option value="pt" lang="pt-BR">
                  Português
                </option>
              </select>
            </label>
            <label>
              <span>{t.theme.label}</span>
              <select
                value={theme}
                onChange={(e) => {
                  const next = e.currentTarget.value as Theme;
                  setTheme(next);
                  remember('cabo-theme', next === 'auto' ? null : next);
                }}
              >
                {(['auto', 'light', 'dark'] as const).map((value) => (
                  <option value={value} key={value}>
                    {t.theme[value]}
                  </option>
                ))}
              </select>
            </label>
            {REPOSITORY && <a href={REPOSITORY}>{t.source}</a>}
          </div>
        </div>
        <Arena frame={frame} lanes={schedule.levels.length} t={t} />
      </header>

      <main>
        <section class="scenario">
          <label for="scenario">{t.scenario}</label>
          <div class="pick">
            <select
              id="scenario"
              value={scenario?.id ?? ''}
              onChange={(e) => {
                const next = scenarios.find((s) => s.id === e.currentTarget.value);
                if (next) setView(load(next));
              }}
            >
              {scenario === null && <option value="">{t.custom}</option>}
              {(Object.keys(t.groups) as Scenario['group'][]).map((group) => (
                <optgroup label={t.groups[group]} key={group}>
                  {scenarios
                    .filter((s) => s.group === group)
                    .map((s) => (
                      <option value={s.id} key={s.id}>
                        {s.title[lang]}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
            <button type="button" class="share" onClick={() => void copy()}>
              <span aria-live="polite">{copied === 'yes' ? t.shared : copied === 'no' ? t.shareFailed : t.share}</span>
            </button>
          </div>
          {scenario && <p class="story">{scenario.story[lang]}</p>}
          {scenario && !edited && (
            <p class="hint">
              <b>{t.tryThis}</b> {scenario.hint[lang]}
            </p>
          )}
          {edited && (
            <p class="hint">
              {t.customStory}{' '}
              {scenario && (
                <button type="button" class="quiet" onClick={() => setView({ ...load(scenario), at: 0 })}>
                  {t.reset}
                </button>
              )}
            </p>
          )}
        </section>

        <div class="columns">
          <div class="left">
            <Timeline
              schedule={schedule}
              trace={trace}
              at={at}
              t={t}
              detail={narrow && at > 0 ? <Explanation schedule={schedule} frame={frame} t={t} /> : null}
              actions={{
                go,
                setLevel: (lane, level) => change({ levels: schedule.levels.map((l, i) => (i === lane ? level : l)) }),
                setSteps: (steps: Step[], position) => change({ steps }, position),
                addLane: () => change({ levels: [...schedule.levels, schedule.levels[0] as Level] }),
                removeLane: () =>
                  change({ levels: schedule.levels.slice(0, 2), steps: schedule.steps.filter((s) => s.lane < 2) }),
              }}
            />
            <StartingRows schedule={schedule} t={t} onChange={(rows) => change({ table: { ...schedule.table, rows } })} />
          </div>
          <div class="right">
            {at === total && total > 0 && <p class={`verdict is-${verdict.kind}`}>{t.verdict(verdict).long}</p>}
            {!(narrow && at > 0) && <Explanation schedule={schedule} frame={frame} t={t} />}
            <Versions schedule={schedule} state={frame.state} t={t} />
            <Snapshots state={frame.state} t={t} />
            <Dependencies schedule={schedule} state={frame.state} t={t} />
          </div>
        </div>

        <Compare schedule={schedule} t={t} onUse={(level) => change({ levels: schedule.levels.map(() => level) })} />

        <footer>
          <section>
            <h2>{t.keyboard.title}</h2>
            <dl class="keys">
              {t.keyboard.keys.map(([keys, action]) => (
                <div key={keys}>
                  <dt>
                    <kbd>{keys}</kbd>
                  </dt>
                  <dd>{action}</dd>
                </div>
              ))}
            </dl>
          </section>
          <section>
            <h2>{t.about.title}</h2>
            <p>{t.about.body}</p>
          </section>
        </footer>
      </main>

      <nav class="controls" aria-label={t.timeline}>
        <button type="button" onClick={() => go(0)} disabled={at === 0} aria-label={t.first} title={t.first}>
          <Icon d="M4 3v10M13 3 6 8l7 5z" />
        </button>
        <button type="button" onClick={() => go(at - 1)} disabled={at === 0} aria-label={t.back} title={t.back}>
          <Icon d="M11 3 4 8l7 5z" />
        </button>
        <span class="position">{t.position(at, total)}</span>
        <button type="button" class="primary" onClick={() => go(at + 1)} disabled={at === total}>
          {t.forward}
          <Icon d="M5 3l7 5-7 5z" />
        </button>
        <button type="button" onClick={() => go(total)} disabled={at === total} aria-label={t.last} title={t.last}>
          <Icon d="M12 3v10M3 3l7 5-7 5z" />
        </button>
      </nav>
      <p class="sr-only" role="status" aria-live="polite">
        {spoken}
      </p>
    </>
  );
}

/** With one column, the explanation belongs right under the step it explains. */
function useNarrow(): boolean {
  const query = useMemo(() => matchMedia('(max-width: 62rem)'), []);
  const [narrow, setNarrow] = useState(query.matches);
  useEffect(() => {
    const onChange = (): void => setNarrow(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, [query]);
  return narrow;
}

function Icon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

function StartingRows({ schedule, onChange, t }: { schedule: Schedule; onChange: (rows: number[][]) => void; t: Strings }) {
  const { cols, rows } = schedule.table;
  const edit = (row: number, col: number, text: string): void => {
    const value = Number(text);
    if (text.trim() === '' || !Number.isInteger(value) || Math.abs(value) > MAX_NUMBER) return;
    onChange(rows.map((r, i) => (i === row ? r.map((v, j) => (j === col ? value : v)) : r)));
  };
  return (
    <details class="start-rows">
      <summary>{t.startRows.title}</summary>
      <table>
        <thead>
          <tr>
            {cols.map((c) => (
              <th scope="col" key={c}>
                {c}
              </th>
            ))}
            <td />
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={row[0]}>
              {row.map((value, j) => (
                <td key={j}>
                  {j === 0 ? (
                    value
                  ) : (
                    <input
                      type="number"
                      step={1}
                      value={value}
                      aria-label={t.startRows.cell(cols[j] ?? '', row[0] ?? 0)}
                      onChange={(e) => edit(i, j, e.currentTarget.value)}
                    />
                  )}
                </td>
              ))}
              <td>
                <button
                  type="button"
                  class="quiet"
                  aria-label={t.startRows.remove(row[0] ?? 0)}
                  onClick={() => onChange(rows.filter((_, k) => k !== i))}
                >
                  {t.edit.remove}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button
        type="button"
        class="quiet"
        disabled={rows.length >= LIMITS.rows}
        onClick={() => onChange([...rows, [Math.max(0, ...rows.map((r) => r[0] ?? 0)) + 1, ...cols.slice(1).map(() => 0)]])}
      >
        {t.startRows.add}
      </button>
    </details>
  );
}
