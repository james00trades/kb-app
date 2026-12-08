import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  EMOM_REST, addSet, canAddSet, chosen, completeNext, dropExtra, emomSide, isItemComplete, logMinute, pickBell, isTimedMove, lastAndBest, moveTime, repsDone,
  restAfter, restKey, setChoice, stampTimes, timesFor, undoSet as undoSetAt, workOf, type DraftItem, type SessionDraft,
} from '../engine/engine';
import { COUNT_GOAL, bellsIn, hasBell, isPair, pairsFrom, type Bell } from '../engine/schema';
import { discardWorkout, draft, finishWorkout, moveSheet, sessions, setMoveRest, settings, updateDraft, workoutOpen } from '../lib/store';
import { breathSpec, emomWorkSpec, fmtClock, holdSpec, intervalSpec, restSpec, startTimer, stopTimer, timer, type TimerSpec } from '../lib/timer';
import { Icon, Sheet, Stepper, bellShort, bellText, fmtSeconds, fmtTime, prescText, sideText, upText } from './common';

export const SECTION_TITLES = { warmup: 'Warm-up', main: 'Main work', cooldown: 'Breathwork' } as const;

/** A workout started by mistake: throw it away so Today shows Start again (clock back to 0). */
export function startOver() {
  if (!confirm('Start over? The clock goes back to 0 and any ticked sets are cleared.')) return;
  if (timer.value) stopTimer();
  workoutOpen.value = false;
  void discardWorkout();
  window.scrollTo(0, 0);
}

const nextIncomplete = (d: SessionDraft, from: number): number => {
  for (let k = 1; k <= d.items.length; k++) {
    const i = (from + k) % d.items.length;
    if (!isItemComplete(d.items[i])) return i;
  }
  return -1;
};

const firstIncomplete = (d: SessionDraft) => d.items.findIndex((it) => !isItemComplete(it));

function patchItem(i: number, fn: (it: DraftItem) => DraftItem) {
  return updateDraft((d) => ({ ...d, items: d.items.map((it, k) => (k === i ? fn(it) : it)) }));
}

