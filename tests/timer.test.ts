import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { refreshOnNextTap, say } from '../src/lib/sound';
import {
  adjust, breathProgress, breathSpec, emomWorkSpec, holdSpec, intervalSpec, restSpec, roundsSpec, secondsLeft, skipPhase, skipRest, startTimer, stopTimer, timer, togglePause,
} from '../src/lib/timer';

vi.mock('../src/lib/sound', () => ({ beep: vi.fn(), say: vi.fn(), stopVoice: vi.fn(), refreshOnNextTap: vi.fn() }));

beforeEach(() => {
  vi.mocked(say).mockClear();
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 4, 7, 0, 0));
});
afterEach(() => {
  stopTimer();
  vi.useRealTimers();
});

const label = () => timer.value!.spec.phases[timer.value!.index].label;

describe('timer engine', () => {
  it('rest timer counts down and finishes', () => {
    const done = vi.fn();
    startTimer(restSpec(60, done));
    vi.advanceTimersByTime(30_000);
    expect(Math.round(secondsLeft(timer.value!, Date.now()))).toBe(30);
    vi.advanceTimersByTime(30_500);
    expect(done).toHaveBeenCalledOnce();
    expect(timer.value!.done).toBe(true);
  });

  it('+15 / −15 changes the time left', () => {
    startTimer(restSpec(60));
    adjust(15);
    expect(Math.round(secondsLeft(timer.value!, Date.now()))).toBe(75);
    adjust(-30);
    expect(Math.round(secondsLeft(timer.value!, Date.now()))).toBe(45);
  });

  it('±15 on a workout rest reports its new full length, to remember it (Nov 13)', () => {
    const seen: number[] = [];
    startTimer({ ...restSpec(60), onAdjust: (s) => seen.push(s) });
    adjust(15);
    adjust(15);
    adjust(-15);
    expect(seen).toEqual([75, 90, 75]);
    expect(timer.value!.added).toBe(15);
    for (let i = 0; i < 6; i++) adjust(-15);
    expect(seen.at(-1)).toBe(15); // never below 15 s
  });

  it('per-side hold runs get ready → left → switch → right', () => {
    const done = vi.fn();
    startTimer(holdSpec('Carry', 30, true, done));
    expect(label()).toBe('Get ready');
    vi.advanceTimersByTime(5_200);
    expect(label()).toBe('Left side');
    vi.advanceTimersByTime(30_000);
    expect(label()).toBe('Switch sides');
    vi.advanceTimersByTime(5_000);
    expect(label()).toBe('Right side');
    vi.advanceTimersByTime(30_000);
    expect(done).toHaveBeenCalledOnce();
  });

  it('"Next" skips one phase at a time', () => {
    const done = vi.fn();
    startTimer(holdSpec('Carry', 30, true, done));
    skipPhase();
    expect(label()).toBe('Left side');
    skipPhase();
    expect(label()).toBe('Switch sides');
    skipPhase();
    expect(label()).toBe('Right side');
    skipPhase();
    expect(done).toHaveBeenCalledOnce();
  });

  it('pause freezes the clock', () => {
    startTimer(restSpec(60));
    vi.advanceTimersByTime(10_000);
    togglePause();
    vi.advanceTimersByTime(60_000);
    expect(Math.round(secondsLeft(timer.value!, Date.now()))).toBe(50);
    expect(timer.value!.done).toBe(false);
    togglePause();
    vi.advanceTimersByTime(50_500);
    expect(timer.value!.done).toBe(true);
  });

  it('catches up after the app was in the background', () => {
    const done = vi.fn();
    startTimer(intervalSpec('Morning', [{ label: 'A', seconds: 30 }, { label: 'B', seconds: 30 }], 0, done));
    // Phone sleeps: no ticks for 50 s, then one tick
    vi.setSystemTime(Date.now() + 50_000);
    vi.advanceTimersByTime(200);
    expect(label()).toBe('B');
  });

  it('breathwork ring: one marker per full box cycle, filling as each cycle ends (James, Nov 9)', () => {
    const box = breathSpec({ name: 'Box', steps: [['in', 4], ['hold', 4], ['out', 4], ['hold', 4]] }, 4);
    startTimer(box);
    const now = () => breathProgress(timer.value!, secondsLeft(timer.value!, Date.now()));
    expect(now()).toEqual({ pct: 0, sets: 15, done: 0 }); // 4 min of 16 s cycles; "Get ready" not counted
    vi.advanceTimersByTime(5_000 + 15_800); // most of the way through the first cycle
    expect(now().done).toBe(0);
    vi.advanceTimersByTime(400); // first cycle complete
    expect(now().done).toBe(1);
    expect(now().pct).toBeCloseTo(1 / 15, 2);
    vi.advanceTimersByTime(224_000);
    expect(timer.value!.done).toBe(true);
    expect(now()).toEqual({ pct: 1, sets: 15, done: 15 });
  });

  it('breathwork ring counts 3-step cycles for 4-7-8', () => {
    const s = breathSpec({ name: '4-7-8', steps: [['in', 4], ['hold', 7], ['out', 8]] }, 4);
    expect(s.cycle).toBe(3);
    expect(s.phases.length - 1).toBe(13 * 3);
  });

  it('breathwork fills the minutes with whole breaths', () => {
    const spec = breathSpec({ name: 'Box', steps: [['in', 4], ['hold', 4], ['out', 4], ['hold', 4]] }, 4);
    const total = spec.phases.slice(1).reduce((s, p) => s + p.seconds, 0);
    expect(total).toBe(240);
  });
});

