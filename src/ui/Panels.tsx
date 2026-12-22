import { useMemo } from 'preact/hooks';
import { run, SETUP_XID } from '../engine/engine.ts';
import type { EngineState, Frame, Level, Outcome, Schedule, Trace } from '../engine/types.ts';
import { judge } from '../engine/verdict.ts';
import { levelNames, type Strings } from './i18n.ts';

const laneOf = (label: string): number => Number(label[1]) - 1;

function Tx({ label }: { label: string }) {
  return <b class={`tx lane-${laneOf(label)}`}>{label}</b>;
}

// --- what just happened ----------------------------------------------------

export function Explanation({ schedule, frame, t }: { schedule: Schedule; frame: Frame; t: Strings }) {
  return (
    <section class="panel explain" aria-labelledby="explain-title">
      <h2 id="explain-title">{t.explain}</h2>
      {frame.step === -1 ? (
        <p>{t.explainStart}</p>
      ) : (
        frame.outcomes.map((outcome, i) => <OutcomeText key={i} schedule={schedule} outcome={outcome} t={t} />)
      )}
    </section>
  );
}

function OutcomeText({ schedule, outcome, t }: { schedule: Schedule; outcome: Outcome; t: Strings }) {
  const sql = schedule.steps[outcome.step]?.sql ?? '';
  // The consequence of an error reads better after the error itself.
  const undone = outcome.error ? outcome.events.find((e) => e.type === 'rolled-back') : undefined;
  const lines = outcome.events.filter((e) => e !== undone).map((e) => t.event(e));
  return (
    <article class={`outcome lane-${outcome.lane}`}>
      <h3>
        <Tx label={`T${outcome.lane + 1}`} /> <code>{sql}</code>
      </h3>
      {outcome.status === 'queued' && <p>{t.queued}</p>}
      {lines.length > 0 && (
        <ul>
          {lines.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
      {outcome.error && (
        <div class="failure">
          <p>
            <code>
              {outcome.error.code} {outcome.error.message}
            </code>
          </p>
          <p>
            {t.error(outcome.error)} {undone && t.event(undone)}
          </p>
        </div>
      )}
      {outcome.result && outcome.result.kind !== 'tag' && (
        <p class="answer">
          <span aria-hidden="true">→ </span>
          {outcome.result.kind === 'count'
            ? `${outcome.result.tag} `
            : outcome.result.columns.length > 1
              ? `${outcome.result.columns.join(', ')}: `
              : ''}
          {t.result(outcome.result)}
        </p>
      )}
    </article>
  );
}

/** One plain sentence or two for screen readers, announced on every step. */
export function announcement(schedule: Schedule, frame: Frame, total: number, t: Strings): string {
  const parts = [`${t.position(frame.step + 1, total)}.`];
  for (const o of frame.outcomes) {
    parts.push(`T${o.lane + 1}, ${schedule.steps[o.step]?.sql ?? ''}.`);
    if (o.status === 'queued') parts.push(t.queued);
    if (o.status === 'blocked') parts.push(...o.events.filter((e) => e.type === 'wait').map((e) => t.event(e)));
    if (o.error) parts.push(`${o.error.message}. ${t.error(o.error)}`);
    if (o.result && o.result.kind !== 'tag') parts.push(`${t.result(o.result)}.`);
  }
  return parts.join(' ');
}

// --- row versions ----------------------------------------------------------

export function Versions({ schedule, state, t }: { schedule: Schedule; state: EngineState; t: Strings }) {
  const owner = (xid: number) =>
    xid === SETUP_XID ? (
      <span class="setup">{t.versions.setup}</span>
    ) : (
      <Tx label={state.transactions.find((x) => x.xid === xid)?.label ?? 'T1'} />
    );
  return (
    <section class="panel" aria-labelledby="versions-title">
      <h2 id="versions-title">{t.versions.title}</h2>
      <p class="help">{t.versions.help}</p>
      <div class="scroll" tabIndex={0} role="group" aria-labelledby="versions-title">
        <table class="versions">
          <thead>
            <tr>
              {schedule.table.cols.map((c) => (
                <th scope="col" key={c}>
                  {c}
                </th>
              ))}
              <th scope="col">xmin</th>
              <th scope="col">xmax</th>
              <th scope="col">{t.versions.seenBy}</th>
            </tr>
          </thead>
          <tbody>
            {state.versions.map((v) => {
              const dead = v.xminState === 'aborted' || v.xmaxState === 'committed';
              return (
                <tr key={v.vid} class={`${dead ? 'is-dead' : ''} ${v.xminState === 'running' ? 'is-uncommitted' : ''}`}>
                  {v.vals.map((value, i) => (
                    <td key={i} class="num">
                      {value}
                    </td>
                  ))}
                  <td>
                    <span class="num">{v.xmin}</span> {owner(v.xmin)}
                    {v.xminState !== 'committed' && (
                      <small>{v.xminState === 'aborted' ? t.versions.aborted : t.versions.running}</small>
                    )}
                  </td>
                  <td>
                    {v.xmax !== null ? (
                      <>
                        <span class="num">{v.xmax}</span> {owner(v.xmax)}
                        {v.deleted && <small>{t.versions.deletedBy}</small>}
                      </>
                    ) : v.lockers.length > 0 ? (
                      <small class="lock">
                        {t.versions.lockedBy} {v.lockers.map((l) => owner(l.xid))}
                      </small>
                    ) : (
                      <span class="faint">{t.versions.live}</span>
                    )}
                  </td>
                  <td>
                    {v.seenBy.length > 0 ? (
                      v.seenBy.map((lane) => <Tx key={lane} label={`T${lane + 1}`} />)
                    ) : (
                      <span class="faint" aria-label={t.versions.nobody}>
                        –
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// --- snapshots and dependencies --------------------------------------------

export function Snapshots({ state, t }: { state: EngineState; t: Strings }) {
  const open = state.open.flatMap((i) => (i === null ? [] : [state.transactions[i]])).filter((x) => x !== undefined);
  if (open.length === 0) return null;
  return (
    <section class="panel" aria-labelledby="snapshots-title">
      <h2 id="snapshots-title">{t.snapshots.title}</h2>
      <p class="help">{t.snapshots.help}</p>
      <dl class="snapshots">
        {open.map((tx) => {
          const seen = state.transactions.filter(
            (o) =>
              o.status === 'committed' &&
              o.xid !== null &&
              tx.snapshot &&
              o.xid < tx.snapshot.xmax &&
              !tx.snapshot.xip.includes(o.xid),
          );
          return (
            <div key={tx.label}>
              <dt>
                <Tx label={tx.label} />
                <small>{tx.xid === null ? t.snapshots.noXid : `${t.snapshots.xid} ${tx.xid}`}</small>
              </dt>
              <dd>
                {tx.snapshot ? (
                  <>
                    <code>
                      xmin {tx.snapshot.xmin}, xmax {tx.snapshot.xmax}, xip [{tx.snapshot.xip.join(', ')}]
                    </code>
                    <span>
                      {t.snapshots.sees} <span class="setup">{t.versions.setup}</span>
                      {seen.map((o) => (
                        <Tx key={o.label} label={o.label} />
                      ))}
                    </span>
                  </>
                ) : (
                  t.snapshots.none
                )}
                {tx.doomed && <p class="is-error">{t.snapshots.doomed}</p>}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

export function Dependencies({ schedule, state, t }: { schedule: Schedule; state: EngineState; t: Strings }) {
  if (!schedule.levels.includes('ser')) return null;
  return (
    <section class="panel" aria-labelledby="deps-title">
      <h2 id="deps-title">{t.dependencies.title}</h2>
      <p class="help">{t.dependencies.help}</p>
      {state.rwEdges.length === 0 ? (
        <p>{t.dependencies.none}</p>
      ) : (
        <ul class="edges">
          {state.rwEdges.map((e, i) => (
            <li key={i}>
              <Tx label={e.from} />
              <span class="arrow" aria-hidden="true" />
              <Tx label={e.to} /> <span>{t.dependencies.edge(e.from, e.to)}</span>
            </li>
          ))}
        </ul>
      )}
      {state.readLocks.length > 0 && (
        <>
          <h3>{t.dependencies.readLocks}</h3>
          <ul class="read-locks">
            {state.readLocks.map((l, i) => (
              <li key={i}>
                <Tx label={l.tx} /> {t.dependencies.scope[l.scope]} {l.id}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

// --- comparison ------------------------------------------------------------

export function Compare({ schedule, onUse, t }: { schedule: Schedule; onUse: (level: Level) => void; t: Strings }) {
  const rows = useMemo(
    () =>
      (['rc', 'rr', 'ser'] as const).map((level) => {
        const variant: Schedule = { ...schedule, levels: schedule.levels.map(() => level) };
        const trace = run(variant);
        return { level, trace, verdict: judge(variant, trace) };
      }),
    [schedule],
  );
  return (
    <section class="panel compare" aria-labelledby="compare-title">
      <h2 id="compare-title">{t.compare.title}</h2>
      <p class="help">{t.compare.help}</p>
      <div class="compare-rows">
        {rows.map(({ level, trace, verdict }) => {
          const inUse = schedule.levels.every((l) => l === level || (level === 'rc' && l === 'ru'));
          return (
            <article key={level} class={`level is-${verdict.kind} ${inUse ? 'in-use' : ''}`}>
              <h3>{levelNames[level]}</h3>
              <p class="mark">{t.verdict(verdict).short}</p>
              <Aftermath trace={trace} t={t} />
              <FinalRows schedule={schedule} trace={trace} t={t} />
              {inUse ? (
                <span class="faint">{t.compare.current}</span>
              ) : (
                <button type="button" onClick={() => onUse(level)} aria-label={`${t.compare.use}: ${levelNames[level]}`}>
                  {t.compare.use}
                </button>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}

function Aftermath({ trace, t }: { trace: Trace; t: Strings }) {
  const errors = trace.frames.flatMap((f) => f.outcomes).filter((o) => o.error && o.error.kind !== 'in-failed-transaction');
  const waits = trace.frames.at(-1)?.state.waits ?? [];
  return (
    <>
      {errors.length > 0 && <p>{t.compare.errors(errors.map((o) => `T${o.lane + 1} ${o.error?.code}`).join(', '))}</p>}
      {waits.length > 0 && <p>{t.compare.stuck(waits.map((w) => `T${w.lane + 1}`).join(', '))}</p>}
    </>
  );
}

function FinalRows({ schedule, trace, t }: { schedule: Schedule; trace: Trace; t: Strings }) {
  const rows = trace.frames.at(-1)?.state.committed ?? [];
  return (
    <p class="final">
      <span>{t.compare.final}</span>{' '}
      <code>
        {rows.length === 0
          ? t.compare.empty
          : rows.map((r) => (r.length === 2 ? `${r[0]}: ${r[1]}` : `(${r.join(', ')})`)).join('  ')}
      </code>
      <span class="sr-only"> {schedule.table.cols.join(', ')}</span>
    </p>
  );
}
