/**
 * animFace.test.ts: a path that faces its travel (DECK-0003 §1.14 "Facing a
 * path", cyberspace #140; ONOSENDAI #1225, whose tests these follow). A
 * `["face", "path"]` or `["face", "upright"]` entry right after a `path`
 * turns the object's front (§2 -Z) along each leg; a path without it plays
 * exactly as before. Every pose row and every read case of the spec's
 * vectors is here.
 */
import { describe, expect, it } from 'vitest'
import {
  animOf, composeRender, entryCount, MAX_MOTIONS, motionPose, newPose, PATH_TURN_SECONDS, phaseAt, readAnim, readMotion, readPathFace, withAnim, writeEntries,
  type Motion, type MotionPose,
} from './anim.js'
import { addPreset, fullNote, LIMITS, listOf, moveMotion, rawOf, removeMotion, roomFor, setFace, setPoint, reverse, toggleAlign, toggleUpright } from './animEdit.js'
import { newShard, type ShardModel } from './shards.js'

type V = [number, number, number]

/** The render-frame matrix (column-major) for `anim` at phases `u`, one per motion read. */
function matrixAt(anim: unknown[], u: number[]): number[] {
  const motions = readAnim(anim)
  const poses = motions.map((x, i) => motionPose(x, u[i], newPose()))
  const out = new Array<number>(16)
  composeRender(poses, poses.length, out)
  return out
}
const point = (e: number[], p: V): V => [
  e[0] * p[0] + e[4] * p[1] + e[8] * p[2] + e[12],
  e[1] * p[0] + e[5] * p[1] + e[9] * p[2] + e[13],
  e[2] * p[0] + e[6] * p[1] + e[10] * p[2] + e[14],
]
const direction = (e: number[], d: V): V => {
  const v: V = [e[0] * d[0] + e[4] * d[1] + e[8] * d[2], e[1] * d[0] + e[5] * d[1] + e[9] * d[2], e[2] * d[0] + e[6] * d[1] + e[10] * d[2]]
  const n = Math.hypot(...v)
  return [v[0] / n, v[1] / n, v[2] / n]
}
const angle = (a: V, b: V): number => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])))
/** Where the object's front (§2 -Z) and top (+Y) point at phase u. */
function facing(anim: unknown[], u: number | number[]): { front: V; top: V } {
  const m = matrixAt(anim, Array.isArray(u) ? u : [u])
  return { front: direction(m, [0, 0, -1]), top: direction(m, [0, 1, 0]) }
}
const near = (v: readonly number[], want: readonly number[], digits = 6): void => {
  for (let k = 0; k < 3; k++) expect(v[k]).toBeCloseTo(want[k], digits)
}

// A square in the ground plane, four equal legs, a minute round: leg 0 runs from
// the last point to the first (+X), then +Z, -X, -Z.
const SQUARE = ['path', 1, 60, 0, [1200, 0, 0, 1], [1200, 0, 1200, 1], [0, 0, 1200, 1], [0, 0, 0, 1]]
const LEGS: V[] = [[1, 0, 0], [0, 0, 1], [-1, 0, 0], [0, 0, -1]]
const TURN = ['turn', 'y', 1, 6, 0]