describe('"Get ready" near the end of a rest (James, Nov 9)', () => {
  const spoken = () => vi.mocked(say).mock.calls.map(([w]) => w).filter(Boolean);

  it('a rest longer than 20 s says "Get ready" at 10 s left, then 3, 2, 1, go', () => {
    startTimer(restSpec(60));
    vi.advanceTimersByTime(49_000);
    expect(spoken()).toEqual([]);
    vi.advanceTimersByTime(1_200); // 10 s left
    expect(spoken()).toEqual(['Get ready']);
    vi.advanceTimersByTime(10_000);
    expect(spoken()).toEqual(['Get ready', '3', '2', '1', 'Go']);
  });

  it('a rest of 20 s or less only counts 3, 2, 1', () => {
    startTimer(restSpec(20));
    vi.advanceTimersByTime(20_500);
    expect(spoken()).toEqual(['3', '2', '1', 'Go']);
  });

  it('works on the rests in the rounds timer too', () => {
    startTimer(roundsSpec('Rounds', 2, 30, 30));
    vi.advanceTimersByTime(5_000 + 30_000 + 20_200); // into the rest, 10 s left
    expect(spoken().slice(-2)).toEqual(['Rest', 'Get ready']);
  });

  it('says it once, even with ticks five times a second', () => {
    startTimer(restSpec(45));
    vi.advanceTimersByTime(36_000);
    expect(spoken().filter((w) => w === 'Get ready')).toHaveLength(1);
  });
});

describe('fresh sound between timers, so AirPods connected meanwhile stay in time (James, Nov 10)', () => {
  beforeEach(() => vi.mocked(refreshOnNextTap).mockClear());

  it('a timer that ends or is closed asks for a fresh sound engine at the next tap', () => {
    startTimer(restSpec(30));
    expect(refreshOnNextTap).not.toHaveBeenCalled();
    vi.advanceTimersByTime(30_500);
    expect(refreshOnNextTap).toHaveBeenCalledOnce();
    startTimer(restSpec(30));
    stopTimer();
    expect(refreshOnNextTap).toHaveBeenCalledTimes(2);
  });

  it('a rest that flows straight into a timed set keeps the same engine (no tap in between)', () => {
    startTimer(restSpec(30, undefined, () => holdSpec('Carry', 30, false, undefined, true, false)));
    vi.advanceTimersByTime(30_500);
    expect(timer.value!.spec.title).toBe('Carry');
    expect(refreshOnNextTap).not.toHaveBeenCalled();
  });
});

