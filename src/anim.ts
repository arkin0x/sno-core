/**
 * anim.ts: an object's perpetual motion on the reader's clock (DECK-0003
 * §1.14 `anim`, cyberspace #107, merged 2026-11-14).
 *
 * `anim` is an optional payload field: a list of motions, each one JSON
 * array, a word and then integers (and an axis letter). Every motion ends in
 * the same three integers, `c` cycles every `b` seconds with a phase offset
 * of `φ` whole degrees, so its phase at Unix time t (seconds, as the reader's
 * clock reads it; animClock.ts has the correction rules) is
 *
 *   u = frac(c × t / b + φ / 360)
 *
 * and its pose is a pure function of u. The motions compose in the order
 * written, the first innermost, about the object's own origin, in its own
 * model frame as DECK-0003 §2 defines it (Y up, +Z toward the viewer: the
 * published, version 2 frame), in ticks. That is NOT this package's
 * in-memory frame, which keeps cyberspace axes (Z negated from the wire); it
 * IS the render frame times 120 (shards.ts toRender), so a motion's matrix
 * sits directly above a mesh drawn in the render frame.
 *
 * THE MOTION TABLE (MOTIONS below) is the only place a motion is defined:
 * its word, how its parameters are read, and its pose at a phase. The words
 * and shapes are DECK-0003 §1.14's. Friendly names (SPIN, ELEVATOR) live only
 * in an editor (animEdit.ts), never in the data.
 *
 * Reader rules kept here (§1.9 rule 17, §1.14): only the first four entries
 * are read; an entry that is malformed, has an unknown word, has an integer
 * out of its range, or is faster than two cycles a second is ignored (held
 * still) and the rest still apply; the payload is never rejected for `anim`.
 * A writer writes c/b in lowest terms, a positive c for a swing or a slide,
 * and a path's weights with no common factor (writeMotion, withAnim).
 *
 * Where the field lives. Like `constrain`, `anim` rides in the model's
 * `extra` (fromPayload carries it there, toPayload writes it back), so a
 * model from any version of this package keeps it through an edit, and a
 * client that already reads it from `extra` keeps working. `animOf` reads a
 * top-level `anim` first, then `extra.anim`; `withAnim` writes `extra.anim`.
 * This is ONOSENDAI's lib/anim.ts (ONOSENDAI #735), moved here so both
 * clients read one copy.
 *
 * FACING A PATH (§1.14 "Facing a path", cyberspace #140, merged
 * 2026-12-10; ONOSENDAI #1225). A `["face", "path"]` or `["face", "upright"]`
 * entry written right after a `path` turns the object to face the way it
 * travels along that path: its front, the §2 frame's -Z, along each leg, its
 * top toward +Y. "path" tilts with the leg (on a leg within about eight
 * degrees of straight up or down, the top turns toward +Z); "upright" turns
 * about the object's own +Y only and keeps its heading on a leg straight up
 * or down. A rest keeps the heading it arrived with, and a path run backward
 * (c < 0) faces the way it actually goes. Each corner turns over
 * min(¼ s, half the leg before, half the leg after) on each side of its
 * waypoint (PATH_TURN_SECONDS), eased, as a pure function of the phase, so
 * every reader whose clock agrees turns it alike. A corner between two
 * exactly opposite legs (a two-point path's) is a tie for the shorter way,
 * decided on whole ticks: it turns left as the object travels, about its top.
 * The entry is not a motion: it is read onto the path before it
 * (Motion.face), ignored anywhere else, and costs one of the four entries. A
 * reader that does not know it (this package before 0.1.35) ignores it as an
 * unknown word and still plays the path, unturned; an object without it
 * plays exactly as before.
 */

import { TICK_REACH, type ShardModel } from './shards.js'

/** The payload field. */
export const ANIM_FIELD = 'anim'
/** Motions read per object; entries past this are ignored (§1.14). */
export const MAX_MOTIONS = 4
/**
 * Fastest rate a motion may have, cycles a second: |c| ≤ 2 b. A faster entry
 * is ignored (a strobe, DECK-0003 §1.14).
 */
