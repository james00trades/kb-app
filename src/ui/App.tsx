import { useEffect } from 'preact/hooks';
import { updateReady } from '../lib/pwa';
import { streakHeat, streakParts, streakPartsDone } from '../engine/streak';
import { currentStreak, draft, levelUp, loadError, logDueCount, lookAt, photoSession, ready, routinePicker, tab, type Tab } from '../lib/store';
import { timer } from '../lib/timer';
import { setAwake } from '../lib/wakelock';
import { BodySheet } from './Body';
import { Icon } from './common';
import { PhotoSession } from './PhotoSession';
import { History } from './History';
import { LevelUp } from './LevelUp';
import { Library, MoveSheet } from './Library';
import { RoutinePicker } from './RoutinePicker';
import { Settings } from './Settings';
import { Sky, Sparks, topDays } from './Sparks';
import { UpdateOrb } from './UpdateOrb';
import { RestBar, TimerOverlay } from './TimerView';
import { Timers } from './Timers';
import { Today } from './Today';
import { WorkoutLook } from './WorkoutLook';

const TABS: { id: Tab; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'timers', label: 'Timers' },
  { id: 'library', label: 'Library' },
  { id: 'history', label: 'Progress' },
  { id: 'settings', label: 'Settings' },
];

export function App() {
  const awake = !!draft.value || !!timer.value || photoSession.value;
  useEffect(() => setAwake(awake), [awake]);

  if (loadError.value) {
    return (
      <div class="screen">
        <h1>Something went wrong</h1>
        <p>The app couldn't open its saved data. Your data is still on the phone.</p>
        <pre class="small muted">{loadError.value}</pre>
      </div>
    );
  }
  if (!ready.value) return <div class="screen muted">Loading…</div>;

  const t = tab.value;
  return (
    <>
      <StreakBar />
      {/* New version ready: a circle that bursts into the top right corner, then pulses (James, Nov 19).
          Never mid-workout; it bursts in when the workout ends, after any new streak level. */}
      {updateReady.value && !draft.value && !levelUp.value && <UpdateOrb />}
      <main class="main">
        {routinePicker.value ? (
          <RoutinePicker />
        ) : (
          <>
            {lookAt.value ? (
              <WorkoutLook />
            ) : (
              <>
                {t === 'today' && <Today />}
                {t === 'timers' && <Timers />}
                {t === 'library' && <Library />}
                {t === 'history' && <History />}
                {t === 'settings' && <Settings />}
              </>
            )}
          </>
        )}
      </main>
      <RestBar />
      <nav class={`tabbar ${routinePicker.value?.welcome ? 'hidden' : ''}`}>
        {TABS.map((x) => (
          <button
            key={x.id}
            class={`tab ${t === x.id ? 'active' : ''}`}
            onClick={() => {
              tab.value = x.id;
              routinePicker.value = null;
              lookAt.value = null;
              window.scrollTo(0, 0);
            }}
          >
            <span class="tab-icon">
              <Icon name={x.id} />
              {x.id === 'today' && logDueCount.value > 0 && (
                <span class="tab-badge" aria-label={`${logDueCount.value} to log`}>
                  {logDueCount.value}
                </span>
              )}
            </span>
            <span>{x.id === 'today' && draft.value ? 'Workout' : x.label}</span>
          </button>
        ))}
      </nav>
      <MoveSheet />
      <BodySheet />
      <TimerOverlay />
      <PhotoSession />
      <LevelUp />
    </>
  );
}

/** Always at the top: days in a row kept (warm-up and full workout, or the walk; Nov 14). */
function StreakBar() {
  const { current, best, todayKept, today } = currentStreak.value;
  const doneToday = streakPartsDone(today);
  const bestEver = current > 1 && current >= best;
  const top = topDays(current);
  const heat = streakHeat(current);
  return (
    <header class="topbar">
      {/* From 20 the effects reach further, so the day count moves clear of them (James, Dec 1: "keep pushing right") */}
      <div class={`streak ${todayKept ? '' : 'cold'} ${heat >= 20 ? 'far' : ''}`} aria-label={`${current} day streak. Best ${best}.`}>
        <Sky heat={heat} />
        <span class={`flame heat-${heat}`}>
          <Icon name="flame" size={26} filled={todayKept} />
          <Sparks heat={heat} />
          {/* From the 2nd day at the top level (day 25), its count over the flame's corner (Dec 1) */}
          {top >= 2 && (
            <span class="nova-count" aria-label={`${top} days at the top streak level`}>
              {top}
            </span>
          )}
        </span>
        {current === 0 && best === 0 ? (
          <span class="streak-label">Start your streak today</span>
        ) : (
          <>
            <span class="streak-n">{current}</span>
            <span class="streak-label">day streak</span>
          </>
        )}
        <span class="streak-side">
          {todayKept ? (
            <span class="good-text">✓ Today done</span>
          ) : doneToday > 0 ? (
            `${doneToday} of ${streakParts(today)} done today`
          ) : current > 0 ? (
            'Keep it going today'
          ) : best > 0 ? (
            'New streak starts today'
          ) : null}
          {best > 0 && <br />}
          {best > 0 && (bestEver ? <span class="good-text">Your best ever!</span> : `Best: ${best} day${best === 1 ? '' : 's'}`)}
        </span>
      </div>
    </header>
  );
}