describe('DECK-0003 §1.14 "Facing a path" vectors (cyberspace #140, sno-reference.py): the point at Unix times', () => {
  const T0 = 1_795_132_800
  const car = ['path', 1, 20, 0, [1920, 0, 0, 1], [1920, 0, -1920, 1], [0, 0, -1920, 1], [0, 0, 0, 1]]
  const reversedCar = ['path', -1, 20, 0, [1920, 0, 0, 1], [1920, 0, -1920, 1], [0, 0, -1920, 1], [0, 0, 0, 1]]
  const ramp = ['path', 1, 20, 0, [1920, 960, 0, 1], [0, 0, 0, 1]]
  const climb = ['path', 1, 20, 0, [1920, 0, 0, 1], [1920, 1920, 0, 1], [1920, 1920, 1920, 1], [0, 0, 0, 1]]
  const short = ['path', 1, 4, 0, [1200, 0, 0, 8], [1200, 0, -1200, 1], [0, 0, 0, 1]]
  const thereAndBack = ['path', 1, 60, 0, [600, 0, 0, 1], [0, 0, 0, 1]]
  const backAndThere = ['path', -1, 60, 0, [600, 0, 0, 1], [0, 0, 0, 1]]
  const slopeAndBack = ['path', 1, 60, 0, [600, 300, 0, 1], [0, 0, 0, 1]]
  const rows: Array<[unknown[], number, V, V]> = [
    [[car, ['face', 'path']], T0 + 2.5, [0, 0, -120], [1080, 0, 0]],
    [[car, ['face', 'path']], T0 + 7.5, [0, 0, -120], [1920, 0, -1080]],
    [[car, ['face', 'path']], T0 + 5, [0, 0, -120], [2004.852814, 0, -84.852814]],
    [[car], T0 + 2.5, [0, 0, -120], [960, 0, -120]],
    [[reversedCar, ['face', 'path']], T0 + 2.5, [0, 0, -120], [0, 0, -1080]],
    [[ramp, ['face', 'upright']], T0 + 5, [0, 0, -120], [1080, 480, 0]],
    [[ramp, ['face', 'path']], T0 + 5, [0, 0, -120], [1067.331263, 533.665631, 0]],
    [[climb, ['face', 'upright']], T0 + 7.5, [0, 0, -120], [2040, 960, 0]],
    [[climb, ['face', 'path']], T0 + 7.5, [0, 120, 0], [1920, 960, 120]],
    [[short, ['face', 'upright']], T0 + 3.125, [0, 0, -120], [1283.998934, 0, -42.75773]],
    [[thereAndBack, ['face', 'upright']], T0 + 30, [0, 0, -120], [600, 0, -120]],
    [[thereAndBack, ['face', 'upright']], T0, [0, 0, -120], [0, 0, 120]],
    [[thereAndBack, ['face', 'path']], T0 + 30, [0, 0, -120], [600, 0, -120]],
    [[backAndThere, ['face', 'upright']], T0 + 30, [0, 0, -120], [600, 0, -120]],
    [[slopeAndBack, ['face', 'path']], T0 + 30, [0, 0, -120], [600, 300, -120]],
  ]
  for (const [anim, t, p, want] of rows) {
    it(`${JSON.stringify(anim)} at T0 + ${t - T0}: ${JSON.stringify(p)} is drawn at ${JSON.stringify(want)}`, () => {
      const m = matrixAt(anim, readAnim(anim).map((x) => phaseAt(x, t)))
      const v = point(m, [p[0] / 120, p[1] / 120, p[2] / 120]).map((x) => x * 120)
      near(v, want, 5)
    })
  }
})

describe('the spec\'s read cases: which path a face entry is read onto, and when it is ignored', () => {
  const car = ['path', 1, 20, 0, [1920, 0, 0, 1], [1920, 0, -1920, 1], [0, 0, -1920, 1], [0, 0, 0, 1]]
  const shuttle = ['path', 1, 60, 0, [0, 0, 0, 2], [1920, 0, 0, 2], [1920, 0, 0, 1], [0, 0, 0, 2]]
  const faces = (anim: unknown[]): Array<[string, string | undefined]> => readAnim(anim).map((m) => [m.word, m.face])
  const cases: Array<[unknown[], Array<[string, string | undefined]>, string]> = [
    [[car, ['face', 'path']], [['path', 'path']], 'right after its path'],
    [[car, ['face', 'upright']], [['path', 'upright']], 'upright'],
    [[['face', 'path'], car], [['path', undefined]], 'first: ignored'],
    [[TURN, ['face', 'path']], [['turn', undefined]], 'after a motion that is not a path'],
    [[car, 'junk', ['face', 'path']], [['path', undefined]], 'after an ignored entry'],
    [[car, ['face', 'upright'], ['face', 'path']], [['path', 'upright']], 'after another face entry'],
    [[car, ['face', 'Upright']], [['path', undefined]], 'the names are exact'],
    [[car, ['face', 'level']], [['path', undefined]], 'a name not defined here'],
    [[car, ['face']], [['path', undefined]], 'no mode'],
    [[car, ['face', 'path', 1]], [['path', undefined]], 'an element too many'],
    [[TURN, TURN, TURN, car, ['face', 'path']], [['turn', undefined], ['turn', undefined], ['turn', undefined], ['path', undefined]], 'past the fourth entry'],
    [[car, ['face', '']], [['path', undefined]], 'an empty name'],
    [[car, ['face', 1]], [['path', undefined]], 'a number for a name'],
  ]
  for (const [given, want, why] of cases) it(why, () => expect(faces(given)).toEqual(want))

  it('a face entry is no motion of its own, counts as one of the four, and alone moves nothing', () => {
    expect(readAnim([shuttle, ['face', 'path'], TURN])).toHaveLength(2)
    expect(readAnim([TURN, TURN, shuttle, ['face', 'path'], TURN])).toHaveLength(3)
    expect(readAnim([['face', 'path']])).toEqual([])
  })

  it('readPathFace takes only the two exact entries', () => {
    expect(readPathFace(['face', 'path'])).toBe('path')
    expect(readPathFace(['face', 'upright'])).toBe('upright')
    for (const bad of [['face', 'Path'], ['face'], ['face', 'path', 0], 'face', null, ['turn', 'path']]) expect(readPathFace(bad)).toBeNull()
  })
})