export const MAX_PER_SECOND = 2
/** Largest `b`, seconds: a year of 365 days (§1.14). */
export const MAX_SECONDS = 31_536_000
/** Largest distance in ticks: the position bound of §1.8 (TICK_REACH, 491520). */
export const REACH = TICK_REACH
/** Largest path leg weight. */
export const MAX_WEIGHT = 1_000
/** Waypoints a `path` may have (§1.14). */
export const PATH_MIN = 2
export const PATH_MAX = 32
/** A model unit in ticks (sno-core TICKS_PER_UNIT). */
const TICKS = 120
/** The facing entry's word: `["face", mode]` right after a `path` (§1.14, Facing a path). */
export const FACE_WORD = 'face'
/** How a path's object faces its travel: tilting with each leg, or turning about its own +Y alone. The names §1.18 gives an avatar's ways of turning. */
export type PathFace = 'path' | 'upright'
export const PATH_FACES: readonly PathFace[] = ['path', 'upright']
/** How long a facing path takes to turn through a corner, seconds, centred on the waypoint (less beside a shorter leg). */
export const PATH_TURN_SECONDS = 0.5

export type Axis = 'x' | 'y' | 'z'
const AXES: readonly Axis[] = ['x', 'y', 'z']
const AXIS_INDEX: Readonly<Record<Axis, 0 | 1 | 2>> = { x: 0, y: 1, z: 2 }

/** The shared rate and phase of every motion. */
export interface Rate {
  /** Cycles every `b` seconds; negative runs the cycle backward. */
  c: number
  /** Seconds, at least 1. */
  b: number
  /** Phase offset, whole degrees 0..359. */
  phi: number
}

/** One motion as read: its word, its rate, and its own parameters (numbers only, so a pose allocates nothing). */
export interface Motion extends Rate {
  word: string
  /** Axis index 0..2, for the motions that have one; -1 otherwise. */
  axis: number
  /** The motion's own integers, in the order written after the axis (reach, radius, travel, dwell...). */
  p: number[]
  /** A path's waypoints, four integers each [x, y, z, w]; empty otherwise. */
  pts: number[]
  /** A path's facing, from a `face` entry right after it; absent (the path moves without turning) otherwise. */
  face?: PathFace
}

/**
 * Where a motion moves a point, in the model frame: a turn of `angle`
 * radians about axis `axis` (right-handed; -1 for no turn), or, when `full`,
 * the turn `r` (a 3x3, row-major: a facing path's), then a translation `t`
 * in ticks. Written in place. `full` and `r` are optional, so a pose made by
 * hand as `{ axis, angle, t }` still composes: a facing path adds them the
 * first time it turns the pose, and any other motion clears `full`.
 */
export interface MotionPose {
  axis: number
  angle: number
  t: [number, number, number]
  /** Whether `r` is the turn (and `axis`/`angle` are not). */
  full?: boolean
  /** The turn when `full`: a row-major 3x3. */
  r?: number[]
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v)
const isAxis = (v: unknown): v is Axis => typeof v === 'string' && (AXES as readonly string[]).includes(v)

/** The rate from the last three numbers of an entry, or null: c nonzero, b 1..31,536,000 seconds, |c| ≤ 2 b, φ 0..359. */
function readRate(c: unknown, b: unknown, phi: unknown): Rate | null {
  if (!isInt(c) || !isInt(b) || !isInt(phi)) return null
  if (c === 0 || b < 1 || b > MAX_SECONDS || Math.abs(c) > MAX_PER_SECOND * b || phi < 0 || phi > 359) return null
  return { c, b, phi }
}

/** `ease(x) = 3x² − 2x³` (§1.14). */
export function smoothstep(x: number): number {
  const k = x <= 0 ? 0 : x >= 1 ? 1 : x
  return k * k * (3 - 2 * k)
}

const TAU = 2 * Math.PI

/** A motion's definition: how an entry is read, and its pose at a phase. */
interface MotionDef {
  /** The entry after its word, read into a motion, or null when malformed. */
  read(rest: readonly unknown[]): Omit<Motion, 'word'> | null
  /** The pose at phase `u` (0..1), written into `out`. */
  pose(m: Motion, u: number, out: MotionPose): void
}

/** The common shape `[word, axis, ...ints, c, b, φ]`, with `n` integers between, each checked by `ok`. */
function axisShape(n: number, ok: (p: number[]) => boolean): MotionDef['read'] {
  return (rest) => {
    if (rest.length !== 1 + n + 3 || !isAxis(rest[0])) return null
    const p = rest.slice(1, 1 + n)
    if (!p.every(isInt) || !ok(p as number[])) return null
    const rate = readRate(rest[1 + n], rest[2 + n], rest[3 + n])
    return rate ? { ...rate, axis: AXIS_INDEX[rest[0]], p: p as number[], pts: [] } : null
  }
}

function still(out: MotionPose): void {
  out.axis = -1; out.angle = 0; out.t[0] = 0; out.t[1] = 0; out.t[2] = 0
  // Only a pose a facing path has turned carries `full`, so a plain motion's pose is shaped as it always was.
  if (out.full) out.full = false
}

