// App state (signals) and the actions that change it. Everything is saved to IndexedDB as it changes.
import { computed, signal } from '@preact/signals';
import { loadData, type AppData } from '../engine/data';
import {
  back, dayAt, finishSession, initialState, localDate, markDone, migrateState, no35, passDay, planSession, startDraft, startRoutine, upcoming, withLatestEvening,
  type DraftItem, type EngineState, type PlannedSession, type SessionDraft, type SessionLog,
} from '../engine/engine';
import { addDays, dayParts, heatReached, seededFix, seedApplies, streak, type DayParts, type StreakFix } from '../engine/streak';
import { bodyDue as dueNow, weightSummary, weightTrend } from '../engine/body';
import { db, getKV, putKV, type BodyEntry, type Daily, type PhotoMeta, type Pose } from './db';
import { setAudioSession, setVoice } from './sound';
import { toBase64 } from './backup';
import { buildReport, checkInDue, pickPhotoDates, type CheckIn, type CheckInImage, type ReportInput } from './checkin';

export const data: AppData = loadData();

export interface Settings {
  voice: boolean;
  throughSilent: boolean;
  defaultRest: number;
  /** Rest James set for a move by changing it during a workout (Nov 13), by move id. */
  restByMove: Record<string, number>;
  bells: number[];
}

export interface Meta {
  createdAt: number;
  lastBackupAt?: number;
}

const defaultSettings = (): Settings => ({
  voice: true,
  throughSilent: false,
  defaultRest: data.plan.defaultRest,
  restByMove: {},
  bells: [18, 30, 45],
});

export type Tab = 'today' | 'timers' | 'library' | 'history' | 'settings';

export const ready = signal(false);
export const loadError = signal<string | null>(null);
export const tab = signal<Tab>('today');
export const engine = signal<EngineState>(initialState());
export const settings = signal<Settings>(defaultSettings());
export const meta = signal<Meta>({ createdAt: Date.now() });
export const unlocked = signal<string[]>([]);
export const draft = signal<SessionDraft | null>(null);
export const sessions = signal<SessionLog[]>([]);
export const daily = signal<Record<string, Daily>>({});
export const persisted = signal<boolean | null>(null);
/** Weight and waist by local date. */
export const body = signal<Record<string, BodyEntry>>({});
/** Progress photo details and previews, newest first. */
export const photos = signal<PhotoMeta[]>([]);
/** The weight or waist entry sheet that's open (any screen). */
/** The weight/waist entry sheet. `then` runs after a save (e.g. start the warm-up after weighing in). */
export const bodySheet = signal<{ kind: 'weight' | 'waist'; date?: string; then?: () => void } | null>(null);
/** Which half of the Progress tab is showing. */
export const progressView = signal<'body' | 'workouts'>('body');
/** The progress-photo camera is open. */
export const photoSession = signal(false);
/** James's Claude API key (this phone only; never in backups). */
export const apiKey = signal<string | null>(null);
/** Optional "About you" text sent with each check-in. */
export const checkinAbout = signal('');
/** Weekly check-ins with Claude, newest first. */
export const checkins = signal<CheckIn[]>([]);
/** James's own streak count up to a day (Settings → Streak), or null. */
export const streakFix = signal<StreakFix | null>(null);
/** Set for James in an update (he asked on Nov 10, 2026): 5 days in a row, Nov 10 included. Applied once. */
const STREAK_SEED: StreakFix = { through: '2026-11-10', count: 5 };
const STREAK_SEED_KEY = 'streakSeed-2026-11-10';
/** Set once the logs' 35 lb bells have become 30 (Nov 24, no35). */
const NO_35_KEY = 'no35-2026-11-24';
/** James's first EMOM block (Dec 7), switched to once in an update (EMOM_BLOCK_KEY). */
const EMOM_BLOCK = 'emom-block-1';
const EMOM_BLOCK_KEY = 'emomBlock1-2026-12-07';
export const checkinRunning = signal(false);
export const checkinError = signal<string | null>(null);
/** Move id whose card (cues) is open. */
export const moveSheet = signal<string | null>(null);
/** The workout screen is showing. Off when James backs out to the day; the workout stays in progress. */
export const workoutOpen = signal(false);
/** The level and routine picker (Nov 20, 2026). `welcome`: the first time the app opens on a new phone. */
export const routinePicker = signal<{ welcome: boolean } | null>(null);
/** Which of the next 7 days is open (0 = today), or null for the 7-day list. */
export const openDay = signal<number | null>(null);