describe('a car on a square path faces forward on each leg', () => {
  for (const mode of ['path', 'upright'] as const) {
    it(`"${mode}": mid-leg, its front points along the leg and its top stays up`, () => {
      LEGS.forEach((dir, leg) => {
        const { front, top } = facing([SQUARE, ['face', mode]], (leg + 0.5) / 4)
        near(front, dir)
        near(top, [0, 1, 0])
      })
    })
  }

  it('still travels the same square: the turn is about its own origin, the path moves the origin', () => {
    near(point(matrixAt([SQUARE, ['face', 'path']], [0.375]), [0, 0, 0]), point(matrixAt([SQUARE], [0.375]), [0, 0, 0]))
  })

  it('turns through each corner eased over the half second around it, halfway at the point itself, never a jump', () => {
    const anim = [SQUARE, ['face', 'path']]
    near(facing(anim, 0.25).front, [Math.SQRT1_2, 0, Math.SQRT1_2])
    const q = (PATH_TURN_SECONDS / 2) / 60
    near(facing(anim, 0.25 - q - 1e-6).front, [1, 0, 0], 3)
    near(facing(anim, 0.25 + q + 1e-6).front, [0, 0, 1], 3)
    let last = facing(anim, 0).front
    for (let k = 1; k <= 4000; k++) {
      const f = facing(anim, (k % 4000) / 4000).front
      expect(angle(f, last)).toBeLessThan(0.1)
      last = f
    }
  })

  it('at the loop\'s seam (u = 0, from -Z onto +X) it is halfway too, and the same either side of it', () => {
    const anim = [SQUARE, ['face', 'path']]
    near(facing(anim, 0).front, [Math.SQRT1_2, 0, -Math.SQRT1_2])
    expect(angle(facing(anim, 1 - 1e-9).front, facing(anim, 1e-9).front)).toBeLessThan(1e-6)
  })

  it('run backward, it faces the way it now goes: each leg the other way', () => {
    const back = ['path', -1, 60, 0, [1200, 0, 0, 1], [1200, 0, 1200, 1], [0, 0, 1200, 1], [0, 0, 0, 1]]
    LEGS.forEach((dir, leg) => near(facing([back, ['face', 'path']], (leg + 0.5) / 4).front, [-dir[0], -dir[1], -dir[2]]))
  })

  it('held at a phase (paused, scrubbed), it holds its turn: the pose is the phase\'s alone', () => {
    expect(matrixAt([SQUARE, ['face', 'upright']], [0.6])).toEqual(matrixAt([SQUARE, ['face', 'upright']], [0.6]))
  })

  it('a corner next to a short leg turns within half that leg', () => {
    // A 0.4 s leg: the corners at both its ends share it. Mid short leg it already faces +Z fully.
    near(facing([['path', 1, 4, 0, [1200, 0, 0, 9], [1200, 0, 1200, 1]], ['face', 'upright']], 0.95).front, [0, 0, 1])
  })
})