/**
 * THE MOTION TABLE. Word -> parameters -> pose. The only place a motion is
 * defined (see the header).
 */
export const MOTIONS: Readonly<Record<string, MotionDef>> = {
  /** `["turn", axis, c, b, φ]`: 360 degrees a cycle about the axis through the origin. */
  turn: {
    read: axisShape(0, () => true),
    pose: (m, u, out) => { still(out); out.axis = m.axis; out.angle = TAU * u },
  },
  /** `["swing", axis, reach, c, b, φ]`: back and forth, angle = reach × sin(2πu), reach 1..180 degrees. */
  swing: {
    read: axisShape(1, ([reach]) => reach >= 1 && reach <= 180),
    pose: (m, u, out) => { still(out); out.axis = m.axis; out.angle = (m.p[0] * Math.PI / 180) * Math.sin(TAU * u) },
  },
  /** `["slide", axis, reach, c, b, φ]`: along the axis, offset = reach × sin(2πu), reach 1..REACH ticks. */
  slide: {
    read: axisShape(1, ([reach]) => reach >= 1 && reach <= REACH),
    pose: (m, u, out) => { still(out); out.t[m.axis] = m.p[0] * Math.sin(TAU * u) },
  },
  /**
   * `["orbit", axis, radius, c, b, φ]`: the origin goes round a circle of
   * `radius` ticks (1..REACH) about the axis, without turning. At u = 0 it
   * sits at `radius` along the next axis (x->y, y->z, z->x), and it goes
   * round the way a turn does (right-handed).
   */
  orbit: {
    read: axisShape(1, ([radius]) => radius >= 1 && radius <= REACH),
    pose: (m, u, out) => {
      still(out)
      const a = m.axis, e1 = (a + 1) % 3, e2 = (a + 2) % 3
      // A right-handed turn about `a` by θ takes e1 to cos θ e1 + sin θ e2.
      const th = TAU * u
      out.t[e1] = m.p[0] * Math.cos(th)
      out.t[e2] = m.p[0] * Math.sin(th)
    },
  },
  /**
   * `["lift", axis, travel, dwell, c, b, φ]`: rests at the origin, travels
   * `travel` ticks (signed, nonzero, within REACH) eased, rests, comes back;
   * `dwell` is the share of the cycle resting at EACH stop, whole percent 0..49.
   */
  lift: {
    read: axisShape(2, ([travel, dwell]) => travel !== 0 && Math.abs(travel) <= REACH && dwell >= 0 && dwell <= 49),
    pose: (m, u, out) => {
      still(out)
      const d = m.p[1] / 100
      let s: number
      if (u < d) s = 0
      else if (u < 0.5) s = smoothstep((u - d) / (0.5 - d))
      else if (u < 0.5 + d) s = 1
      else s = 1 - smoothstep((u - 0.5 - d) / (0.5 - d))
      out.t[m.axis] = m.p[0] * s
    },
  },
  /**
   * `["path", c, b, φ, [x, y, z, w], ...]`: the origin travels a closed loop
   * of 2 to 32 waypoints in ticks (each within REACH), linearly. Leg i runs
   * from the waypoint before it to waypoint i and takes w_i / Σw of the cycle
   * (w 1..1000), so at u = 0 the origin is at the last waypoint. With a
   * `face` (Motion.face) it also turns to face its travel (faceAt).
   */
  path: {
    read: (rest) => {
      if (rest.length < 3 + PATH_MIN || rest.length > 3 + PATH_MAX) return null
      const rate = readRate(rest[0], rest[1], rest[2])
      if (!rate) return null
      const pts: number[] = []
      for (const w of rest.slice(3)) {
        if (!Array.isArray(w) || w.length !== 4 || !w.every(isInt)) return null
        if (Math.abs(w[0]) > REACH || Math.abs(w[1]) > REACH || Math.abs(w[2]) > REACH || w[3] < 1 || w[3] > MAX_WEIGHT) return null
        pts.push(w[0], w[1], w[2], w[3])
      }
      return { ...rate, axis: -1, p: [], pts }
    },
    pose: (m, u, out) => {
      still(out)
      const n = m.pts.length / 4
      let total = 0
      for (let i = 0; i < n; i++) total += m.pts[i * 4 + 3]
      let at = u * total
      for (let i = 0; i < n; i++) {
        const w = m.pts[i * 4 + 3]
        if (at < w || i === n - 1) {
          const f = Math.min(1, Math.max(0, at / w))
          const from = ((i + n - 1) % n) * 4, to = i * 4
          for (let k = 0; k < 3; k++) out.t[k] = m.pts[from + k] + (m.pts[to + k] - m.pts[from + k]) * f
          if (m.face) faceAt(m, i, at, out)
          return
        }
        at -= w
      }
    },
  },
}