/** A look at a workout that isn't running: another day's plan, or one already done (James, Nov 24: "I want
 *  to be able to tap into future or past workouts… I shouldn't be able to start the workout, but tapping
 *  in should be fine"). Read only. */
export interface WorkoutLook {
  eyebrow: string;
  title: string;
  note?: string;
  items: DraftItem[];
}
export const lookAt = signal<WorkoutLook | null>(null);

/** Open a look at a session: the sets as the workout would start them, or the sets he logged. */
export function lookAtWorkout(eyebrow: string, session: PlannedSession, log?: SessionLog, note?: string) {
  const items = log && log.items.length ? log.items : startDraft(session, 'look', Date.now()).items;
  lookAt.value = { eyebrow, title: `Day ${session.day} · ${session.title}`, note, items };
  window.scrollTo(0, 0);
}
/** Today's local date. Kept current when the app comes back from the background (see refreshDate). */
export const todayStr = signal(localDate(Date.now()));

export function refreshDate() {
  const d = localDate(Date.now());
  if (d !== todayStr.value) todayStr.value = d;
}

const planData = (): AppData => ({ ...data, plan: { ...data.plan, defaultRest: settings.value.defaultRest } });

/** The day James made a rest day (Nov 28: "I need the ability to make a day an active rest day"). */
export const restDay = signal<string | null>(null);

/** Today is a workout day he made a rest day, not logged yet: today shows that week's rest day, and the
 *  workout waits for tomorrow. */
export const restInstead = computed(() => restDay.value === todayStr.value && dayAt(data.plan, engine.value.pointer) !== 'REST');

export const today = computed<PlannedSession>(() =>
  planSession(planData(), engine.value, settings.value.bells, restInstead.value ? 'REST' : undefined),
);

export interface DayPlan {
  date: string;
  session: PlannedSession;
  /** Today's workout or rest day, once it's logged. */
  log?: SessionLog;
}

/** The next 7 days. Today is the next session, or the one already logged today (then the
 * next session falls on tomorrow). */
export const week = computed<DayPlan[]>(() => {
  const log = sessions.value.find((s) => s.date === todayStr.value && s.status !== 'skipped');
  const days: DayPlan[] = log
    ? [{ date: todayStr.value, session: withLatestEvening(data, log.session), log }]
    : restInstead.value
      ? [{ date: todayStr.value, session: today.value }]
      : [];
  for (const session of upcoming(planData(), engine.value, 7 - days.length, settings.value.bells)) {
    days.push({ date: addDays(todayStr.value, days.length), session });
  }
  return days;
});

/** A past day, to pull up and log what he did (James, Nov 29: "If I missed logging a day, I only want to be
 *  able to find that day, pull it up, and log what I did"; "ANY past day"). Not logged: the workout the plan
 *  is on (or that week's rest day if he made it an active rest day). */
export interface PastDay extends DayPlan {
  logged: boolean;
  editable: boolean;
  /** A rest day, or a workout marked done afterwards, can be undone and picked again. */
  undoable: boolean;
  parts: DayParts;
}
export function pastDay(date: string): PastDay {
  const logs = sessions.value.filter((s) => s.date === date);
  const log = logs.find((s) => s.status !== 'skipped');
  const skipped = logs.find((s) => s.status === 'skipped');
  const rest = restDay.value === date && dayAt(data.plan, engine.value.pointer) !== 'REST';
  const session = withLatestEvening(
    data,
    (log ?? skipped)?.session ?? planSession(planData(), engine.value, settings.value.bells, rest ? 'REST' : undefined),
  );
  return {
    date,
    session,
    log,
    logged: logs.length > 0 || !!daily.value[date]?.warmup,
    editable: !skipped || !!log,
    undoable: !!log && (log.status === 'rest' || !!log.loggedLater),
    parts: dayParts(logs, daily.value[date], session.day === 'REST'),
  };
}

/** How many past days the day list shows (yesterday, then 7 more a tap). */
export const pastShown = signal(1);

export const weights = computed(() => weightTrend(Object.values(body.value)));
export const weightStats = computed(() => weightSummary(weights.value));
export const bodyDue = computed(() =>
  dueNow(Object.values(body.value), photos.value.map((p) => p.date), todayStr.value),
);

/** A check-in is worth running: a key is set, a week has passed, and there's something to look at. */
export const checkinDue = computed(
  () =>
    !!apiKey.value &&
    checkInDue(checkins.value, todayStr.value) &&
    (weights.value.length >= 3 || sessions.value.some((s) => s.status === 'done' || s.status === 'partial')),
);