export function Workout() {
  const d = draft.value!;
  const [active, setActive] = useState(() => Math.max(0, firstIncomplete(d)));
  const activeRef = useRef(active);
  activeRef.current = active;
  const [finishing, setFinishing] = useState(false);
  const [, setNow] = useState(Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Keep the active move in view
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      if (active === 0) {
        window.scrollTo(0, 0);
        return;
      }
    }
    document.querySelector('.item-card.active')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [active]);

  // Each move's clock (James, Nov 19): it starts when the move is the one open and no rest is running;
  // a move left before any of it was done starts over the next time.
  const resting = !!timer.value && timer.value.spec.mode === 'rest' && !timer.value.done;
  useEffect(() => {
    const cur = draft.value;
    if (!cur) return;
    const now = Date.now();
    const needs = cur.items.some((it, k) =>
      k === active
        ? !resting && isTimedMove(it) && it.startedAt === undefined && !isItemComplete(it)
        : it.startedAt !== undefined && !it.sets.some((x) => x.done),
    );
    if (!needs) return;
    void updateDraft((dd) => ({
      ...dd,
      items: dd.items.map((it, k) => {
        if (k === active) return !resting && isTimedMove(it) && it.startedAt === undefined && !isItemComplete(it) ? { ...it, startedAt: now } : it;
        return it.startedAt !== undefined && !it.sets.some((x) => x.done) ? { ...it, startedAt: undefined } : it;
      }),
    }));
  }, [active, resting]);

  /** Mark the current set of item i done, then rest and move along. */
  const completeSet = async (i: number) => {
    const before = draft.value;
    if (!before) return;
    const it = before.items[i];
    const k = it.sets.findIndex((x) => !x.done);
    if (k < 0) return;
    await patchItem(i, (x) => stampTimes(completeNext(x), Date.now()));
    const after = draft.value!;
    const at = after.items[i].sets[k]?.at;
    const itemDone = isItemComplete(after.items[i]);
    const workoutDone = after.items.every(isItemComplete);
    const rest = restAfter(it, settings.value.restByMove);
    const n = itemDone ? nextIncomplete(after, i) : i;
    if (!workoutDone && rest > 0) {
      // A ±15 tap on a rest between sets is remembered for this move (James, Nov 13). The rest after
      // its last set, on the way to the next move, is not (Nov 25: "not whatever I use between exercises").
      const key = restKey(it);
      const spec = restSpec(rest, undefined, (skipped) => timedSetAfterRest(n, skipped));
      const onAdjust = itemDone ? undefined : (s: number) => void setMoveRest(key, s);
      startTimer({ ...spec, onAdjust, onEnd: (ms) => void saveRest(i, k, at, ms) });
    }
    if (itemDone && n >= 0) setActive(n);
  };

  /** The rest taken after set k goes on that set (Nov 23), if it's still the same logged set. */
  const saveRest = (i: number, k: number, at: number | undefined, ms: number) =>
    patchItem(i, (x) => ({
      ...x,
      sets: x.sets.map((s, j) => (j === k && s.done && s.at === at ? { ...s, rest: Math.round(ms / 1000) } : s)),
    }));

  /** When the rest ends and the next set is a timed one, start its timer (James, Nov 7). */
  const timedSetAfterRest = (n: number, skipped: boolean): TimerSpec | null => {
    const x = n >= 0 ? draft.value?.items[n] : undefined;
    // Only if that move is still the one open (not if another move was opened during the rest)
    if (!x || x.plan.kind !== 'time' || activeRef.current !== n) return null;
    const set = x.sets.find((s) => !s.done);
    if (!set) return null;
    return holdSpec(chosen(x).name, set.actual, x.plan.perSide, () => completeSet(n), true, skipped);
  };

  /** Log EMOM minute m of item i (Dec 7). `rest` = what was left of the minute, when the timer gave it. */
  const logEmom = (i: number, m: number, cycles: number, rest?: number) =>
    patchItem(i, (x) => stampTimes(logMinute(x, m, cycles, rest), Date.now()));

  /** Run item i's EMOM from its first minute not done (Dec 7, Block 1): a minute timer with 3-2-1 beeps,
   *  Done for each cycle, −1 to take one back; a minute left untapped is logged as planned when it ends. */
  const startEmom = (i: number) => {
    const x = draft.value?.items[i];
    const first = x ? x.sets.findIndex((s) => !s.done) : -1;
    if (!x || first < 0) return;
    const p = chosen(x);
    const spec = emomWorkSpec(p.name, x.sets.length, first, (k) => emomSide(x.plan, k), (k) => x.sets[k].target);
    const minute = (m: number) => draft.value?.items[i]?.sets[m];
    // Cycles tapped, by minute (James, Dec 7: "each time I hit done, that's one cycle done")
    const taps = signal<number[]>(x.sets.map((s) => (s.done ? s.actual : 0)));
    const setTaps = (m: number, n: number) => (taps.value = taps.value.map((t, j) => (j === m ? n : t)));
    startTimer({
      ...spec,
      autoClose: true,
      emom: {
        now: (m) => ({ side: emomSide(x.plan, m), cycles: minute(m)?.target ?? p.target, done: taps.value[m] ?? 0 }),
        // One cycle; the last one logs the minute, with what's left of it as the rest
        tick: (m, rest) => {
          const s = minute(m);
          const n = (taps.value[m] ?? 0) + 1;
          if (!s || n > s.target) return;
          setTaps(m, n);
          if (n === s.target) void logEmom(i, m, n, rest);
        },
        less: (m) => {
          const s = minute(m);
          const n = (taps.value[m] ?? 0) - 1;
          if (!s || n < 0) return;
          setTaps(m, n);
          if (s.done) void logEmom(i, m, n, 0);
        },
      },
      // A minute that ends short is logged as tapped, with no rest; one never tapped, as planned
      onPhaseEnd: (index) => {
        const m = spec.phases[index]?.minute;
        const s = m === undefined ? undefined : minute(m);
        if (m === undefined || !s || s.done) return;
        const n = taps.value[m] ?? 0;
        void logEmom(i, m, n || s.target, n ? 0 : undefined);
      },
      // A 1 min rest before the next complex (James, Dec 7)
      then: () => {
        const after = draft.value;
        if (!after || !isItemComplete(after.items[i])) return null;
        const n = nextIncomplete(after, i);
        return n >= 0 && after.items[n].plan.kind === 'emom' ? restSpec(EMOM_REST) : null;
      },
      onDone: () => {
        const after = draft.value;
        if (!after || !isItemComplete(after.items[i])) return;
        const n = nextIncomplete(after, i);
        if (n >= 0) setActive(n);
      },
    });
  };

  const doneCount = d.items.filter(isItemComplete).length;
  const allDone = doneCount === d.items.length;
  const elapsed = (Date.now() - d.startedAt) / 1000;
  let lastSection = '';

  return (
    <div class="screen workout">
      <header class="workout-head">
        <button
          class="back-btn"
          aria-label="Back to today. The workout stays in progress."
          onClick={() => {
            workoutOpen.value = false;
            window.scrollTo(0, 0);
          }}
        >
          <Icon name="back" size={22} />
          Back
        </button>
        <div class="workout-head-text">
          <div class="eyebrow">
            Week {d.session.week} · Day {d.session.day} <span class="workout-clock">{fmtClock(elapsed)}</span>
          </div>
          <div class="workout-title">{d.session.title}</div>
        </div>
        <button class="pill-btn" onClick={() => setFinishing(true)}>
          Finish
        </button>
      </header>

      {d.items.map((it, i) => {
        const heading = it.plan.section !== lastSection ? SECTION_TITLES[it.plan.section] : null;
        lastSection = it.plan.section;
        return (
          <div key={it.plan.itemId}>
            {heading && <h3 class="section-title">{heading}</h3>}
            {i === active ? (
              <ActiveItem
                it={it}
                i={i}
                onComplete={() => completeSet(i)}
                onEmom={() => startEmom(i)}
                onMinute={(m) => logEmom(i, m, it.sets[m].target)}
              />
            ) : (
              <CollapsedItem it={it} onOpen={() => setActive(i)} />
            )}
          </div>
        );
      })}

      <button class={`big-btn ${allDone ? 'primary' : ''}`} onClick={() => setFinishing(true)}>
        {allDone ? 'Finish workout' : `Finish early (${doneCount} of ${d.items.length} moves done)`}
      </button>
      <button class="link-btn danger" onClick={startOver}>
        Start over
      </button>

      {finishing && <FinishSheet onClose={() => setFinishing(false)} />}
    </div>
  );
}