describe('timed set after rest (James, Nov 7)', () => {
  const hold = (prep: boolean) => holdSpec('Carry', 30, true, undefined, true, prep);

  it('starts the timed set as soon as the rest ends, without a second get-ready', () => {
    const rested = vi.fn();
    startTimer(restSpec(60, rested, (skipped) => hold(skipped)));
    vi.advanceTimersByTime(60_300);
    expect(rested).toHaveBeenCalledOnce();
    expect(timer.value!.spec.title).toBe('Carry');
    expect(timer.value!.done).toBe(false);
    expect(label()).toBe('Left side');
  });

  it('Skip on the rest bar starts it right away, with the 5 s get-ready', () => {
    startTimer(restSpec(60, undefined, (skipped) => hold(skipped)));
    vi.advanceTimersByTime(10_000);
    skipRest();
    expect(timer.value!.spec.title).toBe('Carry');
    expect(label()).toBe('Get ready');
  });

  it('a rest with nothing timed next just ends as before', () => {
    startTimer(restSpec(60, undefined, () => null));
    vi.advanceTimersByTime(60_300);
    expect(timer.value!.done).toBe(true);
    startTimer(restSpec(60, undefined, () => null));
    skipRest();
    expect(timer.value).toBeNull();
  });
});

describe('the rest taken after each set (James, Nov 23)', () => {
  it('a rest that runs out reports its full length, ±15 taps included', () => {
    const end = vi.fn();
    startTimer({ ...restSpec(60), onEnd: end });
    adjust(15);
    vi.advanceTimersByTime(80_000);
    expect(end).toHaveBeenCalledOnce();
    expect(end).toHaveBeenCalledWith(75_000);
  });

  it('Skip, stop, or the next timer taking over report how long it ran, once', () => {
    const skip = vi.fn();
    startTimer({ ...restSpec(60), onEnd: skip });
    vi.advanceTimersByTime(20_000);
    skipRest();
    expect(skip).toHaveBeenCalledWith(20_000);
    const next = vi.fn();
    startTimer({ ...restSpec(60, undefined, () => holdSpec('Carry', 30, false, undefined, true, false)), onEnd: next });
    vi.advanceTimersByTime(60_300);
    expect(next).toHaveBeenCalledWith(60_000); // then the timed set starts
    stopTimer();
    expect(next).toHaveBeenCalledOnce();
    const replaced = vi.fn();
    startTimer({ ...restSpec(90), onEnd: replaced });
    vi.advanceTimersByTime(45_000);
    startTimer(restSpec(60));
    expect(replaced).toHaveBeenCalledWith(45_000);
  });

  it('EMOM in a workout (Dec 7): "Minute 3 of 6", the side and cycles, from where it left off', () => {
    const spec = emomWorkSpec('Suitcase deadlift → row', 6, 2, (k) => ['Right', 'Left'][k % 2], () => 5);
    expect(spec.phases.map((p) => [p.label, p.sub, p.say, p.minute])).toEqual([
      ['Get ready', 'First: Right · 5 cycles', 'Get ready', undefined],
      ['Minute 3 of 6', 'Right · 5 cycles', 'Minute 3. Right side', 2],
      ['Minute 4 of 6', 'Left · 5 cycles', 'Minute 4. Left side', 3],
      ['Minute 5 of 6', 'Right · 5 cycles', 'Minute 5. Right side', 4],
      ['Minute 6 of 6', 'Left · 5 cycles', 'Minute 6. Left side', 5],
    ]);
    expect(spec.phases[0].seconds).toBe(10);
    expect(emomWorkSpec('x', 2, 0, () => 'Right leg', () => 4).phases[1].say).toBe('Minute 1. Right side');
    expect(emomWorkSpec('x', 2, 0, () => 'Clockwise', () => 4).phases[1].say).toBe('Minute 1');
  });

  it('each minute that runs out or is skipped reports its end; closing the timer does not', () => {
    const ended = vi.fn();
    startTimer({ ...emomWorkSpec('x', 3, 0, () => undefined, () => 5), onPhaseEnd: ended });
    vi.advanceTimersByTime(10_000 + 60_000 + 100);
    expect(ended.mock.calls.map((c) => c[0])).toEqual([0, 1]); // get ready, minute 1
    skipPhase();
    expect(ended.mock.calls.map((c) => c[0])).toEqual([0, 1, 2]);
    stopTimer();
    expect(ended).toHaveBeenCalledTimes(3);
  });
});