// ---- facing a path ---------------------------------------------------------

/**
 * A facing path's turns, worked out once per motion object: each leg's
 * heading as a quaternion [x, y, z, w] (a leg with none, a rest or, upright,
 * a climb, takes the heading before it in the direction of travel), each
 * corner's half width in the path's weight units, and whether each corner is
 * a half turn (its two legs exactly opposite), which turns left as it
 * travels. `none` when no leg goes anywhere it can face. Cached per Motion:
 * an editor that changes a motion makes a new object (animEdit copies), so a
 * motion is never changed in place after its first pose.
 */
interface Facing { q: Float64Array; half: Float64Array; flip: Uint8Array; back: boolean; none: boolean }
const facings = new WeakMap<Motion, Facing>()

/** Below this share of a leg's length across +Y, an upright leg counts as straight up or down (§1.14). */
const LEVEL_SHARE = 1e-3
/** A "path" leg whose unit direction's y part is larger than this turns its top toward +Z (§1.14, as §1.18's avatar). */
const STEEP = 0.99

/** The quaternion of a row-major 3x3 turn, into q at `o`. */
function quatOf(r0: number, r1: number, r2: number, r3: number, r4: number, r5: number, r6: number, r7: number, r8: number, q: Float64Array, o: number): void {
  const tr = r0 + r4 + r8
  let x: number, y: number, z: number, w: number
  if (tr > 0) { const s = 2 * Math.sqrt(tr + 1); w = s / 4; x = (r7 - r5) / s; y = (r2 - r6) / s; z = (r3 - r1) / s }
  else if (r0 > r4 && r0 > r8) { const s = 2 * Math.sqrt(1 + r0 - r4 - r8); w = (r7 - r5) / s; x = s / 4; y = (r1 + r3) / s; z = (r2 + r6) / s }
  else if (r4 > r8) { const s = 2 * Math.sqrt(1 + r4 - r0 - r8); w = (r2 - r6) / s; x = (r1 + r3) / s; y = s / 4; z = (r5 + r7) / s }
  else { const s = 2 * Math.sqrt(1 + r8 - r0 - r4); w = (r3 - r1) / s; x = (r2 + r6) / s; y = (r5 + r7) / s; z = s / 4 }
  q[o] = x; q[o + 1] = y; q[o + 2] = z; q[o + 3] = w
}

/**
 * A leg's heading, travelling along (dx, dy, dz) in the §2 frame, into q at
 * `o`; false when it has none (a rest, or upright and straight up or down).
 * "path" takes -Z to the leg's direction f, +X to f × +Y made unit and +Y to
 * (f × +Y) × f, with +Z in place of +Y on a leg steeper than STEEP. "upright"
 * turns about +Y alone by atan2(-x, -z).
 */
function legHeading(dx: number, dy: number, dz: number, face: PathFace, q: Float64Array, o: number): boolean {
  const len = Math.hypot(dx, dy, dz)
  if (len === 0) return false
  if (face === 'upright') {
    if (Math.hypot(dx, dz) <= len * LEVEL_SHARE) return false
    // A turn of θ about +Y takes -Z to (-sin θ, 0, -cos θ).
    const th = Math.atan2(-dx, -dz)
    q[o] = 0; q[o + 1] = Math.sin(th / 2); q[o + 2] = 0; q[o + 3] = Math.cos(th / 2)
    return true
  }
  const fx = dx / len, fy = dy / len, fz = dz / len
  const steep = Math.abs(fy) > STEEP
  const hx = 0, hy = steep ? 0 : 1, hz = steep ? 1 : 0
  // Right r = f × h, up u = r × f; the columns are r, u and -f (where model X, Y and Z go).
  let rx = fy * hz - fz * hy, ry = fz * hx - fx * hz, rz = fx * hy - fy * hx
  const rn = Math.hypot(rx, ry, rz)
  rx /= rn; ry /= rn; rz /= rn
  const ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx
  quatOf(rx, ux, -fx, ry, uy, -fy, rz, uz, -fz, q, o)
  return true
}

