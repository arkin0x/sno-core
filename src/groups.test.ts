import { describe, expect, it } from 'vitest'
import { canonicalGeometryText } from './fingerprint.js'
import {
  GROUP_PLACEHOLDER, adoptStoredGroups, firstCodePoints, groupCheck, groupCounts, groupName, groupsOf, packIndexRuns, readGroups, unpackIndexRuns, withGroups, withoutGroups, writeGroups,
  type ShardGroup,
} from './groups.js'
import { fromPayload, normalizeStored, toPayload, type ShardModel } from './shards.js'

// DECK-0003 §1.19, ported one to one from decks/sno-reference.py (cyberspace
// master f82ef82): read_groups, group_check and group_counts, every read case
// of its self-test and every check.

/** Appendix A: the tetrahedron, 4 vertices, 4 faces, no placements, check 4c7b7980. */
const APPENDIX_A = {
  v: 2,
  name: 'tetra',
  unit: 0,
  mode: 'solid',
  vertices: [[0, 0, 0], [2, 0, 0], [1, 0, 2], [1, 2, 1]],
  colors: [238, 235, 239, 225],
  faces: [[0, 1, 2], [0, 3, 1], [1, 3, 2], [0, 2, 3]],
}
const TEST_PUBKEY = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const GLASS = '33331:' + TEST_PUBKEY + ':5e0a3c91d27f4b68'
/** Appendix A: the glass tetrahedron carried in a parent that places it twice. */
const APPENDIX_A_CARRIED = {
  v: 2,
  name: 'two glass tetras',
  unit: 0,
  mode: 'solid',
  vertices: [],
  colors: [],
  faces: [],
  refs: [['a', GLASS]],
  parts: [[0, 0, 0, 0, 0, 0, 0, 0], [0, 360, 0, 0, 0, 90, 0, 0]],
  objects: { [GLASS]: { ...APPENDIX_A, name: 'glass tetra', opacity: 40, constrain: 'off' } },
}

const C = [4, 4, 0, '4c7b7980']
const whole = ['g', [0, -3], [0, -3], []]
const W: Read = ['g', [0, 1, 2, 3], [0, 1, 2, 3], []]
const ABSENT = Symbol('absent')
type Read = [name: string, vertices: number[], faces: number[], parts: number[]]