/** How many "log it" reminders are showing (weight, photos, waist, check-in): the badge on the Today tab. */
export const logDueCount = computed(() => {
  const d = bodyDue.value;
  return [d.weight, d.photos, d.waist, checkinDue.value].filter(Boolean).length;
});

/** A new streak level just reached (James, Nov 22): the flame fills the screen until tapped. */
export const levelUp = signal<{ days: number; heat: number } | null>(null);

/** After something that can finish today (the workout, the warm-up, the rest-day walk): did the
 *  streak's flame just step up? `before` is the streak count from just before it. */
function noteLevelUp(before: number) {
  const days = currentStreak.value.current;
  const heat = heatReached(before, days);
  if (heat) levelUp.value = { days, heat };
}

export const currentStreak = computed(() =>
  streak(sessions.value, daily.value, todayStr.value, streakFix.value, today.value.day === 'REST'),
);

export const isUnlocked = (id: string) =>
  !!data.moveById.get(id)?.unlocked || unlocked.value.includes(id);

const uid = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

export async function init() {
  try {
    let [eng, set, met, unl, dr, sess, days, bodyRows, photoRows, key, about, cks, fix, seeded, chose, fixed35] = await Promise.all([
      getKV<EngineState>('engine'),
      getKV<Settings>('settings'),
      getKV<Meta>('meta'),
      getKV<string[]>('unlocked'),
      getKV<SessionDraft | null>('draft'),
      db.sessions.orderBy('startedAt').reverse().toArray(),
      db.daily.toArray(),
      db.body.toArray(),
      db.photos.orderBy('date').reverse().toArray(),
      getKV<string>('apiKey'),
      getKV<string>('checkinAbout'),
      getKV<CheckIn[]>('checkins'),
      getKV<StreakFix>('streakFix'),
      getKV<boolean>(STREAK_SEED_KEY),
      getKV<boolean>('routineChosen'),
      getKV<boolean>(NO_35_KEY),
    ]);
    restDay.value = (await getKV<string | null>('restDay')) ?? null;
    // Once (Nov 24): James has no 35 lb bell, so a 35 in the logs, progress or a workout in progress was
    // his 30 (no35). Not on a phone whose own bells include a 35.
    if (!fixed35) {
      if (!{ ...defaultSettings(), ...set }.bells.includes(35)) {
        sess = sess.map(no35);
        await db.sessions.bulkPut(sess);
        if (eng) await putKV('engine', (eng = no35(eng)));
        if (dr) await putKV('draft', (dr = no35(dr)));
      }
      await putKV(NO_35_KEY, true);
    }
    if (eng) {
      // Older saves (levels and routines, Nov 20; hold times by move, Nov 22) catch up, from the logs if need be
      const migrated = migrateState({ ...initialState(), ...eng, planVersion: eng.planVersion }, data, sess);
      engine.value = migrated;
      if (migrated.planVersion !== eng.planVersion) await putKV('engine', migrated);
    } else {
      engine.value = initialState();
    }
    // Once (Dec 7, James: "We finished foundations… I want to switch to EMOM-style training"): his Block 1
    // starts at its Day A. Not mid-workout: then it waits for the next time the app opens.
    if (eng && !dr && !(await getKV<boolean>(EMOM_BLOCK_KEY))) {
      if (engine.value.routine?.id !== EMOM_BLOCK) {
        engine.value = startRoutine(engine.value, EMOM_BLOCK);
        await putKV('engine', engine.value);
      }
      await putKV(EMOM_BLOCK_KEY, true);
    }
    const saved = { ...defaultSettings(), ...set };
    // James's bells are 18, 30 and 45 lb (Nov 24). Swap out the old starting list if it was never edited.
    if (saved.bells.join() === '25,45') {
      saved.bells = defaultSettings().bells;
      await putKV('settings', saved);
    }
    settings.value = saved;
    if (met) meta.value = met;
    else await putKV('meta', meta.value);
    unlocked.value = unl ?? [];
    draft.value = dr ?? null;
    workoutOpen.value = !!dr;
    if (dr) openDay.value = 0;
    sessions.value = sess;
    daily.value = Object.fromEntries(days.map((d) => [d.date, d]));
    body.value = Object.fromEntries(bodyRows.map((b) => [b.date, b]));
    photos.value = photoRows.sort((a, b) => b.takenAt - a.takenAt);
    apiKey.value = key ?? null;
    checkinAbout.value = about ?? '';
    checkins.value = cks ?? [];
    streakFix.value = fix ?? null;
    if (!seeded) {
      // James's count only: a phone first opened after Nov 10 (someone else's, a new install) starts clean
      if (seedApplies(met?.createdAt, STREAK_SEED)) {
        streakFix.value = seededFix(fix ?? null, STREAK_SEED);
        await putKV('streakFix', streakFix.value);
      }
      await putKV(STREAK_SEED_KEY, true);
    }
    // A brand-new phone (someone James shared the app with) picks where to start
    if (!eng && !sess.length && !chose) routinePicker.value = { welcome: true };
    setVoice(settings.value.voice);
    setAudioSession(settings.value.throughSilent);
    ready.value = true;
  } catch (e) {
    loadError.value = String(e);
  }
  if (navigator.storage?.persist) {
    try {
      persisted.value = (await navigator.storage.persisted()) || (await navigator.storage.persist());
    } catch {
      persisted.value = false;
    }
  }
}