function facingOf(m: Motion): Facing {
  const held = facings.get(m)
  if (held) return held
  const n = m.pts.length / 4
  const face: PathFace = m.face ?? 'path'
  const back = m.c < 0
  const q = new Float64Array(n * 4)
  // Each leg's direction of travel in whole ticks, kept exact for the half-turn test below.
  const dir = new Array<number>(n * 3)
  const has = new Array<boolean>(n)
  // Run backward, the object travels each leg from its end to its start.
  const s = back ? -1 : 1
  for (let i = 0; i < n; i++) {
    const from = ((i + n - 1) % n) * 4, to = i * 4
    for (let k = 0; k < 3; k++) dir[i * 3 + k] = s * (m.pts[to + k] - m.pts[from + k])
    has[i] = legHeading(dir[i * 3], dir[i * 3 + 1], dir[i * 3 + 2], face, q, i * 4)
  }
  const none = !has.some(Boolean)
  if (!none) {
    // A leg with no heading takes the nearest one before it in the order of travel, round the loop (its direction too).
    const src = has.map((h, i) => (h ? i : -1))
    for (let i = 0; i < n; i++) {
      if (has[i]) continue
      for (let k = 1; k < n; k++) {
        const j = back ? (i + k) % n : (i - k + n) % n
        if (has[j]) { for (let e = 0; e < 4; e++) q[i * 4 + e] = q[j * 4 + e]; src[i] = j; break }
      }
    }
    const own = dir.slice()
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) dir[i * 3 + k] = own[src[i] * 3 + k]
  }
  // A half turn: the legs either side of corner i exactly opposite (upright: their parts across +Y),
  // decided on whole ticks (every product stays under 2^53), so no rounding picks the way round.
  const flip = new Uint8Array(n)
  for (let i = 0; i < n && !none; i++) {
    const a = ((i + n - 1) % n) * 3, b = i * 3
    const ax = dir[a], ay = face === 'upright' ? 0 : dir[a + 1], az = dir[a + 2]
    const bx = dir[b], by = face === 'upright' ? 0 : dir[b + 1], bz = dir[b + 2]
    const parallel = ay * bz - az * by === 0 && az * bx - ax * bz === 0 && ax * by - ay * bx === 0
    flip[i] = parallel && ax * bx + ay * by + az * bz < 0 ? 1 : 0
  }
  // Corner i is where leg i starts. It turns over min(a quarter second, half the leg before, half
  // the leg after) on each side, the same on both sides; in weight units, a leg of w takes
  // w / Σw × b / |c| seconds.
  let total = 0
  for (let i = 0; i < n; i++) total += m.pts[i * 4 + 3]
  const halfTurn = (PATH_TURN_SECONDS / 2) / (m.b / Math.abs(m.c)) * total
  const half = new Float64Array(n)
  for (let i = 0; i < n; i++) half[i] = Math.min(halfTurn, m.pts[((i + n - 1) % n) * 4 + 3] / 2, m.pts[i * 4 + 3] / 2)
  const f = { q, half, flip, back, none }
  facings.set(m, f)
  return f
}

/** A unit quaternion (made unit) into out.r as a row-major 3x3, and the pose marked turned. */
function writeQuat(x: number, y: number, z: number, w: number, out: MotionPose): void {
  const nq = Math.hypot(x, y, z, w)
  x /= nq; y /= nq; z /= nq; w /= nq
  const r = out.r ?? (out.r = [1, 0, 0, 0, 1, 0, 0, 0, 1])
  r[0] = 1 - 2 * (y * y + z * z); r[1] = 2 * (x * y - z * w); r[2] = 2 * (x * z + y * w)
  r[3] = 2 * (x * y + z * w); r[4] = 1 - 2 * (x * x + z * z); r[5] = 2 * (y * z - x * w)
  r[6] = 2 * (x * z - y * w); r[7] = 2 * (y * z + x * w); r[8] = 1 - 2 * (x * x + y * y)
  out.full = true
}

/**
 * A half turn to the left from the heading at `ao`, by k of it, into out.r:
 * about that heading's own top (its +Y as turned), a positive turn of π·k,
 * so the front (-Z) swings toward the object's left (-X), counter-clockwise
 * seen from above. At k = 1 it is the heading of the exactly opposite leg.
 */
function halfTurnInto(q: Float64Array, ao: number, k: number, out: MotionPose): void {
  const ax = q[ao], ay = q[ao + 1], az = q[ao + 2], aw = q[ao + 3]
  // The heading's top: +Y turned by it.
  const ux = 2 * (ax * ay - az * aw), uy = 1 - 2 * (ax * ax + az * az), uz = 2 * (ay * az + ax * aw)
  const s = Math.sin((Math.PI * k) / 2), c = Math.cos((Math.PI * k) / 2)
  const rx = ux * s, ry = uy * s, rz = uz * s, rw = c
  // r ⊗ a: the turn about the top, after the heading.
  writeQuat(rw * ax + rx * aw + ry * az - rz * ay, rw * ay - rx * az + ry * aw + rz * ax, rw * az + rx * ay - ry * ax + rz * aw, rw * aw - rx * ax - ry * ay - rz * az, out)
}