/** [given, read as (names as a reader shows them), why]. */
const CASES: Array<[unknown, Read[], string]> = [
  [ABSENT, [], 'absent: no groups'],
  [[C, ['apex', [3], [], []]], [['apex', [3], [], []]], 'one group, one vertex'],
  [[C, ['base', [0, -2], [0], []], ['sides', [], [1, -2], []]], [['base', [0, 1, 2], [0], []], ['sides', [], [1, 2, 3], []]], 'runs: [0, -2] is 0 to 2'],
  [[C, ['g', [0, 2, -1], [], []]], [['g', [0, 2, 3], [], []]], 'an index, then a run from the next one'],
  [[C, ['g', [0, -1, -1], [], []]], [['g', [0, 1, 2], [], []]], 'two runs in a row count on: not canonical, read'],
  [[C, ['g', [0, -2, 3], [], []]], [['g', [0, 1, 2, 3], [], []]], 'a run, then the next index: not canonical, read'],
  [[C, ['g', [0, 1], [], []]], [['g', [0, 1], [], []]], 'consecutive indices written out: not canonical, read'],
  [[C, ['a', [0], [], []], ['a', [1], [], []]], [['a', [0], [], []], ['a', [1], [], []]], 'two groups may share a name'],
  [[C, ['', [0], [], []]], [['', [0], [], []]], 'a blank name is read; the reader names it'],
  [[C, ['x'.repeat(70), [0], [], []]], [['x'.repeat(64), [0], [], []]], 'a name past 64 characters is cut'],
  [[C, ['x'.repeat(63) + '\u{1F332}y', [0], [], []]], [['x'.repeat(63) + '\u{1F332}', [0], [], []]], 'an astral character at 64 is kept whole'],
  [[C, ['\u{1F332} tree', [0], [], []]], [['\u{1F332} tree', [0], [], []]], 'an astral name'],
  [[C, ['a\nb', [0], [], []]], [['a b', [0], [], []]], 'a C0 control shows as a space'],
  [[C, ['a\u007fb', [0], [], []]], [['a b', [0], [], []]], 'U+007F shows as a space'],
  [[C, ['a\u0085b', [0], [], []]], [['a b', [0], [], []]], 'a C1 control shows as a space'],
  [[C, ['a\u202eb', [0], [], []]], [['ab', [0], [], []]], 'a bidirectional override is left out'],
  [[C, ['a\ud800b', [0], [], []]], [['a\ufffdb', [0], [], []]], 'a lone surrogate shows as U+FFFD'],
  [[C, ['g', [0, -3], [0, -3], []]], [W], 'the whole object'],
  [[[...C, 'later'], ['g', [0], [], []]], [['g', [0], [], []]], 'a fifth element of the counts is ignored'],
  [[C, ...Array(16).fill(whole)], Array(16).fill(W), 'sixteen whole-object groups: 128 members, the cap of 16 x 8'],
  [[C, ...Array(17).fill(whole), ['h', [0], [], []]], Array(16).fill(W), 'the seventeenth passes the cap: it and every group after it ignored'],
  [[C], [], 'the counts and no group'],
  [[], [], 'empty'],
  [[[4, 4, 0], ['g', [0], [], []]], [], 'three elements in the counts: no check, no groups'],
  [[[4, 4, 0, '00000000'], ['g', [0], [], []]], [], 'a check that does not match: no groups'],
  [[[4, 4, 0, '4C7B7980'], ['g', [0], [], []]], [], 'a check in upper case'],
  [[[4, 4, 0, 4], ['g', [0], [], []]], [], 'a check that is not a string'],
  [[[4, 5, 0, '4c7b7980'], ['g', [0], [], []]], [], 'counts that do not match: no groups at all'],
  [[[5, 4, 0, '4c7b7980'], ['g', [0], [], []]], [], 'a vertex count that does not match'],
  [[[4, 4, false, '4c7b7980'], ['g', [0], [], []]], [], 'a boolean count'],
  // The reference's 0.0: JavaScript has one number type, and JSON.parse reads
  // 0.0 as 0, which §1.19 lets a reader read as 0. A count that is not whole
  // is the case a JavaScript reader can see.
  [[[4, 4, 0.5, '4c7b7980'], ['g', [0], [], []]], [], 'a count that is not a whole number'],
  [[['g', [0], [], []]], [], 'no counts'],
  [[C, ['g', [0, -4], [], []]], [], 'a run past the end: that group ignored'],
  [[C, ['g', [0, -1000000000], [], []]], [], 'a huge run, ignored before it is expanded'],
  [[C, ['g', [4], [], []]], [], 'an index past the end'],
  [[C, ['g', [], [4], []]], [], 'a face past the end'],
  [[C, ['g', [], [], [0]]], [], 'a placement in an object with none'],
  [[C, ['g', [2, 1], [], []]], [], 'not ascending'],
  [[C, ['g', [1, 1], [], []]], [], 'a repeat'],
  [[C, ['g', [2, -1, 3], [], []]], [], 'a run then the index it already holds'],
  [[C, ['g', [-1], [], []]], [], 'a run with nothing before it'],
  [[C, ['g', [], [], []]], [], 'a group that holds nothing'],
  // As above: the reference's 0.0 index is 0 here; 0.5 is the float a JavaScript reader sees.
  [[C, ['g', [0.5], [], []]], [], 'an index that is not a whole number'],
  [[C, ['g', [true], [], []]], [], 'a boolean index'],
  [[C, ['g', ['0'], [], []]], [], 'a string index'],
  [[C, ['g', [0], []]], [], 'three elements'],
  [[C, ['g', [0], [], [], []]], [['g', [0], [], []]], 'a fifth element is ignored'],
  [[C, ['g', [0], [], [], { later: 1 }]], [['g', [0], [], []]], 'a fifth element of another shape is ignored'],
  [[C, [1, [0], [], []]], [], 'a name that is not a string'],
  [[C, ['g', 0, [], []]], [], 'a list that is not an array'],
  [[C, ['g', null, [], []]], [], 'a null list'],
  [[C, { name: 'g', vertices: [0] }], [], 'an object, not an array'],
  [[C, 'g', ['h', [1], [], []]], [['h', [1], [], []]], 'a malformed entry is ignored, the rest read'],
  [{ g: [0] }, [], 'an object'],
  ['g', [], 'a string'],
  [null, [], 'null'],
]