async function saveEngine(next: EngineState) {
  engine.value = next;
  await putKV('engine', next);
}

// ---------- Workout ----------

export async function startWorkout() {
  const d = startDraft(today.value, uid(), Date.now());
  draft.value = d;
  workoutOpen.value = true;
  await putKV('draft', d);
}

export async function updateDraft(fn: (d: SessionDraft) => SessionDraft) {
  if (!draft.value) return;
  const d = fn(draft.value);
  draft.value = d;
  await putKV('draft', d);
}

export async function discardWorkout() {
  draft.value = null;
  await putKV('draft', null);
}

export async function finishWorkout(effort: number, pain: boolean) {
  const d = draft.value;
  if (!d) return;
  const before = currentStreak.value.current;
  const r = finishSession(data.plan, engine.value, d, { effort, pain }, Date.now());
  await db.sessions.put(r.log);
  sessions.value = [r.log, ...sessions.value];
  const newly = r.trained.filter((id) => !isUnlocked(id));
  if (newly.length) {
    unlocked.value = [...unlocked.value, ...newly];
    await putKV('unlocked', unlocked.value);
  }
  await saveEngine(r.state);
  await discardWorkout();
  noteLevelUp(before);
}

// ---------- Rotation ----------

/** Log today (or a past day, Nov 29) as a rest day or a skipped day. */
export async function passToday(kind: 'rest' | 'skipped', walk?: boolean, date = todayStr.value) {
  const before = currentStreak.value.current;
  const session = date === todayStr.value ? today.value : pastDay(date).session;
  // A rest day he added keeps the rotation where it is: the workout moves to the next day (Nov 28)
  const added = kind === 'rest' && session.day === 'REST' && dayAt(data.plan, engine.value.pointer) !== 'REST';
  const r = passDay(data.plan, engine.value, session, kind, uid(), Date.now(), walk);
  const log = { ...r.log, date, ...(added ? { addedRest: true } : {}) };
  await db.sessions.put(log);
  sessions.value = [log, ...sessions.value];
  if (added) await makeRestDay(false);
  else await saveEngine(r.state);
  noteLevelUp(before);
}

/** A past day's workout, done but not logged: mark it done (Nov 29). */
export async function markPastDone(date: string) {
  const before = currentStreak.value.current;
  const y = pastDay(date);
  const r = markDone(data.plan, engine.value, y.session, uid(), y.date, Date.now());
  await db.sessions.put(r.log);
  sessions.value = [r.log, ...sessions.value];
  await saveEngine(r.state);
  noteLevelUp(before);
}

/** Undo a past day's workout-or-rest choice so it can be picked again (James, Nov 29: "select if I did the
 *  workout or substituted an active rest day"): the log goes, and the plan steps back if it had moved on. */
export async function undoPast(date: string) {
  const y = pastDay(date);
  const log = y.log;
  if (!log || !y.undoable) return;
  await db.sessions.delete(log.id);
  sessions.value = sessions.value.filter((s) => s.id !== log.id);
  if (!log.addedRest) await saveEngine({ ...engine.value, pointer: back(data.plan, engine.value.pointer) });
}

/** Make today (or a past day) a rest day, or undo that (Nov 28). Logged only once the walk is marked done. */
export async function makeRestDay(on: boolean, date = todayStr.value) {
  restDay.value = on ? date : null;
  await putKV('restDay', restDay.value);
}