function CollapsedItem({ it, onOpen }: { it: DraftItem; onOpen: () => void }) {
  const p = chosen(it);
  const complete = isItemComplete(it);
  const took = moveTime(it);
  return (
    <button class={`item-card ${complete ? 'complete' : ''}`} onClick={onOpen}>
      <div class="item-top">
        <span class="item-name">
          {complete && !it.skipped && <Icon name="check" size={18} />} {p.name}
        </span>
        <span class="dots">
          {it.skipped ? (
            <span class="muted small">skipped</span>
          ) : took !== undefined ? (
            <span class="muted small move-time-done">{fmtTime(took)}</span>
          ) : p.total !== undefined ? (
            <span class="muted small">
              {repsDone(it.sets)}/{p.total}
            </span>
          ) : (
            it.sets.map((s, k) => <i key={k} class={s.done ? 'dot done' : 'dot'} />)
          )}
        </span>
      </div>
      <div class="item-presc">{prescText(it.plan, { ...p, bell: it.bell })}</div>
    </button>
  );
}

function ActiveItem({
  it,
  i,
  onComplete,
  onEmom,
  onMinute,
}: {
  it: DraftItem;
  i: number;
  onComplete: () => void;
  onEmom: () => void;
  onMinute: (m: number) => void;
}) {
  const p = chosen(it);
  const cur = it.sets.findIndex((s) => !s.done);
  const complete = cur < 0;
  const emom = it.plan.kind === 'emom';
  /** An extra set he added after the plan's work (Nov 23), not done yet. */
  const extraOpen = cur >= 0 && !!it.sets[cur].extra;
  const bells: Bell[] = [];
  // An EMOM starts with no bell: he picks one the first time (Dec 7)
  if (it.bell !== null || emom) {
    if (it.plan.stay.planBell === 'BW' || it.plan.up?.planBell === 'BW' || it.bell === 'BW') bells.push('BW');
    for (const b of settings.value.bells) bells.push(b);
    if (typeof it.bell === 'number' && !bells.includes(it.bell)) bells.push(it.bell);
  }
  // Two bells at once (James, Nov 24: deadlifts holding his 45 and 30): every pair of his bells, behind "2 bells"
  const pairs = it.bell !== null && !emom && settings.value.bells.length > 1 ? pairsFrom(settings.value.bells) : [];
  if (isPair(it.bell) && !pairs.includes(it.bell)) pairs.push(it.bell);
  const [twoOpen, setTwoOpen] = useState(() => isPair(it.bell));

  const setActual = (v: number) =>
    patchItem(i, (x) => ({ ...x, sets: x.sets.map((s, k) => (k === cur ? { ...s, actual: v } : s)) }));

  const undoSet = (k: number) => patchItem(i, (x) => stampTimes(undoSetAt(x, k), Date.now()));
  const total = p.total;

  const setBell = (b: Bell) => patchItem(i, (x) => pickBell(x, b));

  return (
    <section class="item-card active">
      <div class="item-top">
        <button class="item-name big" disabled={!p.move} onClick={() => p.move && (moveSheet.value = p.move)}>
          {p.name} {p.move && <Icon name="info" size={18} />}
        </button>
        {isTimedMove(it) && <MoveClock it={it} />}
      </div>
      <div class="item-presc">{prescText(it.plan, { ...p, bell: it.bell }, false)}</div>
      {isTimedMove(it) && p.move && <PastTimes it={it} move={p.move} />}
      {p.fromLast && (
        <div class="muted small">
          {emom
            ? `${p.target} cycles a minute: rest was under 15 s twice. Building back up.`
            : total !== undefined
            ? 'Total set from what you did last time'
            : p.moreSets
              ? 'Set from what you did last time: 10 reps a set at most, so extra sets instead'
              : 'Set from what you did last time'}
        </div>
      )}
      {it.plan.parts && <Parts it={it} count={cur >= 0 ? it.sets[cur].actual : p.target} />}
      {p.notes && <div class="muted small">{p.notes}</div>}

      {it.plan.offer && (
        <div class="offer">
          <div class="small">
            <Icon name="up" size={14} /> {offerText(it)}
            {it.plan.up && <> Move up: {upText(it.plan)}?</>}
          </div>
          {it.plan.up && (
            <div class="seg">
              <button class={it.choice === 'up' ? 'selected' : ''} onClick={() => patchItem(i, (x) => setChoice(x, 'up'))}>
                Move up
              </button>
              <button class={it.choice === 'stay' ? 'selected' : ''} onClick={() => patchItem(i, (x) => setChoice(x, 'stay'))}>
                Stay
              </button>
            </div>
          )}
        </div>
      )}

      {bells.length > 0 && (
        <div class="bells">
          {bells.map((b) => (
            <button key={String(b)} class={`bell-chip ${it.bell === b ? 'selected' : ''}`} onClick={() => setBell(b)}>
              {bellShort(b)}
            </button>
          ))}
          {pairs.length > 0 && (
            <button
              class={`bell-chip two ${twoOpen ? 'open' : ''}`}
              aria-expanded={twoOpen}
              onClick={() => {
                // Closing it with two bells picked goes back to the heavier one
                if (twoOpen && isPair(it.bell)) setBell(bellsIn(it.bell)[0]);
                setTwoOpen(!twoOpen);
              }}
            >
              2 bells
            </button>
          )}
        </div>
      )}
      {twoOpen && pairs.length > 0 && (
        <div class="bells pairs" role="group" aria-label="Two bells">
          {pairs.map((b) => (
            <button key={b} class={`bell-chip ${it.bell === b ? 'selected' : ''}`} onClick={() => setBell(b)}>
              {bellShort(b)}
            </button>
          ))}
        </div>
      )}


      {total !== undefined && !it.skipped && <TotalLine it={it} total={total} />}

      <SetBoxes it={it} cur={cur} onTap={undoSet} />

      {!complete && it.plan.kind === 'reps' && total !== undefined && cur >= 0 && (
        <>
          <Stepper value={it.sets[cur].actual} onChange={setActual} min={1} unit={sideText(it.plan) ? ' / side' : ''} />
          {extraOpen && <div class="muted small center">Log what you did.</div>}
          <button class="big-btn primary" onClick={onComplete}>
            {it.sets.filter((s) => !s.done).length === 1 && it.sets[cur].actual + repsDone(it.sets) >= total ? (
              <>
                <Icon name="check" /> Done
              </>
            ) : (
              'Rest'
            )}
          </button>
        </>
      )}

      {!complete && it.plan.kind === 'reps' && total === undefined && (
        <>
          <Stepper value={it.sets[cur].actual} onChange={setActual} unit={sideText(it.plan) ? ' / side' : ''} />
          <button class="big-btn primary" onClick={onComplete}>
            <Icon name="check" /> {it.sets.length > 1 ? `Set ${cur + 1} of ${it.sets.length} done` : 'Done'}
          </button>
        </>
      )}

      {!complete && (it.plan.kind === 'circuit' || it.plan.kind === 'flow') && (
        <>
          <Stepper
            value={it.sets[cur].actual}
            onChange={setActual}
            min={1}
            unit={it.plan.kind === 'circuit' ? ' each' : it.plan.perSide ? ' cycles / side' : ' cycles'}
          />
          <button class="big-btn primary" onClick={onComplete}>
            <Icon name="check" />{' '}
            {extraOpen
              ? `Extra ${it.plan.kind === 'circuit' ? 'round' : 'set'} done`
              : `${it.plan.kind === 'circuit' ? 'Round' : 'Set'} ${cur + 1} of ${it.sets.length} done`}
          </button>
        </>
      )}

      {!complete && emom && (
        <>
          {it.bell === null && <div class="muted small center">Pick a bell to start.</div>}
          <button class="big-btn primary" disabled={it.bell === null} onClick={onEmom}>
            <Icon name="play" />{' '}
            {it.sets.some((s) => s.done) ? `Go on · minute ${cur + 1} of ${it.sets.length}` : `Start EMOM · ${it.sets.length} min`}
          </button>
          <button class="link-btn" disabled={it.bell === null} onClick={() => onMinute(cur)}>
            Log minute {cur + 1} without the timer
          </button>
        </>
      )}

      {!complete && it.plan.kind === 'time' && (
        <>
          <Stepper value={it.sets[cur].actual} onChange={setActual} step={5} min={5} unit=" s" />
          <button
            class="big-btn primary"
            onClick={() => startTimer(holdSpec(p.name, it.sets[cur].actual, it.plan.perSide, onComplete, true))}
          >
            <Icon name="play" /> Start {it.sets[cur].actual} s{it.plan.perSide ? ', left then right' : ''}
          </button>
          {timer.value?.spec.then && !timer.value.done && (
            <div class="muted small center">Starts by itself when the rest ends.</div>
          )}
          <button class="link-btn" onClick={onComplete}>
            Mark set done without the timer
          </button>
        </>
      )}

      {!complete && it.plan.kind === 'breath' && it.plan.breath && (
        <>
          <button
            class="big-btn primary"
            onClick={() => startTimer(breathSpec(it.plan.breath!.pattern, it.plan.breath!.minutes, onComplete, true))}
          >
            <Icon name="play" /> Start {it.plan.breath.pattern.name} · {it.plan.breath.minutes} min
          </button>
          <button class="link-btn" onClick={onComplete}>
            Mark done
          </button>
        </>
      )}

      {!complete && it.plan.kind === 'routine' && it.plan.routine && (
        <>
          <button
            class="big-btn primary"
            onClick={() => {
              const r = it.plan.routine!;
              startTimer(intervalSpec(r.title, r.stations, r.transition, onComplete, true));
            }}
          >
            <Icon name="play" /> {it.plan.section === 'warmup' ? 'Start warm-up' : 'Start'} · {fmtSeconds(it.plan.routine.seconds)}
          </button>
          <button class="link-btn" onClick={onComplete}>
            Mark done without the timer
          </button>
        </>
      )}

      {extraOpen && (
        <button class="link-btn muted" onClick={() => patchItem(i, (x) => stampTimes(dropExtra(x), Date.now()))}>
          Never mind, no extra set
        </button>
      )}
      {!complete && !extraOpen && !it.skipped && (
        <button class="link-btn muted" onClick={() => patchItem(i, (x) => ({ ...x, skipped: true }))}>
          Skip this move
        </button>
      )}
      {it.skipped && (
        <button class="link-btn" onClick={() => patchItem(i, (x) => ({ ...x, skipped: false }))}>
          Skipped. Tap to un-skip
        </button>
      )}
      {complete && !it.skipped && it.sets.length > 0 && (it.plan.kind === 'routine' || it.plan.kind === 'breath') && (
        <button class="link-btn" onClick={() => undoSet(0)}>
          Done. Tap to undo.
        </button>
      )}
      {complete && !it.skipped && it.plan.kind !== 'routine' && it.plan.kind !== 'breath' && (
        <div class="good-text small">Done. Tap a {emom ? 'minute' : 'set'} above to undo it.</div>
      )}
      {complete && !it.skipped && canAddSet(it) && (
        <button class="link-btn" onClick={() => patchItem(i, addSet)}>
          + Did more? Log {it.plan.kind === 'circuit' ? 'another round' : 'another set'}
        </button>
      )}
    </section>
  );
}