const withField = (base: Record<string, unknown>, given: unknown): Record<string, unknown> => (given === ABSENT ? { ...base } : { ...base, groups: given })
const shown = (groups: ShardGroup[]): Read[] => groups.map((g) => [groupName(g.name), g.vertices, g.faces, g.parts])
const model = (payload: unknown): ShardModel => {
  const m = fromPayload(payload, 'x')
  if (!m) throw new Error('refused')
  return m
}

describe('groups: the reference vectors (DECK-0003 §1.19)', () => {
  it('ports every read case of sno-reference.py', () => {
    expect(CASES).toHaveLength(56)
  })

  for (const [given, want, why] of CASES) {
    it(why, () => {
      const payload = withField(APPENDIX_A, given)
      // Rule 22: never a reason to refuse.
      const m = model(payload)
      expect(shown(readGroups(payload as typeof APPENDIX_A))).toEqual(want)
      expect(shown(groupsOf(m))).toEqual(want)
      // A known field: never carried as an unknown one.
      expect(m.extra).toBeUndefined()
    })
  }

  it("the tetrahedron's counts are [4, 4, 0, 4c7b7980]", () => {
    expect(groupCounts(model(APPENDIX_A))).toEqual(C)
    expect(groupCheck(APPENDIX_A)).toBe('4c7b7980')
  })

  it('a move and a recolour keep the check; a face turned over or two faces swapped change it', () => {
    const moved = { ...APPENDIX_A, vertices: APPENDIX_A.vertices.map(([x, y, z]) => [x + 1, y, z]), colors: [7, 7, 7, 7] }
    const flipped = { ...APPENDIX_A, faces: [[0, 1, 2], [0, 3, 1], [1, 3, 2], [0, 3, 2]] }
    const shuffled = { ...APPENDIX_A, faces: [[0, 3, 1], [0, 1, 2], [1, 3, 2], [0, 2, 3]] }
    expect(groupCheck(moved)).toBe('4c7b7980')
    expect(groupCheck(flipped)).toBe('42c0d744')
    expect(groupCheck(shuffled)).toBe('3db93ad5')
    for (const p of [moved, flipped, shuffled]) expect(groupCounts(model(p))[3]).toBe(groupCheck(p))
    const stale = { ...shuffled, groups: [C, ['apex', [3], [], []]] }
    expect(readGroups(stale)).toEqual([])
    expect(groupsOf(model(stale))).toEqual([])
  })

  it('the carried parent: counts [0, 0, 2, c12d8905], and a group may hold both placements', () => {
    expect(groupCheck(APPENDIX_A_CARRIED)).toBe('c12d8905')
    expect(groupCounts(model(APPENDIX_A_CARRIED))).toEqual([0, 0, 2, 'c12d8905'])
    const grouped = { ...APPENDIX_A_CARRIED, groups: [[0, 0, 2, 'c12d8905'], ['both', [], [], [0, -1]]] }
    expect(shown(readGroups(grouped))).toEqual([['both', [], [], [0, 1]]])
    expect(shown(groupsOf(model(grouped)))).toEqual([['both', [], [], [0, 1]]])
    // Written back the same.
    expect(toPayload(model(grouped)).groups).toEqual(grouped.groups)
  })

  it('a version 1 payload reads its groups the same way', () => {
    const v1 = { ...APPENDIX_A, v: 1, colors: [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 1]], groups: [C, ['apex', [3], [], []]] }
    expect(shown(readGroups(v1))).toEqual([['apex', [3], [], []]])
    expect(shown(groupsOf(model(v1)))).toEqual([['apex', [3], [], []]])
  })

  it('reads 0.0 and -0 as the integer 0, never a run', () => {
    const parsed = JSON.parse('[[4, 4, 0.0, "4c7b7980"], ["g", [-0, 2.0], [], []]]')
    expect(shown(groupsOf(model({ ...APPENDIX_A, groups: parsed })))).toEqual([['g', [0, 2], [], []]])
  })

  it('what it costs: 49 bytes for one group of one vertex, and the example of §1.19 written back as it is', () => {
    // §1.19 **What it costs**. (The reference prints 83 for the two-group
    // example: 72 for the field, plus the 11 of `,"extent":8` that its
    // validate() adds to the grouped payload and not to the plain one.)
    const apex = { ...APPENDIX_A, groups: [C, ['apex', [3], [], []]] }
    expect(JSON.stringify(apex).length - JSON.stringify(APPENDIX_A).length).toBe(49)
    const grouped = { ...APPENDIX_A, groups: [C, ['base', [0, -2], [0], []], ['apex', [3], [], []]] }
    expect(JSON.stringify(grouped).length - JSON.stringify(APPENDIX_A).length).toBe(72)
    expect(toPayload(model(grouped)).groups).toEqual(grouped.groups)
  })
})