/** Start a routine now: its Week 1, Day A is the next workout (James, Nov 20). */
export async function chooseRoutine(id: string) {
  await saveEngine(startRoutine(engine.value, id));
  await putKV('routineChosen', true);
  routinePicker.value = null;
}

export async function backOneDay() {
  await saveEngine({ ...engine.value, pointer: back(data.plan, engine.value.pointer) });
}

// ---------- Extras, settings, library ----------

/** Mark today's wake-up, warm-up or evening holds done (or undo it). */
export async function setPart(kind: 'morning' | 'warmup' | 'evening', done: boolean, date = localDate(Date.now())) {
  const before = currentStreak.value.current;
  const row: Daily = { ...(daily.value[date] ?? { date }), [kind]: done ? Date.now() : undefined };
  daily.value = { ...daily.value, [date]: row };
  await db.daily.put(row);
  if (done) noteLevelUp(before);
}

/** Settings → Streak: "I'd kept this many days in a row before today" (James, Nov 10).
 *  Anchored at yesterday, so today still adds to it once it's done. */
export async function setStreakBeforeToday(count: number) {
  const fix: StreakFix = { through: addDays(todayStr.value, -1), count: Math.max(0, Math.round(count)) };
  streakFix.value = fix;
  await putKV('streakFix', fix);
}

export async function updateSettings(patch: Partial<Settings>) {
  const next = { ...settings.value, ...patch };
  next.bells = [...new Set(next.bells)].sort((a, b) => a - b);
  settings.value = next;
  setVoice(next.voice);
  setAudioSession(next.throughSilent);
  await putKV('settings', next);
}

/** Remember the rest James picked for a move. Back at the default, the move follows the default again. */
export async function setMoveRest(key: string, seconds: number) {
  const { [key]: _, ...others } = settings.value.restByMove;
  await updateSettings({ restByMove: seconds === settings.value.defaultRest ? others : { ...others, [key]: seconds } });
}

export async function clearMoveRest(key: string) {
  const { [key]: _, ...others } = settings.value.restByMove;
  await updateSettings({ restByMove: others });
}

export async function unlockMove(id: string) {
  if (isUnlocked(id)) return;
  unlocked.value = [...unlocked.value, id];
  await putKV('unlocked', unlocked.value);
}

export async function markBackedUp() {
  meta.value = { ...meta.value, lastBackupAt: Date.now() };
  await putKV('meta', meta.value);
}

export const backupDue = computed(() => {
  const last = meta.value.lastBackupAt;
  const workouts = sessions.value.filter((s) => s.status === 'done' || s.status === 'partial').length;
  if (!workouts) return false;
  return !last || Date.now() - last > 7 * 24 * 3600 * 1000;
});

// ---------- Weight, waist and progress photos ----------

/** Set (or clear, with undefined) the weight or waist for a date. */
export async function setBody(date: string, patch: { weight?: number; waist?: number }) {
  const row: BodyEntry = { ...(body.value[date] ?? { date }), ...patch };
  if (row.weight === undefined) delete row.weight;
  if (row.waist === undefined) delete row.waist;
  const next = { ...body.value };
  if (row.weight === undefined && row.waist === undefined) {
    delete next[date];
    await db.body.delete(date);
  } else {
    next[date] = row;
    await db.body.put(row);
  }
  body.value = next;
}

/** Save a progress photo for today. Replaces a photo of the same pose already taken today. */
export async function addPhoto(pose: Pose, data: ArrayBuffer, thumb: ArrayBuffer): Promise<PhotoMeta> {
  const now = Date.now();
  const meta: PhotoMeta = { id: uid(), date: localDate(now), pose, takenAt: now, thumb };
  const replaced = photos.value.filter((p) => p.date === meta.date && p.pose === pose).map((p) => p.id);
  await db.transaction('rw', db.photos, db.photoFiles, async () => {
    await db.photos.bulkDelete(replaced);
    await db.photoFiles.bulkDelete(replaced);
    await db.photos.put(meta);
    await db.photoFiles.put({ id: meta.id, data });
  });
  photos.value = [meta, ...photos.value.filter((p) => !replaced.includes(p.id))];
  return meta;
}

export async function deletePhoto(id: string) {
  await db.transaction('rw', db.photos, db.photoFiles, async () => {
    await db.photos.delete(id);
    await db.photoFiles.delete(id);
  });
  photos.value = photos.value.filter((p) => p.id !== id);
}