/** The spherical blend from the heading at `ao` to the one at `bo` by k, the shorter way, into out.r. */
function slerpInto(q: Float64Array, ao: number, bo: number, k: number, out: MotionPose): void {
  let bx = q[bo], by = q[bo + 1], bz = q[bo + 2], bw = q[bo + 3]
  const ax = q[ao], ay = q[ao + 1], az = q[ao + 2], aw = q[ao + 3]
  let d = ax * bx + ay * by + az * bz + aw * bw
  if (d < 0) { d = -d; bx = -bx; by = -by; bz = -bz; bw = -bw }
  let wa = 1 - k, wb = k
  if (d < 0.9995) {
    const th = Math.acos(Math.min(1, d)), s = Math.sin(th)
    wa = Math.sin((1 - k) * th) / s; wb = Math.sin(k * th) / s
  }
  writeQuat(wa * ax + wb * bx, wa * ay + wb * by, wa * az + wb * bz, wa * aw + wb * bw, out)
}

/**
 * Corner `c`'s turn, from the heading at `ao` to the one at `bo`, by k: the
 * shorter way, but a half turn turns left as the object travels, from the
 * heading it arrives with (run backward, it arrives on the leg after).
 */
function cornerInto(f: Facing, c: number, ao: number, bo: number, k: number, out: MotionPose): void {
  if (f.flip[c]) { if (f.back) halfTurnInto(f.q, bo, 1 - k, out); else halfTurnInto(f.q, ao, k, out) }
  else slerpInto(f.q, ao, bo, k, out)
}

/** A facing path's turn on leg i, `at` weight units into it, into `out` (its translation already written). */
function faceAt(m: Motion, i: number, at: number, out: MotionPose): void {
  const f = facingOf(m)
  if (f.none) return
  const n = m.pts.length / 4
  const w = m.pts[i * 4 + 3]
  const hs = f.half[i], he = f.half[(i + 1) % n]
  if (at < hs) cornerInto(f, i, ((i + n - 1) % n) * 4, i * 4, smoothstep((at + hs) / (2 * hs)), out)
  else if (w - at < he) cornerInto(f, (i + 1) % n, i * 4, ((i + 1) % n) * 4, smoothstep((at - (w - he)) / (2 * he)), out)
  else slerpInto(f.q, i * 4, i * 4, 0, out)
}

/** Whether a word names a motion this reader knows. */
export function knownMotion(word: string): boolean {
  return Object.prototype.hasOwnProperty.call(MOTIONS, word)
}

/** One entry read, or null: malformed, or a word this reader does not know. */
export function readMotion(raw: unknown): Motion | null {
  if (!Array.isArray(raw) || typeof raw[0] !== 'string' || !knownMotion(raw[0])) return null
  const read = MOTIONS[raw[0]].read(raw.slice(1))
  return read ? { ...read, word: raw[0] } : null
}

/**
 * The facing an entry names, when it is exactly `["face", "path"]` or
 * `["face", "upright"]`; null otherwise (§1.14 rule 4: the names are exact).
 * Not face.ts readFace, which reads an avatar's §1.18 `face` field.
 */
export function readPathFace(raw: unknown): PathFace | null {
  if (!Array.isArray(raw) || raw.length !== 2 || raw[0] !== FACE_WORD) return null
  return (PATH_FACES as readonly unknown[]).includes(raw[1]) ? (raw[1] as PathFace) : null
}

/**
 * A payload's `anim`, as a reader keeps it: the first four entries, each
 * read or ignored (§1.14), with a `face` entry read onto the path right
 * before it, and ignored anywhere else: first, after a motion that is not a
 * path, after an ignored entry, after another `face`. A `face` entry counts
 * as one of the four. Never throws.
 */
export function readAnim(raw: unknown): Motion[] {
  if (!Array.isArray(raw)) return []
  const out: Motion[] = []
  let before: Motion | null = null
  for (const entry of raw.slice(0, MAX_MOTIONS)) {
    const face = readPathFace(entry)
    if (face) {
      if (before && before.word === 'path') before.face = face
      before = null
      continue
    }
    const m = readMotion(entry)
    if (m) out.push(m)
    before = m
  }
  return out
}

/** How many entries a list of motions takes when written: one each, and one more for each facing path. */
export function entryCount(list: readonly Pick<Motion, 'word' | 'face'>[]): number {
  let n = list.length
  for (const m of list) if (m.word === 'path' && m.face) n++
  return n
}