/** A box for every set (James, Nov 24: "Boxes start as prescription… Once I complete a set, the box flips
 *  to green with the actual reps & weight"): the planned reps and bell until the set's done, then what he
 *  did. During a workout, tapping a done set undoes it; in a look at another day's workout (`onTap`
 *  missing) the boxes are only to read. */
export function SetBoxes({ it, cur = -1, onTap }: { it: DraftItem; cur?: number; onTap?: (k: number) => void }) {
  if (it.plan.kind === 'breath' || it.plan.kind === 'routine' || it.sets.length === 0) return null;
  const Box = onTap ? 'button' : 'div';
  // EMOM minutes in even rows (6 → one row, 8 → 4 + 4, 10 → 5 + 5)
  const n = it.sets.length;
  const cols = it.plan.kind === 'emom' ? (n <= 6 ? n : Math.ceil(n / 2)) : 0;
  return (
    <div class={`set-chips ${cols ? 'grid' : ''}`} style={cols ? { gridTemplateColumns: `repeat(${cols}, 1fr)` } : undefined}>
      {it.sets.map((s, k) => (
        <Box
          key={k}
          class={`set-chip ${s.done ? 'done' : ''} ${k === cur ? 'current' : ''}`}
          onClick={onTap ? () => s.done && onTap(k) : undefined}
          aria-label={`${it.plan.kind === 'emom' ? 'Minute' : 'Set'} ${k + 1}${s.done ? ` done${onTap ? ', tap to undo' : ''}` : ''}`}
        >
          <span class="set-n">
            {it.plan.kind === 'circuit' ? 'Round' : it.plan.kind === 'emom' ? 'Min' : 'Set'} {k + 1}
          </span>
          <span class="set-v">
            {s.done ? `✓ ${s.actual}` : s.target}
            {it.plan.kind === 'time' ? 's' : ''}
          </span>
          {/* An EMOM minute shows its side (one bell for them all); other sets their bell */}
          {it.plan.kind === 'emom' ? (
            emomSide(it.plan, k) && <span class="set-x">{emomSide(it.plan, k)}</span>
          ) : (
            hasBell(s.bell) && <span class="set-x">{bellShort(s.bell!)} lb</span>
          )}
        </Box>
      ))}
    </div>
  );
}