/** The full-size picture (loaded only when needed). */
export async function photoData(id: string): Promise<ArrayBuffer | undefined> {
  return (await db.photoFiles.get(id))?.data;
}

// ---------- Weekly check-in with Claude ----------

export async function saveApiKey(key: string | null) {
  const k = key?.trim() || null;
  apiKey.value = k;
  if (k) await putKV('apiKey', k);
  else await db.kv.delete('apiKey');
}

export async function saveCheckinAbout(text: string) {
  checkinAbout.value = text;
  await putKV('checkinAbout', text);
}

/** The first photo set, the one from about a month ago, and the latest (up to 9 pictures), oldest first. */
async function checkinPhotos(): Promise<{ sets: { label: string; date: string; poses: Pose[] }[]; images: CheckInImage[] }> {
  const picks = pickPhotoDates(photos.value.map((p) => p.date), todayStr.value);
  const order: Pose[] = ['front', 'side', 'back'];
  const sets: { label: string; date: string; poses: Pose[] }[] = [];
  const images: CheckInImage[] = [];
  for (const pick of picks) {
    const metas = order
      .map((pose) => photos.value.find((p) => p.date === pick.date && p.pose === pose))
      .filter((m): m is PhotoMeta => !!m);
    const poses: Pose[] = [];
    for (const m of metas) {
      const buf = await photoData(m.id);
      if (!buf) continue;
      poses.push(m.pose);
      images.push({ label: `${pick.label} (${pick.date}), ${m.pose}:`, data: toBase64(buf) });
    }
    if (poses.length) sets.push({ ...pick, poses });
  }
  return { sets, images };
}

/** Everything the report needs except the photos. */
function reportInput(note: string): Omit<ReportInput, 'photoSets'> {
  const plan = today.value;
  return {
    today: todayStr.value,
    program: {
      name: plan.phaseName,
      level: plan.level,
      levelName: data.plan.levels.find((l) => l.n === plan.level)?.name,
      week: plan.week,
      weeks: plan.routineWeeks,
      effort: plan.effort,
      rotation: data.plan.rotation,
      levels: data.plan.levels.map((l) => ({
        n: l.n,
        name: l.name,
        summary: l.summary,
        routines: data.routines.filter((r) => r.level === l.n).map((r) => r.name),
      })),
    },
    about: checkinAbout.value,
    note,
    streak: { current: currentStreak.value.current, best: currentStreak.value.best },
    weights: weights.value,
    body: Object.values(body.value),
    sessions: sessions.value,
    daily: daily.value,
    checkins: checkins.value,
    restSeconds: settings.value.defaultRest,
    restByMove: Object.entries(settings.value.restByMove).map(([k, seconds]) => ({ name: data.moveById.get(k)?.name ?? k, seconds })),
  };
}

/** The same report the check-in sends, without pictures, for James to paste into a chat with Claude (James, Nov 10). */
export function statsForClaude(): string {
  const photoDates = [...new Set(photos.value.map((p) => p.date))].sort();
  return buildReport({ ...reportInput(''), photoSets: [], copyPhotoDates: photoDates });
}

/** Copies the stats (built before any await, so iOS still counts it as the tap). Falls back to the share sheet. */
export async function copyStatsForClaude(): Promise<'copied' | 'shared' | 'failed'> {
  const text = statsForClaude();
  try {
    await navigator.clipboard.writeText(text);
    return 'copied';
  } catch {
    try {
      await navigator.share({ text });
      return 'shared';
    } catch {
      return 'failed';
    }
  }
}

export async function runCheckIn(note: string) {
  const key = apiKey.value;
  if (!key || checkinRunning.value) return;
  checkinRunning.value = true;
  checkinError.value = null;
  try {
    const { sets, images } = await checkinPhotos();
    const report = buildReport({ ...reportInput(note), photoSets: sets });
    const { requestCheckIn } = await import('./checkin-api');
    const r = await requestCheckIn({ apiKey: key, report, images });
    const entry: CheckIn = {
      id: uid(),
      date: todayStr.value,
      at: Date.now(),
      model: r.model,
      note: note.trim() || undefined,
      result: r.result,
      usage: r.usage,
    };
    checkins.value = [entry, ...checkins.value];
    await putKV('checkins', checkins.value);
  } catch (e) {
    checkinError.value = (e as Error).message;
  } finally {
    checkinRunning.value = false;
  }
}

export async function deleteCheckIn(id: string) {
  checkins.value = checkins.value.filter((c) => c.id !== id);
  await putKV('checkins', checkins.value);
}