describe('UPRIGHT keeps yaw only; "path" tilts with the leg', () => {
  const RAMP = ['path', 1, 20, 0, [1200, 600, 0, 1], [0, 0, 0, 1]]

  it('upright on a slope: top stays +Y, front level along the slope\'s run', () => {
    const { front, top } = facing([RAMP, ['face', 'upright']], 0.25)
    near(top, [0, 1, 0])
    near(front, [1, 0, 0])
  })

  it('path on the same slope: the front points up the slope, the top tilts back', () => {
    const { front, top } = facing([RAMP, ['face', 'path']], 0.25)
    const n = Math.hypot(1200, 600)
    near(front, [1200 / n, 600 / n, 0])
    expect(top[0] * front[0] + top[1] * front[1] + top[2] * front[2]).toBeCloseTo(0, 9)
    expect(top[1]).toBeGreaterThan(0.79)
    expect(top[0]).toBeLessThan(0)
  })
})

describe('a leg straight up or down, and rests', () => {
  const CLIMB = ['path', 1, 30, 0, [1200, 0, 0, 1], [1200, 1200, 0, 1], [1200, 1200, 1200, 1], [0, 0, 0, 1]]

  it('upright keeps the heading it had on the leg before', () => {
    const { front, top } = facing([CLIMB, ['face', 'upright']], 0.375)
    near(front, [1, 0, 0])
    near(top, [0, 1, 0])
  })

  it('upright, run backward, keeps the heading of the leg before in its own travel', () => {
    const back = ['path', -1, 30, 0, [1200, 0, 0, 1], [1200, 1200, 0, 1], [1200, 1200, 1200, 1], [0, 0, 0, 1]]
    near(facing([back, ['face', 'upright']], 0.375).front, [0, 0, -1])
  })

  it('path points its nose up, with its top toward +Z', () => {
    const { front, top } = facing([CLIMB, ['face', 'path']], 0.375)
    near(front, [0, 1, 0])
    near(top, [0, 0, 1])
  })

  it('a path that only climbs and falls stays unturned upright: it has no heading to keep', () => {
    const lift = ['path', 1, 10, 0, [0, 1200, 0, 1], [0, 0, 0, 1]]
    const p = motionPose(readAnim([lift, ['face', 'upright']])[0], 0.25, newPose())
    expect(p.full).toBeFalsy()
    near(facing([lift, ['face', 'upright']], 0.25).front, [0, 0, -1])
  })

  it('a path of rests alone has no heading, so its face entry turns nothing', () => {
    const still = ['path', 1, 10, 0, [0, 0, 0, 1], [0, 0, 0, 1]]
    for (const mode of ['path', 'upright'] as const) {
      expect(motionPose(readAnim([still, ['face', mode]])[0], 0.3, newPose()).full).toBeFalsy()
    }
  })

  it('a rest keeps the heading it arrived with', () => {
    const rest = ['path', 1, 30, 0, [1200, 0, 0, 1], [1200, 0, 0, 1], [0, 0, 0, 1]]
    near(facing([rest, ['face', 'path']], 0.5).front, [1, 0, 0])
  })
})

describe('a half turn is a tie for the shorter way, so it turns left as it travels', () => {
  const SHUTTLE = ['path', 1, 60, 0, [600, 0, 0, 1], [0, 0, 0, 1]]
  const window = (anim: unknown[], from: number, to: number): { front: V; top: V }[] => {
    const out: { front: V; top: V }[] = []
    for (let k = 0; k <= 20; k++) out.push(facing(anim, from + ((to - from) * k) / 20))
    return out
  }
  const q = 0.25 / 60
  for (const mode of ['path', 'upright'] as const) {
    it(`"${mode}": through the corner the front swings by -Z (its left), never by +Z, and the top stays up`, () => {
      const w = window([SHUTTLE, ['face', mode]], 0.5 - q, 0.5 + q)
      near(w[0].front, [1, 0, 0], 9)
      near(w[20].front, [-1, 0, 0], 9)
      for (const f of w) { expect(f.front[2]).toBeLessThanOrEqual(1e-12); near(f.top, [0, 1, 0], 9) }
    })
  }
  it('run backward it still turns left as it goes', () => {
    const back = ['path', -1, 60, 0, [600, 0, 0, 1], [0, 0, 0, 1]]
    const w = window([back, ['face', 'upright']], 0.5 + q, 0.5 - q)
    near(w[0].front, [1, 0, 0], 9)
    near(w[20].front, [-1, 0, 0], 9)
    for (const f of w) expect(f.front[2]).toBeLessThanOrEqual(1e-12)
  })
  it('legs only nearly opposite are no tie: the shorter way, here by +Z, not the left', () => {
    const near180 = ['path', 1, 60, 0, [600, 0, 0, 1], [1, 0, 1, 1], [0, 0, 0, 1]]
    expect(facing([near180, ['face', 'upright']], 1 / 3).front[2]).toBeGreaterThan(0.99)
  })
})