describe('groups: lazy reading', () => {
  it('fromPayload keeps runs and does not check the topology; groupsOf does', () => {
    // A wrong check passes fromPayload (the check is never hashed on a draw
    // path) and is caught the moment an editor asks, and at write.
    const m = model({ ...APPENDIX_A, groups: [[4, 4, 0, '00000000'], ['g', [0, -3], [], []]] })
    expect(m.groupsRead?.groups[0].runs).toEqual([[[0, 3]], [], []])
    expect(m.groups).toBeUndefined()
    expect(groupsOf(m)).toEqual([])
    expect(toPayload(m).groups).toBeUndefined()
  })

  it('20,000 copies of a whole-object group expand nothing and stop at the bound', () => {
    const n = 1000
    const big = {
      v: 2, name: 'cloud', unit: 0, mode: 'points',
      vertices: Array.from({ length: n }, (_, i) => [i % 10, Math.floor(i / 10) % 10, Math.floor(i / 100)]),
      colors: Array(n).fill(1),
      faces: [],
    }
    const counts = [n, 0, 0, groupCheck(big)]
    const copy = ['all', [0, -(n - 1)], [], []]
    const t0 = performance.now()
    const m = model({ ...big, groups: [counts, ...Array(20_000).fill(copy)] })
    const ms = performance.now() - t0
    // 16 × 1,000 members: sixteen copies, each 1,000 members, held as one run apiece.
    expect(m.groupsRead?.groups).toHaveLength(16)
    for (const g of m.groupsRead!.groups) {
      expect(g.runs).toEqual([[[0, n - 1]], [], []])
      expect(g).not.toHaveProperty('vertices')
    }
    expect(ms).toBeLessThan(2000)
    // Expanded only when asked.
    expect(groupsOf(m)).toHaveLength(16)
    expect(groupsOf(m)[0].vertices).toHaveLength(n)
  })

  it('a read group keeps one id across calls', () => {
    const m = model({ ...APPENDIX_A, groups: [C, ['apex', [3], [], []]] })
    expect(groupsOf(m)[0].id).toBe(groupsOf(m)[0].id)
  })
})