/** The raw field, top level first, then `extra` (as the clients read `constrain`). */
function rawAnim(s: Pick<ShardModel, 'extra'>): unknown {
  const top = (s as { anim?: unknown }).anim
  return top !== undefined ? top : s.extra?.[ANIM_FIELD]
}

const NONE: readonly Motion[] = Object.freeze([])
const parsed = new WeakMap<object, readonly Motion[]>()

/** A model's motions, read once per model object. */
export function animOf(s: Pick<ShardModel, 'extra'>): readonly Motion[] {
  const held = parsed.get(s)
  if (held) return held
  const raw = rawAnim(s)
  const list = raw === undefined ? NONE : readAnim(raw)
  parsed.set(s, list.length ? list : NONE)
  return list.length ? list : NONE
}

/** Whether a model moves at all (any motion it can read). */
export function hasAnim(s: Pick<ShardModel, 'extra'>): boolean {
  return animOf(s).length > 0
}

/**
 * u = frac(c × t / b + φ / 360), in [0, 1), t in Unix seconds. t's whole part
 * is reduced modulo b first, with exact integer arithmetic, so the phase
 * keeps its precision at any time (about 1.8 billion seconds today).
 */
export function phaseAt(r: Rate, t: number): number {
  const whole = Math.floor(t)
  const frac = t - whole
  const b = r.b
  // b ≤ 31,536,000, so (c mod b)(whole mod b) stays under 10^15: exact in a double.
  const wm = ((whole % b) + b) % b
  const cm = ((r.c % b) + b) % b
  let v = ((cm * wm) % b) / b + (r.c * frac) / b + r.phi / 360
  v -= Math.floor(v)
  return v >= 1 ? 0 : v
}

/** A motion's pose at phase u, written into `out`. */
export function motionPose(m: Motion, u: number, out: MotionPose): MotionPose {
  // A motion made by hand with a word the table does not hold is held still, as a reader holds one.
  if (knownMotion(m.word)) MOTIONS[m.word].pose(m, u, out)
  else still(out)
  return out
}

export function newPose(): MotionPose {
  return { axis: -1, angle: 0, t: [0, 0, 0] }
}

/**
 * Compose motion poses, in order, into a 4x4 in the RENDER frame (three's
 * column-major elements, model units): every motion is applied in the
 * DECK-0003 §2 model frame, in ticks, first innermost. That frame is the
 * render frame times 120, so the result sits directly above a mesh drawn
 * there. `out` is written in place.
 *
 * It is the object's own motion, applied before anything poses the object.
 * A client that draws a mesh already turned by a §1.7 pose (flatten(s, pose))
 * puts G · A · Gᵀ above it, G the pose's turn, as ONOSENDAI's
 * scene/animMotion.ts does, so the motion still comes first and the pose
 * after (§1.14, Parts).
 */
export function composeRender(poses: readonly MotionPose[], count: number, out: Float64Array | number[]): void {
  // A 3x3 linear part L (row-major, model frame) and translation T (ticks): p -> L p + T.
  let l0 = 1, l1 = 0, l2 = 0, l3 = 0, l4 = 1, l5 = 0, l6 = 0, l7 = 0, l8 = 1
  let t0 = 0, t1 = 0, t2 = 0
  for (let i = 0; i < count; i++) {
    const q = poses[i]
    // Apply the turn R to both (L, T): L <- R L, T <- R T.
    const full = q.full === true && q.r !== undefined
    if (full || (q.axis >= 0 && q.angle !== 0)) {
      // Right-handed rotation about the axis, row-major r0..r8; or a facing path's whole turn.
      let r0 = 1, r1 = 0, r2 = 0, r3 = 0, r4 = 1, r5 = 0, r6 = 0, r7 = 0, r8 = 1
      if (full) { const r = q.r as number[]; r0 = r[0]; r1 = r[1]; r2 = r[2]; r3 = r[3]; r4 = r[4]; r5 = r[5]; r6 = r[6]; r7 = r[7]; r8 = r[8] }
      else {
        const c = Math.cos(q.angle), s = Math.sin(q.angle)
        if (q.axis === 0) { r4 = c; r5 = -s; r7 = s; r8 = c }
        else if (q.axis === 1) { r0 = c; r2 = s; r6 = -s; r8 = c }
        else { r0 = c; r1 = -s; r3 = s; r4 = c }
      }
      const n0 = r0 * l0 + r1 * l3 + r2 * l6, n1 = r0 * l1 + r1 * l4 + r2 * l7, n2 = r0 * l2 + r1 * l5 + r2 * l8
      const n3 = r3 * l0 + r4 * l3 + r5 * l6, n4 = r3 * l1 + r4 * l4 + r5 * l7, n5 = r3 * l2 + r4 * l5 + r5 * l8
      const n6 = r6 * l0 + r7 * l3 + r8 * l6, n7 = r6 * l1 + r7 * l4 + r8 * l7, n8 = r6 * l2 + r7 * l5 + r8 * l8
      l0 = n0; l1 = n1; l2 = n2; l3 = n3; l4 = n4; l5 = n5; l6 = n6; l7 = n7; l8 = n8
      const u0 = r0 * t0 + r1 * t1 + r2 * t2, u1 = r3 * t0 + r4 * t1 + r5 * t2, u2 = r6 * t0 + r7 * t1 + r8 * t2
      t0 = u0; t1 = u1; t2 = u2
    }
    t0 += q.t[0]; t1 += q.t[1]; t2 += q.t[2]
  }
  // Column-major; the translation from ticks to model units.
  out[0] = l0; out[1] = l3; out[2] = l6; out[3] = 0
  out[4] = l1; out[5] = l4; out[6] = l7; out[7] = 0
  out[8] = l2; out[9] = l5; out[10] = l8; out[11] = 0
  out[12] = t0 / TICKS; out[13] = t1 / TICKS; out[14] = t2 / TICKS; out[15] = 1
}