describe('composed with other motions', () => {
  it('an inner motion turns with it: a slide along the object\'s own X goes sideways to its travel', () => {
    const m = matrixAt([['slide', 'x', 120, 1, 4, 0], SQUARE, ['face', 'upright']], [0.25, 0.375])
    const plain = point(matrixAt([SQUARE], [0.375]), [0, 0, 0])
    const at = point(m, [0, 0, 0])
    near([at[0] - plain[0], at[1] - plain[1], at[2] - plain[2]], [-1, 0, 0])
  })

  it('an outer turn turns the whole path, facing and all', () => {
    near(facing([SQUARE, ['face', 'path'], ['turn', 'y', 1, 4, 0]], [0.125, 0.25]).front, [0, 0, -1])
  })
})

describe('old objects and old poses play exactly as before', () => {
  it('a path with no face entry: no turn at any phase, and no face read', () => {
    for (const u of [0, 0.1, 0.25, 0.5, 0.99]) {
      const p = motionPose(readAnim([SQUARE])[0], u, newPose())
      expect(p).toEqual({ axis: -1, angle: 0, t: p.t })
      expect(p.axis).toBe(-1)
      const m = matrixAt([SQUARE], [u])
      expect([m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]]).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1])
    }
    expect(readAnim([SQUARE])[0].face).toBeUndefined()
    expect(writeEntries(readAnim([SQUARE])[0])).toEqual([SQUARE])
  })

  it('a pose object reused from a facing path to a plain one drops the turn', () => {
    const p = newPose()
    motionPose(readAnim([SQUARE, ['face', 'path']])[0], 0.125, p)
    expect(p.full).toBe(true)
    motionPose(readAnim([SQUARE])[0], 0.125, p)
    expect(p.full).toBe(false)
    motionPose(readMotion(TURN) as Motion, 0.25, p)
    expect(p.full).toBe(false)
  })

  it('a pose made by hand without `full` or `r` composes as before, and a facing path fills `r` in', () => {
    const hand: MotionPose = { axis: 1, angle: Math.PI / 2, t: [120, 0, 0] }
    const out = new Array<number>(16)
    composeRender([hand], 1, out)
    near(point(out, [1, 0, 0]), [1, 0, -1])
    const bare: MotionPose = { axis: -1, angle: 0, t: [0, 0, 0] }
    motionPose(readAnim([SQUARE, ['face', 'path']])[0], 0.125, bare)
    expect(bare.full).toBe(true)
    expect(bare.r).toHaveLength(9)
  })

  it('the turn is cached per motion object: an edited copy is worked out afresh', () => {
    const m = readAnim([SQUARE, ['face', 'path']])[0]
    near(facing([SQUARE, ['face', 'path']], 0.125).front, [1, 0, 0])
    const p = motionPose({ ...m, c: -1 }, 0.125, newPose())
    const r = p.r as number[]
    near([-r[2], -r[5], -r[8]], [-1, 0, 0])
  })
})

