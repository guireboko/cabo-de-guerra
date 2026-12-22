import type { Frame } from '../engine/types.ts';
import type { Strings } from './i18n.ts';

interface Pull {
  key: string;
  left: number;
  right: number;
  /** Where the flag sits, from -1 (left bib) to 1 (right bib). */
  flag: number;
  state: 'slack' | 'taut' | 'snapped';
  loser: number | null;
  text: string;
}

function pulls(frame: Frame, lanes: number, t: Strings): Pull[] {
  const label = (lane: number): string => {
    const open = frame.state.open[lane];
    return (open == null ? null : frame.state.transactions[open]?.label) ?? `T${lane + 1}`;
  };
  const found: Pull[] = [];
  for (const o of frame.outcomes) {
    if (o.status !== 'error' || !o.error) continue;
    const deadlock = o.error.kind === 'deadlock';
    if (!deadlock && o.error.code !== '40001') continue;
    const who = label(o.lane);
    const other = o.events.findLast((e) => e.type === 'wait' || e.type === 'woke' || e.type === 'rw-edge');
    const names = other && 'on' in other ? [other.on] : other?.type === 'rw-edge' ? [other.from, other.to] : [];
    const rival = names.map((n) => Number(n[1]) - 1).find((lane) => lane !== o.lane && lane >= 0) ?? (o.lane === 0 ? 1 : 0);
    const left = Math.min(o.lane, rival);
    found.push({
      key: `snap-${o.step}`,
      left,
      right: Math.max(o.lane, rival),
      flag: o.lane === left ? 0.55 : -0.55,
      state: 'snapped',
      loser: o.lane,
      text: deadlock ? t.snapDeadlock(who) : t.snapSerialization(who),
    });
  }
  for (const w of frame.state.waits) {
    const on = w.on[0];
    if (on === undefined) continue;
    const left = Math.min(w.lane, on);
    found.push({
      key: `wait-${w.lane}`,
      left,
      right: Math.max(w.lane, on),
      flag: on === left ? -0.45 : 0.45,
      state: 'taut',
      loser: null,
      text: t.pull(label(w.lane), label(on), w.id),
    });
  }
  if (found.length === 0) {
    found.push({ key: 'slack', left: 0, right: lanes - 1, flag: 0, state: 'slack', loser: null, text: t.slack });
  }
  return found;
}

export function Arena({ frame, lanes, t }: { frame: Frame; lanes: number; t: Strings }) {
  return (
    <div class="arena">
      {pulls(frame, lanes, t).map((p) => (
        <div class={`pull pull-${p.state} ${lanes === 3 ? 'of-three' : ''}`} key={p.key}>
          <span class={`bib lane-${p.left}`} aria-hidden="true">
            {p.left + 1}
          </span>
          <Rope pull={p} />
          {p.state === 'slack' && lanes === 3 && (
            <span class="bib lane-1 middle" aria-hidden="true">
              2
            </span>
          )}
          <span class={`bib lane-${p.right}`} aria-hidden="true">
            {p.right + 1}
          </span>
          <p>{p.text}</p>
        </div>
      ))}
    </div>
  );
}

function Rope({ pull }: { pull: Pull }) {
  const { state, flag } = pull;
  const flagX = 300 + flag * 240;
  const slack = 'M0 14 C150 50 450 50 600 14';
  const breakAt = pull.loser === pull.left ? 170 : 430;
  const paths =
    state === 'slack'
      ? [slack]
      : state === 'taut'
        ? ['M0 26 H600']
        : [`M0 26 H${breakAt - 70} q30 0 44 18`, `M600 26 H${breakAt + 70} q-30 0 -44 18`];
  return (
    <svg class="rope" viewBox="0 0 600 64" preserveAspectRatio="none" aria-hidden="true">
      <line class="centre" x1="300" y1="0" x2="300" y2="64" />
      {paths.map((d) => (
        <g key={d}>
          <path class="rope-core" d={d} />
          <path class="rope-strand" d={d} />
        </g>
      ))}
      <g class="flag" style={{ transform: `translate(${flagX}px, ${state === 'slack' ? 40 : 26}px)` }}>
        <path d="M-9 -7 H9 V25 L0 17 L-9 25 Z" />
      </g>
    </svg>
  );
}