// ---- writing --------------------------------------------------------------

/** Greatest common divisor of two nonnegative integers. */
export function gcd(a: number, b: number): number {
  a = Math.abs(a); b = Math.abs(b)
  while (b) { const t = a % b; a = b; b = t }
  return a
}

/**
 * The canonical entry for a motion, as a writer writes it (§1.14): integers
 * only, nothing omitted, c and b in lowest terms, a positive c for a swing or
 * a slide (a negative c draws exactly what a positive c with the phase
 * (180 − φ) mod 360 draws), a path's leg weights with no common factor.
 */
export function writeMotion(m: Motion): unknown[] {
  const axis = m.axis >= 0 ? [AXES[m.axis]] : []
  const g = gcd(m.c, m.b) || 1
  let c = m.c / g
  const b = m.b / g
  let phi = m.phi
  if ((m.word === 'swing' || m.word === 'slide') && c < 0) { c = -c; phi = (((180 - phi) % 360) + 360) % 360 }
  if (m.word === 'path') {
    let gw = 0
    for (let i = 3; i < m.pts.length; i += 4) gw = gcd(gw, m.pts[i])
    gw ||= 1
    const pts: number[][] = []
    for (let i = 0; i < m.pts.length; i += 4) pts.push([m.pts[i], m.pts[i + 1], m.pts[i + 2], m.pts[i + 3] / gw])
    return [m.word, c, b, m.phi, ...pts]
  }
  return [m.word, ...axis, ...m.p, c, b, phi]
}

/** The entries a motion is written as: its own (writeMotion), and a facing path's `face` entry right after it. */
export function writeEntries(m: Motion): unknown[][] {
  const own = writeMotion(m)
  return m.word === 'path' && m.face ? [own, [FACE_WORD, m.face]] : [own]
}

/**
 * `s` with `anim` set to `raw`, read as a reader would and written back
 * canonically; an empty result removes the field. The same object when it
 * already says exactly that. Returns the motions kept too, so a caller can
 * say how many entries were ignored.
 */
export function withAnim<T extends ShardModel>(s: T, raw: unknown): { shard: T; kept: Motion[] } {
  const kept = readAnim(raw)
  const want = kept.length ? kept.flatMap(writeEntries) : undefined
  const extra = s.extra ?? {}
  const top = (s as { anim?: unknown }).anim
  if (top === undefined && JSON.stringify(extra[ANIM_FIELD]) === JSON.stringify(want) && (want !== undefined) === Object.prototype.hasOwnProperty.call(extra, ANIM_FIELD)) return { shard: s, kept }
  const { extra: _old, anim: _a, ...rest } = s as T & { anim?: unknown }
  const entries: Array<[string, unknown]> = Object.entries(extra).filter(([k]) => k !== ANIM_FIELD)
  if (want) entries.push([ANIM_FIELD, want])
  return { shard: (entries.length ? { ...rest, extra: Object.fromEntries(entries) } : rest) as unknown as T, kept }
}

/** A model's `anim` as text for an editor: its raw field as JSON, or empty. */
export function animText(s: Pick<ShardModel, 'extra'>): string {
  const raw = rawAnim(s)
  return raw === undefined ? '' : JSON.stringify(raw)
}