describe('writing the entry', () => {
  it('is written right after its path, and withAnim keeps it canonically', () => {
    expect(writeEntries(readAnim([SQUARE, ['face', 'upright']])[0])).toEqual([SQUARE, ['face', 'upright']])
    const s: ShardModel = { ...newShard('Car'), vertices: [{ p: [0, 0, 0], c: [1, 1, 1] }] } as ShardModel
    const { shard } = withAnim(s, [['face', 'path'], ['path', 2, 120, 0, [1200, 0, 0, 2], [0, 0, 0, 2]], ['face', 'path']])
    expect(shard.extra?.anim).toEqual([['path', 1, 60, 0, [1200, 0, 0, 1], [0, 0, 0, 1]], ['face', 'path']])
    expect(withAnim(shard, shard.extra?.anim).shard).toBe(shard)
  })

  it('animOf carries the facing from a model\'s extra', () => {
    const s = { ...newShard('Car'), extra: { anim: [SQUARE, ['face', 'upright']] } } as ShardModel
    expect(animOf(s).map((m) => m.face)).toEqual(['upright'])
  })

  it('counts entries: one a motion, one more a facing path', () => {
    expect(entryCount(readAnim([TURN, SQUARE, ['face', 'path']]))).toBe(3)
    expect(entryCount(readAnim([TURN, SQUARE]))).toBe(2)
  })
})

describe('an editor\'s ALIGN TO PATH and UPRIGHT (animEdit)', () => {
  const path = (): Motion[] => addPreset([], 'path', 600).list
  const PATH = ['path', 1, 60, 0, [600, 0, 0, 1], [0, 0, 0, 1]]

  it('UPRIGHT does nothing until ALIGN is on', () => {
    const e = toggleUpright(path(), 0)
    expect(rawOf(e.list)).toEqual([PATH])
    expect(e.note).toBeUndefined()
  })

  it('ALIGN writes a face entry after the path; UPRIGHT makes it upright and back', () => {
    let list = toggleAlign(path(), 0).list
    expect(rawOf(list)).toEqual([PATH, ['face', 'path']])
    list = toggleUpright(list, 0).list
    expect(rawOf(list)).toEqual([PATH, ['face', 'upright']])
    expect(rawOf(toggleUpright(list, 0).list)).toEqual([PATH, ['face', 'path']])
    expect(rawOf(listOf(rawOf(list)))).toEqual([PATH, ['face', 'upright']])
  })

  it('turning ALIGN off clears UPRIGHT too, so on again is not upright', () => {
    let list = toggleUpright(toggleAlign(path(), 0).list, 0).list
    list = toggleAlign(list, 0).list
    expect(rawOf(list)).toEqual([PATH])
    expect(list[0].face).toBeUndefined()
    expect(rawOf(toggleAlign(list, 0).list)).toEqual([PATH, ['face', 'path']])
  })

  it('only a path has them', () => {
    const spin = addPreset([], 'spin', 600).list
    expect(rawOf(toggleAlign(spin, 0).list)).toEqual(rawOf(spin))
    expect(rawOf(setFace(spin, 0, true, true).list)).toEqual(rawOf(spin))
  })

  it('the facing takes one of the four entries: refused when full, and it holds back a fourth motion', () => {
    let list = path()
    for (const id of ['spin', 'bob', 'pendulum'] as const) list = addPreset(list, id, 600).list
    expect(list).toHaveLength(MAX_MOTIONS)
    const e = toggleAlign(list, 0)
    expect(rawOf(e.list)).toEqual(rawOf(list))
    expect(e.note).toBe(LIMITS.motions)
    let three = path()
    for (const id of ['spin', 'bob'] as const) three = addPreset(three, id, 600).list
    three = toggleAlign(three, 0).list
    expect(roomFor(three)).toBe(false)
    expect(fullNote(three)).toBe(LIMITS.faceSlot)
    const more = addPreset(three, 'pendulum', 600)
    expect(more.list).toHaveLength(3)
    expect(more.note).toBe(LIMITS.faceSlot)
  })

  it('moving, editing or reversing the path keeps its facing with it; removing it removes both entries', () => {
    let list = addPreset(toggleAlign(path(), 0).list, 'spin', 600).list
    list = moveMotion(list, 0, 1).list
    expect(rawOf(list)).toEqual([rawOf(addPreset([], 'spin', 600).list)[0], PATH, ['face', 'path']])
    list = setPoint(list, 1, 0, 'x', 10).list
    expect(rawOf(list)[2]).toEqual(['face', 'path'])
    expect(reverse(list, 1).list[1].face).toBe('path')
    expect(rawOf(removeMotion(list, 1).list)).toHaveLength(1)
  })
})