/** A circuit's moves with their counts and bells, or a flow's moves in order (Nov 20). Tap one for its cues. */
export function Parts({ it, count }: { it: DraftItem; count: number }) {
  const parts = it.plan.parts ?? [];
  if (it.plan.kind === 'flow' || it.plan.kind === 'emom') {
    return (
      <div class="flow-chain">
        {parts.map((pt, k) => (
          <span key={k} class="flow-step">
            {k > 0 && <span class="flow-arrow">→</span>}
            <button class="chip" onClick={() => (moveSheet.value = pt.move)}>
              {pt.reps && pt.reps > 1 ? `${pt.reps} ` : ''}
              {pt.name}
            </button>
          </span>
        ))}
      </div>
    );
  }
  return (
    <ol class="parts">
      {parts.map((pt, k) => (
        <li key={k}>
          <button class="part-row" onClick={() => (moveSheet.value = pt.move)}>
            <span class="part-count">{pt.reps ?? count}</span>
            <span class="part-name">
              {pt.name}
              {pt.perSide ? <span class="muted"> {pt.sideLabel ?? 'per side'}</span> : null}
            </span>
            <span class="muted small">{pt.bell === null ? '' : pt.bell === 'BW' ? 'BW' : bellText(pt.bell)}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}

/** The move's own clock, top right of its card: running, waiting for the rest, or its final time (Nov 19). */
function MoveClock({ it }: { it: DraftItem }) {
  const took = moveTime(it);
  if (took !== undefined) return <span class="move-clock done">{fmtTime(took)}</span>;
  if (it.startedAt === undefined) return <span class="move-clock waiting">after rest</span>;
  return <span class="move-clock">{fmtTime(Date.now() - it.startedAt)}</span>;
}

/** "Last 2:05 · Best 1:50" for the same work (bell and total); "New best" when today beats it. */
function PastTimes({ it, move }: { it: DraftItem; move: string }) {
  const { last, best, lastAny } = lastAndBest(timesFor(sessions.value, move), workOf(it));
  const took = moveTime(it);
  if (took !== undefined && best && took < best.ms) return <div class="good-text small">New best! Was {fmtTime(best.ms)}</div>;
  if (took !== undefined && !lastAny) return <div class="muted small">First time on the clock</div>;
  if (last && best) {
    return (
      <div class="muted small">
        Last {fmtTime(last.ms)}
        {best !== last && ` · Best ${fmtTime(best.ms)}`}
      </div>
    );
  }
  if (lastAny) return <div class="muted small">Last {fmtTime(lastAny.ms)} for {lastAny.work}</div>;
  return null;
}

/** Why last time earned an offer (Nov 23). */
function offerText(it: DraftItem): string {
  const { kind, offer } = it.plan;
  const goal = kind === 'time' ? 'You held 3 minutes last time' : `You reached ${COUNT_GOAL} ${kind === 'flow' ? 'cycles' : 'reps'} last time`;
  if (offer === 'more') return 'You did more than planned last time: ready for more.';
  if (offer === 'heavier') return `${goal}: ready for a heavier bell.`;
  return kind === 'circuit' ? `${goal}: ready for heavier bells or harder moves.` : `${goal}: ready for a harder move.`;
}

/** The total split evenly over the sets that are left (Nov 23): "Suggested: 8, 8, 7". */
/** "16 of 24 · 8 to go" (Nov 19). */
function TotalLine({ it, total }: { it: DraftItem; total: number }) {
  const done = repsDone(it.sets);
  const left = Math.max(0, total - done);
  return (
    <div class="total-line">
      <b>{done}</b> of {total}
      {it.plan.perSide ? ` ${it.plan.sideLabel ?? 'per side'}` : ''}
      {left > 0 ? (
        <span class="muted"> · {left} to go</span>
      ) : (
        <span class="good-text"> · total done{done > total ? `, ${done - total} extra` : ''}</span>
      )}
    </div>
  );
}

function FinishSheet({ onClose }: { onClose: () => void }) {
  const [effort, setEffort] = useState<number | null>(null);
  const [pain, setPain] = useState<boolean | null>(null);
  const d = draft.value!;
  const left = d.items.filter((it) => !isItemComplete(it) || it.skipped).length;

  return (
    <Sheet onClose={onClose} title="Finish workout">
      {left > 0 && (
        <div class="note">
          {left} move{left > 1 ? 's' : ''} not finished. They'll be logged as not done.
        </div>
      )}
      <h3>How hard was it? (1–10)</h3>
      <div class="effort-grid">
        {Array.from({ length: 10 }, (_, k) => k + 1).map((n) => (
          <button key={n} class={`choice ${effort === n ? 'selected' : ''}`} onClick={() => setEffort(n)}>
            {n}
          </button>
        ))}
      </div>
      <h3>Joint pain, or soreness lasting 2+ days?</h3>
      <div class="seg big">
        <button class={pain === false ? 'selected' : ''} onClick={() => setPain(false)}>
          No
        </button>
        <button class={pain === true ? 'selected warn' : ''} onClick={() => setPain(true)}>
          Yes
        </button>
      </div>
      {pain && <p class="small muted">The plan will hold volume (no increases) until a session ends pain-free.</p>}
      <button
        class="big-btn primary"
        disabled={effort === null || pain === null}
        onClick={async () => {
          if (timer.value) stopTimer();
          await finishWorkout(effort!, pain!);
          window.scrollTo(0, 0);
        }}
      >
        Save workout
      </button>
      <button
        class="link-btn danger"
        onClick={() => {
          if (confirm('Throw away this workout? Nothing from it will be saved.')) {
            if (timer.value) stopTimer();
            void discardWorkout();
          }
        }}
      >
        Discard this workout
      </button>
    </Sheet>
  );
}