describe('groups: writing', () => {
  const read = (groups: unknown): ShardModel => model({ ...APPENDIX_A, groups })

  it('writes canonical runs, exactly four counts, and the trailing elements of a group as read', () => {
    expect(toPayload(read([C, ['g', [0, -1, -1], [1, 2, 3], []]])).groups).toEqual([C, ['g', [0, -2], [1, -2], []]])
    expect(toPayload(read([[...C, 'later'], ['g', [0], [], []]])).groups).toEqual([C, ['g', [0], [], []]])
    expect(toPayload(read([C, ['g', [0], [], [], { later: 1 }, [2]]])).groups).toEqual([C, ['g', [0], [], [], { later: 1 }, [2]]])
  })

  it('keeps a name as read, and writes one the rule forbids as a reader shows it', () => {
    const names = (given: string): unknown => (toPayload(read([C, [given, [0], [], []]])).groups as unknown[][])[1][0]
    expect(names('  north wall ')).toBe('  north wall ')
    expect(names('\u{1F332} tree')).toBe('\u{1F332} tree')
    expect(names('a\u007fb')).toBe('a b')
    expect(names('a\u202eb')).toBe('ab')
    expect(names('a\ud800b')).toBe('a\ufffdb')
    expect(names('x'.repeat(63) + '\u{1F332}y')).toBe('x'.repeat(63) + '\u{1F332}')
    expect(names('')).toBe(GROUP_PLACEHOLDER)
    expect(names('\n\t')).toBe(GROUP_PLACEHOLDER)
    expect(names('\u202e')).toBe(GROUP_PLACEHOLDER)
    // The model keeps it as read.
    expect(groupsOf(read([C, ['a\u007fb', [0], [], []]]))[0].name).toBe('a\u007fb')
  })

  it('round trips: withGroups, toPayload, fromPayload give the same groups in the same order', () => {
    const base = model(APPENDIX_A)
    const groups: ShardGroup[] = [
      { id: '1', name: 'base', vertices: [0, 1, 2], faces: [0], parts: [] },
      { id: '2', name: 'tip', vertices: [3], faces: [1, 2, 3], parts: [], rest: ['note'] },
      { id: '3', name: 'base', vertices: [2, 0], faces: [], parts: [] },
    ]
    const g = withGroups(base, groups)
    const wire = toPayload(g)
    expect(wire.groups).toEqual([C, ['base', [0, -2], [0], []], ['tip', [3], [1, -2], [], 'note'], ['base', [0, 2], [], []]])
    const back = groupsOf(model(JSON.parse(JSON.stringify(wire))))
    expect(back.map(({ id: _id, ...rest }) => rest)).toEqual([
      { name: 'base', vertices: [0, 1, 2], faces: [0], parts: [] },
      { name: 'tip', vertices: [3], faces: [1, 2, 3], parts: [], rest: ['note'] },
      { name: 'base', vertices: [0, 2], faces: [], parts: [] },
    ])
    // And a second trip writes the same bytes.
    expect(JSON.stringify(toPayload(model(JSON.parse(JSON.stringify(wire)))).groups)).toBe(JSON.stringify(wire.groups))
  })

  it('omits the field when there are no groups, and withGroups([]) takes every groups field off', () => {
    expect('groups' in toPayload(model(APPENDIX_A))).toBe(false)
    const g = withGroups(model(APPENDIX_A), [{ id: '1', name: 'a', vertices: [0], faces: [], parts: [] }])
    const none = withGroups(g, [])
    expect(none.groups).toBeUndefined()
    expect(none.groupsAt).toBeUndefined()
    expect(none.groupsRead).toBeUndefined()
    expect('groups' in toPayload(none)).toBe(false)
    expect(withoutGroups(g).groups).toBeUndefined()
    // A group of nothing in range is no group.
    expect(withGroups(model(APPENDIX_A), [{ id: '1', name: 'a', vertices: [9], faces: [], parts: [] }]).groups).toBeUndefined()
  })

  it('writes no more than 16 × (v + f + p) members', () => {
    const all: ShardGroup = { id: '', name: 'g', vertices: [0, 1, 2, 3], faces: [0, 1, 2, 3], parts: [] }
    const g = withGroups(model(APPENDIX_A), Array.from({ length: 17 }, (_, i) => ({ ...all, id: String(i) })))
    expect(g.groups).toHaveLength(17)
    expect(writeGroups(g)).toHaveLength(1 + 16)
  })

  it('packs and unpacks index runs', () => {
    expect(packIndexRuns([5, 6, 7])).toEqual([5, -2])
    expect(packIndexRuns([5, 6])).toEqual([5, -1])
    expect(packIndexRuns([7, 3, 8, 9, 12, 3])).toEqual([3, 7, -2, 12])
    expect(packIndexRuns([])).toEqual([])
    expect(unpackIndexRuns([40, -11], 52)).toEqual([[40, 51]])
    expect(unpackIndexRuns([40, -11], 51)).toBeNull()
    expect(unpackIndexRuns([3, 7, -2, 12], 13)).toEqual([[3, 3], [7, 9], [12, 12]])
  })
})

