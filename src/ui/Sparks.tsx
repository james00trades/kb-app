// Sparks off the streak flame (James, Nov 19: "some sparks? Starting with campfire sparks, then moving
// up to straight up welding sparks for the intense one"). Each spark is a tiny element with its own
// path, speed and delay; the motion itself is CSS (.sparks in styles.css), so it costs little.
//
// Past the supernova (James, Dec 1: "a few more animations after supernova... one at 18, 20, 22, 24... more
// intense without getting too busy"; "each advance is additive"): every level keeps what came before and adds
// one thing. 18 shooting stars, 20 lightning with a purple pulse, 22 a black hole, 24 a galaxy in space gas,
// all turning gold. The looks are in styles.css; the example page was "Streak Levels 18-24".

export interface SparkSet {
  kind: 'ember' | 'weld';
  count: number;
  /** Seconds for one spark's flight: [fastest, slowest]. */
  dur: [number, number];
  /** How far a spark travels, px: [least, most]. */
  reach: [number, number];
  /** Sideways spread, px (embers) or the fan's half-angle in degrees (welding). */
  spread: number;
}

/** By heat step (streakHeat). None below 6 days. */
export const SPARKS: Record<number, SparkSet> = {
  6: { kind: 'ember', count: 3, dur: [2.2, 3.0], reach: [16, 22], spread: 6 }, // campfire: a few lazy embers
  8: { kind: 'ember', count: 5, dur: [1.5, 2.2], reach: [20, 28], spread: 9 },
  10: { kind: 'ember', count: 8, dur: [0.9, 1.4], reach: [22, 32], spread: 12 },
  12: { kind: 'ember', count: 12, dur: [0.75, 1.15], reach: [26, 38], spread: 15 }, // campfire at its most intense
  14: { kind: 'weld', count: 16, dur: [0.35, 0.7], reach: [18, 34], spread: 80 }, // welding: a hard, fast spray
};
// 16 and up: the same welding sparks, with more behind them at each step
for (const h of [16, 18, 20, 22, 24]) SPARKS[h] = SPARKS[14];

/** From 16 days, a supernova behind the welding flame (James, Nov 19): a glow, turning light rays,
 *  shockwave rings and a flashing core. Pure CSS (.nova in styles.css). */
export const NOVA_FROM = 16;
/** 18: shooting stars burst out from behind the flame and fly outward, each with a faint spark trail. */
export const STARS_FROM = 18;
/** 20: lightning off the flame in three flashes, each with a purple pulse through the bar. */
export const BOLTS_FROM = 20;
/** 22: a black hole with a spinning gold and violet disk, in front of the supernova. */
export const HOLE_FROM = 22;
/** 24: everything gold, and a spiral galaxy turning behind it all in purple and green space gas. */
export const GALAXY_FROM = 24;

/** The top streak level: past it, a counter (James, Dec 1: "the bottom left counter should begin after day 24"). */
export const TOP_FROM = 24;

/** Days in a row at the top level: day 24 is the 1st, so the counter shows from day 25 (2). */
export const topDays = (streak: number) => (streak >= TOP_FROM ? streak - TOP_FROM + 1 : 0);

