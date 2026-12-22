import type { ComponentChildren } from 'preact';
import { Fragment } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { parseSql, SqlError, toSql } from '../engine/sql.ts';
import type { Level, Outcome, Schedule, Step, Trace } from '../engine/types.ts';
import { LIMITS } from '../share.ts';
import { levelNames, type Strings } from './i18n.ts';

export interface TimelineActions {
  go: (at: number) => void;
  setLevel: (lane: number, level: Level) => void;
  setSteps: (steps: Step[], at?: number) => void;
  addLane: () => void;
  removeLane: () => void;
}

type LaneState = 'idle' | 'running' | 'waiting' | 'failed';

function laneState(trace: Trace, frame: number, lane: number): LaneState {
  const state = trace.frames[frame]?.state;
  if (!state) return 'idle';
  if (state.waits.some((w) => w.lane === lane)) return 'waiting';
  const open = state.open[lane];
  if (open == null) return 'idle';
  return state.transactions[open]?.status === 'failed' ? 'failed' : 'running';
}

interface Props {
  schedule: Schedule;
  trace: Trace;
  at: number;
  t: Strings;
  /** Shown right under the current step. */
  detail: ComponentChildren;
  actions: TimelineActions;
}

export function Timeline({ schedule, trace, at, t, detail, actions }: Props) {
  const [editing, setEditing] = useState<number | null>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const [drop, setDrop] = useState<{ index: number; lane: number } | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const focusNext = useRef<number | null>(null);
  const lanes = schedule.levels.length;
  const { steps } = schedule;

  // Before paint, so a quick second key press lands on the right card.
  useLayoutEffect(() => {
    if (focusNext.current === null) return;
    list.current?.querySelector<HTMLElement>(`[data-step="${focusNext.current}"] .card-main`)?.focus();
    focusNext.current = null;
  }, [steps, editing]);

  // Keep the current step on screen while stepping, but never on first load.
  const previous = useRef(at);
  useEffect(() => {
    if (previous.current === at) return;
    previous.current = at;
    list.current?.querySelector('[data-detail]')?.scrollIntoView({ block: 'nearest' });
    list.current?.querySelector(`[data-step="${at - 1}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [at]);

  /** Move a step to position `to` (counted before it is taken out) and `lane`. */
  const move = (from: number, to: number, lane: number): void => {
    const step = steps[from];
    if (!step || lane < 0 || lane >= lanes || to < 0 || to > steps.length) return;
    const target = to > from ? to - 1 : to;
    if (target === from && lane === step.lane) return;
    const next = steps.filter((_, i) => i !== from);
    next.splice(target, 0, { ...step, lane });
    focusNext.current = target;
    if (editing === from) setEditing(target);
    actions.setSteps(next);
  };

  const remove = (index: number): void => {
    setEditing(null);
    focusNext.current = Math.max(0, Math.min(index, steps.length - 2));
    actions.setSteps(steps.filter((_, i) => i !== index));
  };

  const add = (lane: number): void => {
    const open = laneState(trace, steps.length, lane) !== 'idle';
    const sql = open ? 'COMMIT' : `SELECT * FROM ${schedule.table.name}`;
    actions.setSteps([...steps, { lane, sql }], at);
    setEditing(steps.length);
  };

  const onKey = (event: KeyboardEvent, index: number): void => {
    const step = steps[index];
    if (!step) return;
    if (event.key === 'Delete') remove(index);
    else if (!event.altKey) return;
    else if (event.key === 'ArrowUp') move(index, index - 1, step.lane);
    else if (event.key === 'ArrowDown') move(index, index + 2, step.lane);
    else if (event.key === 'ArrowLeft') move(index, index, step.lane - 1);
    else if (event.key === 'ArrowRight') move(index, index, step.lane + 1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const laneAt = (event: DragEvent): number => {
    const box = list.current?.getBoundingClientRect();
    if (!box) return 0;
    return Math.max(0, Math.min(lanes - 1, Math.floor(((event.clientX - box.left) / box.width) * lanes)));
  };

  return (
    <section class="timeline" aria-labelledby="timeline-title" style={{ '--lanes': lanes }}>
      <h2 id="timeline-title" class="sr-only">
        {t.timeline}
      </h2>
      <div class="lane-heads">
        {schedule.levels.map((level, lane) => {
          const state = laneState(trace, at, lane);
          return (
            <div class={`lane-head lane-${lane}`} key={lane}>
              <span class="bib">{lane + 1}</span>
              <div>
                <select
                  aria-label={t.levelFor(lane + 1)}
                  value={level}
                  onChange={(e) => actions.setLevel(lane, e.currentTarget.value as Level)}
                >
                  {(Object.keys(levelNames) as Level[]).map((l) => (
                    <option value={l} key={l}>
                      {levelNames[l]}
                    </option>
                  ))}
                </select>
                <span class={`lane-status is-${state}`}>{t.status[state]}</span>
              </div>
            </div>
          );
        })}
      </div>
      <ol class="steps" ref={list}>
        <li class={`row ${at === 0 ? 'is-now' : ''}`}>
          <Ropes trace={trace} frame={0} lanes={lanes} />
          <button type="button" class="start" onClick={() => actions.go(0)} aria-current={at === 0 ? 'step' : undefined}>
            {t.start}
          </button>
        </li>
        {steps.map((step, index) => {
          const isFuture = index >= at;
          const dropHere = drop?.index === index && dragging !== null;
          return (
            <Fragment key={index}>
              <li
                data-step={index}
                class={`row lane-${step.lane} ${index === at - 1 ? 'is-now' : ''} ${isFuture ? 'is-future' : ''} ${dropHere ? `drop-before drop-lane-${drop.lane}` : ''}`}
                onDragOver={(e) => {
                  if (dragging === null) return;
                  e.preventDefault();
                  const box = e.currentTarget.getBoundingClientRect();
                  const after = e.clientY > box.top + box.height / 2;
                  setDrop({ index: index + (after ? 1 : 0), lane: laneAt(e) });
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragging !== null && drop) move(dragging, drop.index, drop.lane);
                  setDragging(null);
                  setDrop(null);
                }}
              >
                <Ropes trace={trace} frame={index + 1} lanes={lanes} />
                {editing === index ? (
                  <Editor
                    step={step}
                    index={index}
                    schedule={schedule}
                    t={t}
                    onApply={(sql) => {
                      focusNext.current = index;
                      setEditing(null);
                      actions.setSteps(steps.map((s, i) => (i === index ? { ...s, sql } : s)));
                    }}
                    onCancel={() => {
                      focusNext.current = index;
                      setEditing(null);
                    }}
                    onRemove={() => remove(index)}
                    onMove={(to, lane) => move(index, to, lane)}
                  />
                ) : (
                  <div
                    class="card"
                    draggable
                    onDragStart={(e) => {
                      setDragging(index);
                      e.dataTransfer?.setData('text/plain', step.sql);
                      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragEnd={() => {
                      setDragging(null);
                      setDrop(null);
                    }}
                    onKeyDown={(e) => onKey(e, index)}
                  >
                    <button
                      type="button"
                      class="card-main"
                      aria-current={index === at - 1 ? 'step' : undefined}
                      onClick={() => actions.go(index + 1)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          setEditing(index);
                        }
                      }}
                    >
                      <span class="sr-only">{`${index + 1}. T${step.lane + 1}: `}</span>
                      <code>{step.sql}</code>
                      {!isFuture && <Result trace={trace} index={index} at={at} sql={step.sql} t={t} />}
                    </button>
                    <button
                      type="button"
                      class="card-edit"
                      aria-label={`${t.edit.open} ${index + 1}`}
                      title={t.edit.open}
                      onClick={() => setEditing(index)}
                    >
                      <svg viewBox="0 0 16 16" aria-hidden="true">
                        <path d="M11.5 1.8 14.2 4.5 5.4 13.3 1.8 14.2 2.7 10.6Z" />
                      </svg>
                    </button>
                  </div>
                )}
              </li>
              {detail && index === at - 1 && (
                <li class="detail" data-detail>
                  {detail}
                </li>
              )}
            </Fragment>
          );
        })}
      </ol>
      <div class="lane-feet">
        {schedule.levels.map((_, lane) => (
          <button
            type="button"
            key={lane}
            class={`add lane-${lane}`}
            disabled={steps.length >= LIMITS.steps}
            onClick={() => add(lane)}
          >
            {t.addStep(lane + 1)}
          </button>
        ))}
      </div>
      <button type="button" class="quiet" onClick={lanes === 2 ? actions.addLane : actions.removeLane}>
        {lanes === 2 ? t.addLane : t.removeLane}
      </button>
    </section>
  );
}

function Ropes({ trace, frame, lanes }: { trace: Trace; frame: number; lanes: number }) {
  return (
    <>
      {Array.from({ length: lanes }, (_, lane) => (
        <span
          key={lane}
          class={`strand lane-${lane} is-${laneState(trace, frame, lane)}`}
          style={{ '--lane': lane + 1 }}
          aria-hidden="true"
        />
      ))}
    </>
  );
}

/** The latest known outcome of a step at frame `at`. */
export function outcomeAt(trace: Trace, index: number, at: number): { outcome: Outcome; frame: number } | null {
  let found: { outcome: Outcome; frame: number } | null = null;
  for (let f = index + 1; f <= at; f++) {
    for (const outcome of trace.frames[f]?.outcomes ?? []) if (outcome.step === index) found = { outcome, frame: f };
  }
  return found;
}

function Result({ trace, index, at, sql, t }: { trace: Trace; index: number; at: number; sql: string; t: Strings }) {
  const found = outcomeAt(trace, index, at);
  if (!found) return null;
  const { outcome, frame } = found;
  if (outcome.status === 'queued') return <span class="result is-waiting">{t.queued}</span>;
  if (outcome.status === 'blocked') {
    const wait = trace.frames[at]?.state.waits.find((w) => w.step === index);
    const holder = wait?.on[0];
    return <span class="result is-waiting">{t.waitingFor(`T${(holder ?? 0) + 1}`, wait?.id ?? 0)}</span>;
  }
  const late = frame > index + 1 ? ` (${t.finishedLater})` : '';
  if (outcome.error) {
    return (
      <span class="result is-error">
        {outcome.error.code} {outcome.error.message}
        {late}
      </span>
    );
  }
  if (!outcome.result) return null;
  // "COMMIT" answering COMMIT is noise; ROLLBACK answering COMMIT is news.
  if (outcome.result.kind === 'tag' && outcome.result.tag === sql) return null;
  return (
    <span class="result">
      {t.result(outcome.result)}
      {late}
    </span>
  );
}

interface EditorProps {
  step: Step;
  index: number;
  schedule: Schedule;
  t: Strings;
  onApply: (sql: string) => void;
  onCancel: () => void;
  onRemove: () => void;
  onMove: (to: number, lane: number) => void;
}

function Editor({ step, index, schedule, t, onApply, onCancel, onRemove, onMove }: EditorProps) {
  const [sql, setSql] = useState(step.sql);
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  let error: SqlError | null = null;
  let normal = '';
  try {
    normal = toSql(parseSql(sql, schedule.table), schedule.table);
  } catch (e) {
    if (!(e instanceof SqlError)) throw e;
    error = e;
  }
  const apply = (): void => {
    if (!error) onApply(normal);
  };

  return (
    <form
      class="card editor"
      onSubmit={(e) => {
        e.preventDefault();
        apply();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel();
        if (e.key === 'Enter' && e.target === input.current) {
          e.preventDefault();
          apply();
        }
      }}
    >
      <label for={`sql-${index}`}>{t.edit.sql}</label>
      <textarea
        id={`sql-${index}`}
        ref={input}
        rows={3}
        maxLength={300}
        spellcheck={false}
        autocapitalize="off"
        value={sql}
        aria-invalid={error !== null}
        aria-describedby={`sql-help-${index}`}
        onInput={(e) => setSql(e.currentTarget.value)}
      />
      <p id={`sql-help-${index}`} class={error ? 'is-error' : 'hint'} role="status">
        {error ? t.sqlError(error) : t.edit.hint}
      </p>
      <div class="buttons">
        <button type="submit" class="primary" disabled={error !== null}>
          {t.edit.apply}
        </button>
        <button type="button" onClick={onCancel}>
          {t.edit.cancel}
        </button>
        <button type="button" onClick={onRemove}>
          {t.edit.remove}
        </button>
      </div>
      <div class="buttons">
        <button type="button" disabled={index === 0} onClick={() => onMove(index - 1, step.lane)}>
          {t.edit.up}
        </button>
        <button type="button" disabled={index === schedule.steps.length - 1} onClick={() => onMove(index + 2, step.lane)}>
          {t.edit.down}
        </button>
        {schedule.levels.map((_, lane) =>
          lane === step.lane ? null : (
            <button type="button" key={lane} onClick={() => onMove(index, lane)}>
              {t.edit.lane(lane + 1)}
            </button>
          ),
        )}
      </div>
    </form>
  );
}