describe('groups: the stamp', () => {
  const grouped = (): ShardModel => withGroups(model(APPENDIX_A), [{ id: '1', name: 'apex', vertices: [3], faces: [1], parts: [] }])
  const wrote = (s: ShardModel): boolean => toPayload(s).groups !== undefined

  it('withGroups stamps; toPayload writes', () => {
    const g = grouped()
    expect(g.groupsAt).toEqual(C)
    expect(wrote(g)).toBe(true)
  })

  it('a spread copy with a vertex added writes no groups, and groupsOf hands back none', () => {
    const g = grouped()
    const more: ShardModel = { ...g, vertices: [...g.vertices, { p: [5, 5, 5], c: [1, 1, 1] }] }
    expect(wrote(more)).toBe(false)
    expect(groupsOf(more)).toEqual([])
  })

  it('a spread copy with its faces reordered, every length kept, writes no groups', () => {
    const g = grouped()
    expect(wrote({ ...g, faces: [g.faces[1], g.faces[0], g.faces[2], g.faces[3]] })).toBe(false)
  })

  it('a spread copy that only moves and paints keeps its groups', () => {
    const g = grouped()
    const moved: ShardModel = { ...g, vertices: g.vertices.map((v) => ({ ...v, p: [v.p[0] + 3, v.p[1], v.p[2]] as [number, number, number], c: [0, 0, 1] as [number, number, number] })) }
    expect(toPayload(moved).groups).toEqual([C, ['apex', [3], [1], []]])
  })

  it('a read model spread with new faces writes no groups either', () => {
    const m = model({ ...APPENDIX_A, groups: [C, ['apex', [3], [], []]] })
    expect(wrote(m)).toBe(true)
    expect(wrote({ ...m, faces: [...m.faces].reverse() })).toBe(false)
    expect(wrote({ ...m, faces: m.faces.slice(1) })).toBe(false)
  })

  it('withGroups after the change makes them true again', () => {
    const g = grouped()
    const more: ShardModel = { ...g, vertices: [...g.vertices, { p: [5, 5, 5], c: [1, 1, 1] }] }
    const again = withGroups(more, g.groups!)
    expect(toPayload(again).groups).toEqual([[5, 4, 0, '4c7b7980'], ['apex', [3], [1], []]])
  })
})

describe('groups: stored models', () => {
  const stored = (over: Partial<ShardModel> & Record<string, unknown>): ShardModel => ({ ...model(APPENDIX_A), ...over })

  it('never trusts groups without a stamp: normalizeStored leaves them unwritten', () => {
    const s = normalizeStored(stored({ groups: [{ id: 'a', name: 'apex', vertices: [3], faces: [], parts: [] }] }))
    expect(s.groupsAt).toBeUndefined()
    expect(groupsOf(s)).toEqual([])
    expect(toPayload(s).groups).toBeUndefined()
    // Even after the faces were reordered under them, nothing stamps them by accident.
    const moved = normalizeStored({ ...s, faces: [s.faces[1], s.faces[0], s.faces[2], s.faces[3]] })
    expect(toPayload(moved).groups).toBeUndefined()
  })

  it('adoptStoredGroups stamps an editor\'s own pre-0.1.35 groups once, and drops what is out of range', () => {
    const s = adoptStoredGroups(stored({ groups: [
      { id: 'a', name: 'apex', vertices: [3, 9, 3], faces: [], parts: [] },
      { id: 'b', name: 'gone', vertices: [7], faces: [], parts: [] },
      { id: 'a', name: 'twin', vertices: [0], faces: [], parts: [] },
      null as unknown as ShardGroup,
    ] }))
    expect(s.groups?.map((g) => [g.name, g.vertices])).toEqual([['apex', [3]], ['twin', [0]]])
    expect(new Set(s.groups?.map((g) => g.id)).size).toBe(2)
    expect(s.groupsAt).toEqual(C)
    expect(toPayload(s).groups).toEqual([C, ['apex', [3], [], []], ['twin', [0], [], []]])
    // A stamp already there is kept, stale or not.
    expect(adoptStoredGroups({ ...s, groupsAt: [4, 4, 0, '00000000'] }).groupsAt).toEqual([4, 4, 0, '00000000'])
  })

  it('an empty expanded list wins over read groups: deleting every group never brings them back', () => {
    const m = model({ ...APPENDIX_A, groups: [C, ['apex', [3], [], []]] })
    const cleared: ShardModel = { ...m, groups: [] }
    expect(groupsOf(cleared)).toEqual([])
    expect(toPayload(cleared).groups).toBeUndefined()
    const stored = normalizeStored(cleared)
    expect(stored.groupsRead).toBeUndefined()
    expect(toPayload(stored).groups).toBeUndefined()
  })

  it('leaves a stale stamp stale', () => {
    const s = normalizeStored(stored({ groups: [{ id: 'a', name: 'apex', vertices: [3], faces: [], parts: [] }], groupsAt: [4, 4, 0, '00000000'] }))
    expect(s.groupsAt).toEqual([4, 4, 0, '00000000'])
    expect(toPayload(s).groups).toBeUndefined()
  })

  it('lifts groups an older version carried in extra, read against the stored lists', () => {
    const s = normalizeStored(stored({ extra: { groups: [C, ['apex', [3], [], []]], later: 1 } }))
    expect(s.extra).toEqual({ later: 1 })
    expect(shown(groupsOf(s))).toEqual([['apex', [3], [], []]])
    const stale = normalizeStored(stored({ extra: { groups: [[4, 4, 0, '00000000'], ['apex', [3], [], []]] } }))
    expect(groupsOf(stale)).toEqual([])
  })

  it('drops a groupsRead that is not well formed', () => {
    const s = normalizeStored(stored({ groupsRead: { counts: C, groups: [{ id: 'x', name: 'g', runs: [[[0, 9]], [], []] }] } as never }))
    expect(s.groupsRead).toBeUndefined()
    const empty = normalizeStored(stored({ groupsRead: { counts: C, groups: [{ id: 'x', name: 'g', runs: [[], [], []] }] } as never }))
    expect(empty.groupsRead).toBeUndefined()
    const ok = normalizeStored(model({ ...APPENDIX_A, groups: [C, ['apex', [3], [], []]] }))
    expect(ok.groupsRead?.groups).toHaveLength(1)
  })
})