/** Repeatable "random" in [0, 1), so the sparks look scattered but don't jump on every redraw. */
const rand = (i: number, salt: number) => {
  const x = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const between = ([a, b]: [number, number], r: number) => a + (b - a) * r;

/** One spark's CSS variables: where it ends up, how long it takes, and when it starts. */
export function sparkVars(set: SparkSet, i: number): Record<string, string> {
  const dur = between(set.dur, rand(i, 1));
  const delay = -dur * rand(i, 2); // already mid-flight on first paint, so they never all start together
  const reach = between(set.reach, rand(i, 3));
  if (set.kind === 'ember') {
    const dx = (rand(i, 4) * 2 - 1) * set.spread;
    const wob = (rand(i, 5) * 2 - 1) * 4;
    return { '--dur': `${dur.toFixed(2)}s`, '--delay': `${delay.toFixed(2)}s`, '--dx': `${dx.toFixed(1)}px`, '--wob': `${wob.toFixed(1)}px`, '--rise': `${reach.toFixed(1)}px` };
  }
  // Welding: shoot out in a fan above the flame, then fall
  const deg = -90 + (rand(i, 4) * 2 - 1) * set.spread;
  const rad = (deg * Math.PI) / 180;
  return {
    '--dur': `${dur.toFixed(2)}s`,
    '--delay': `${delay.toFixed(2)}s`,
    '--dx': `${(Math.cos(rad) * reach).toFixed(1)}px`,
    '--dy': `${(Math.sin(rad) * reach).toFixed(1)}px`,
    '--a': `${(deg + 90).toFixed(0)}deg`,
  };
}

// ---------- 18: shooting stars ----------

/** [angle°, distance px, cycle s, start s]. Steep ones leave the bar fast, shallow ones cross it; short
 *  cycles with the flight 40% of each, so one is usually on its way out (James: "less 'downtime'"). */
export const STARS: [number, number, number, number][] = [
  [-27, 110, 1.7, -0.2],
  [-7, 300, 2.3, -1.1],
  [13, 240, 2.0, -0.7],
  [33, 90, 1.5, -1.0],
  [-16, 210, 2.6, -1.9],
];
const TRAIL = 7;
/** The head's flight, as a share of its cycle (matches @keyframes star-fly). */
const FLIGHT = 0.4;

/** Each trail spark sits on the star's path and lights up as the head passes it. */
export function trailVars(star: number, i: number): Record<string, string> {
  const [, d, P, t0] = STARS[star];
  const x = 10 + ((d * 0.75 - 10) * (i + 1)) / (TRAIL + 1);
  const dl = t0 + ((x - 2) / (d - 2)) * FLIGHT * P;
  const jy = (rand(i, star + 7) * 2 - 1) * 2.5;
  return { '--x': `${x.toFixed(1)}px`, '--dl': `${dl.toFixed(2)}s`, '--jy': `${jy.toFixed(1)}px` };
}

function Burst() {
  return (
    <span class="burst" aria-hidden="true">
      {STARS.map(([ang, d, P, t0], s) => (
        <span key={s} class="st" style={{ '--ang': `${ang}deg`, '--d': `${d}px`, '--P': `${P}s`, '--t0': `${t0}s` }}>
          <i class="head" />
          {Array.from({ length: TRAIL }, (_, i) => (
            <i key={i} class="tr" style={trailVars(s, i)} />
          ))}
        </span>
      ))}
    </span>
  );
}

// ---------- 20: lightning ----------

/** [path, branch, which flash]: A and B as before, C a flash of its own up into the top left (James: "a third
 *  in there that uses the space in the top left quadrant"). Bolts and pulses share one cycle (--zap). */
const BOLTS: [string, string, 'zapA' | 'zapB' | 'zapC' | 'zapAB'][] = [
  ['M7 -5 L15 -9 L12 -12 L23 -16 L20 -19 L34 -24', 'M23 -16 L30 -13 L37 -15', 'zapA'],
  ['M9 1 L19 3 L16 7 L29 8 L26 12 L44 14', 'M29 8 L36 4 L43 5', 'zapB'],
  ['M-6 -7 L-10 -13 L-7 -15 L-14 -23', '', 'zapB'],
  ['M10 -2 L21 -4 L18 -8 L32 -6 L29 -10 L52 -9', 'M32 -6 L40 -1 L48 -2', 'zapAB'],
  ['M-7 6 L-12 11 L-9 13 L-16 21', '', 'zapA'],
  ['M-5 -9 L-9 -13 L-6 -15 L-14 -18 L-11 -21 L-24 -24', 'M-14 -18 L-21 -14 L-28 -16', 'zapC'],
  ['M-2 -11 L-4 -17 L-1 -19 L-5 -25', '', 'zapC'],
];

function Bolts() {
  return (
    <>
      <span class="bolts" aria-hidden="true">
        <svg viewBox="-60 -30 120 60">
          {BOLTS.map(([p, branch, k], i) => {
            const d = branch ? `${p} ${branch}` : p;
            return (
              <g key={i} style={{ '--k': k }}>
                <path class="glow" d={d} />
                <path class="core" d={d} />
              </g>
            );
          })}
        </svg>
      </span>
      <span class="zap-glow" aria-hidden="true" />
    </>
  );
}

// ---------- 22: black hole ----------

function BlackHole() {
  return (
    <span class="bh" aria-hidden="true">
      <i class="bh-disk" />
      <i class="bh-hole" />
      <i class="bh-ring" />
      <i class="bh-front" />
    </span>
  );
}

// ---------- 24: galaxy ----------

/** A logarithmic spiral arm, r = a·e^(bθ), out to `max`. */
function spiral(offset: number, shift = 0, a = 8, b = 0.27, max = 118): string {
  const pts: string[] = [];
  for (let t = 0; ; t += 0.12) {
    const r = a * Math.exp(b * t);
    if (r > max) break;
    const th = t + offset + shift;
    pts.push(`${(r * Math.cos(th)).toFixed(1)} ${(r * Math.sin(th)).toFixed(1)}`);
  }
  return 'M' + pts.join(' L');
}

/** Two arms, each a soft haze, a band, a bright line and a dark dust lane just inside it (James: "make it
 *  look like the rotating galactic disk that it is"). Worked out once. */
const ARMS = [0, Math.PI].map((o) => ({ arm: spiral(o), dust: spiral(o, -0.32, 8, 0.27, 112) }));

/** Stars along the arms, a few scattered, some twinkling. */
const GALAXY_STARS = Array.from({ length: 70 }, (_, i) => {
  const onArm = i < 52;
  const t = between([0.6, 10], rand(i, 21));
  const r = onArm ? 8 * Math.exp(0.27 * t) * between([0.85, 1.15], rand(i, 22)) : between([14, 118], rand(i, 23));
  const th = onArm ? t + (i % 2) * Math.PI + (rand(i, 24) - 0.5) * 0.5 : rand(i, 25) * Math.PI * 2;
  const twinkle = rand(i, 27) < 0.35;
  return {
    cx: +(r * Math.cos(th)).toFixed(1),
    cy: +(r * Math.sin(th)).toFixed(1),
    r: +between([0.7, 2.1], rand(i, 26) ** 2).toFixed(2),
    style: twinkle ? { '--tw': `${between([1.2, 2.6], rand(i, 28)).toFixed(1)}s`, '--twd': `-${(rand(i, 29) * 2).toFixed(1)}s` } : undefined,
  };
}).filter((s) => Math.hypot(s.cx, s.cy) <= 120);

function Galaxy() {
  return (
    <>
      <span class="galaxy" aria-hidden="true">
        <svg viewBox="-125 -125 250 250">
          <defs>
            <radialGradient id="galaxy-arm" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="120">
              <stop offset="0" stop-color="#fffbeb" />
              <stop offset="0.25" stop-color="#fde68a" />
              <stop offset="0.55" stop-color="#bae6fd" />
              <stop offset="0.85" stop-color="#a78bfa" />
              <stop offset="1" stop-color="#a78bfa" stop-opacity="0" />
            </radialGradient>
          </defs>
          {ARMS.map(({ arm, dust }, i) => (
            <g key={i}>
              <path class="arm-haze" d={arm} />
              <path class="arm" d={arm} />
              <path class="arm-line" d={arm} />
              <path class="dust" d={dust} />
            </g>
          ))}
          {GALAXY_STARS.map((s, i) => (
            <circle key={i} class={s.style ? 'gstar tw' : 'gstar'} cx={s.cx} cy={s.cy} r={s.r} style={s.style} />
          ))}
        </svg>
      </span>
      <span class="bulge" aria-hidden="true" />
    </>
  );
}

/** Behind the whole bar (in the streak bar only): the purple pulse from 20 and the space gas at 24. */
export function Sky({ heat }: { heat: number }) {
  if (heat < BOLTS_FROM) return null;
  return (
    <span class={`sky heat-${heat}`} aria-hidden="true">
      {heat >= GALAXY_FROM && (
        <span class="aurora">
          <i class="a1" />
          <i class="a2" />
          <i class="a3" />
        </span>
      )}
      <span class="zap-wash" />
    </span>
  );
}

export function Sparks({ heat }: { heat: number }) {
  const set = SPARKS[heat];
  if (!set) return null;
  return (
    <>
      {heat >= GALAXY_FROM && <Galaxy />}
      {heat >= NOVA_FROM && (
        <span class="nova" aria-hidden="true">
          <i class="nova-haze" />
          <i class="nova-rays" />
          <i class="nova-ring" />
          <i class="nova-ring late" />
          <i class="nova-core" />
        </span>
      )}
      {heat >= HOLE_FROM && <BlackHole />}
      {heat >= STARS_FROM && <Burst />}
      {heat >= BOLTS_FROM && <Bolts />}
      <span class={`sparks ${set.kind}`} aria-hidden="true">
        {Array.from({ length: set.count }, (_, i) => (
          <i key={i} style={sparkVars(set, i)} />
        ))}
      </span>
    </>
  );
}