describe('groups: indices out of range', () => {
  it('a group with an index past its list is dropped whole, never trimmed', () => {
    const g = withGroups(model(APPENDIX_A), [{ id: '1', name: 'a', vertices: [2], faces: [], parts: [] }])
    const bad: ShardModel = { ...g, groups: [{ id: '1', name: 'a', vertices: [2, 99], faces: [], parts: [] }, { id: '2', name: 'b', vertices: [1], faces: [], parts: [] }] }
    expect(groupsOf(bad).map((x) => x.name)).toEqual(['b'])
    expect(toPayload(bad).groups).toEqual([C, ['b', [1], [], []]])
  })

  it('placements count as written: none without refs', () => {
    const m = model(APPENDIX_A)
    const parts = [{ ref: 0, at: [0, 0, 0] as [number, number, number], turn: [0, 0, 0] as [number, number, number], step: 0 }]
    const noRefs = withGroups({ ...m, parts }, [{ id: '1', name: 'p', vertices: [], faces: [], parts: [0] }])
    expect(noRefs.groups).toBeUndefined()
    const withRefs = withGroups({ ...m, refs: [['a', GLASS]], parts }, [{ id: '1', name: 'p', vertices: [0], faces: [], parts: [0] }])
    const wire = toPayload(withRefs)
    expect(wire.groups).toEqual([[4, 4, 1, groupCheck(wire as never)], ['p', [0], [], [0]]])
    expect(shown(groupsOf(model(JSON.parse(JSON.stringify(wire)))))).toEqual([['p', [0], [], [0]]])
  })
})

describe('groups and the rest of the format', () => {
  it('never change the canonical geometry text', () => {
    const plain = model(APPENDIX_A)
    const grouped = model({ ...APPENDIX_A, groups: [C, ['base', [0, -2], [0], []]] })
    expect(canonicalGeometryText(grouped)).toBe(canonicalGeometryText(plain))
  })

  it('an object name is cut at 64 code points, never through an emoji', () => {
    const m = model({ ...APPENDIX_A, name: 'x'.repeat(63) + '\u{1F332}y' })
    expect(m.name).toBe('x'.repeat(63) + '\u{1F332}')
    expect(firstCodePoints('a\ud800b', 2)).toBe('a\ud800')
    expect(firstCodePoints('ab', 64)).toBe('ab')
  })
})
