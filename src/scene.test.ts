import { describe, expect, it } from 'vitest'
import { Fetched, Locked, MAX_PART_DEPTH, placedBounds, refKey, resolveParts, type FetchRef } from './parts.js'
import { assembleScene, resolveScene } from './scene.js'
import { drawnOpacity, flatten, fromPayload, type Ref, type ShardModel } from './shards.js'

// DECK-0003 §1.10: one object placing others, drawn as one scene.

const PK = 'ab'.repeat(32)
// The pubkey of the secret key 1, which the spec's own examples use.
const KEY1 = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const addr = (d: string, pk = PK): Ref => ['a', `33331:${pk}:${d}`]

/** A payload in wire coordinates, one vertex unless told otherwise. */
const payload = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  v: 2, name: 't', unit: 0, extent: 8, mode: 'solid', vertices: [[1, 0, 0]], colors: [229], faces: [], ...over,
})
const read = (over: Record<string, unknown> = {}, author?: string): ShardModel => {
  const s = fromPayload(payload(over), 't')
  if (!s) throw new Error('refused')
  return author ? { ...s, author } : s
}

/** A column-major 4x4 applied to a point, rounded so -0 and float dust compare. */
const apply = (m: readonly number[], p: readonly number[]): number[] =>
  [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]).map((n) => Math.round(n * 1e9) / 1e9 + 0)

/** Every vertex of a node's model where the scene stands it, in the frame renderers draw in. */
const placedVertices = (model: ShardModel, matrix: readonly number[]): number[][] => {
  const { positions } = flatten(model)
  const out: number[][] = []
  for (let i = 0; i < positions.length; i += 3) out.push(apply(matrix, [positions[i], positions[i + 1], positions[i + 2]]))
  return out
}

/**
 * A wire position (whole units) as the renderer's frame has it: the same
 * numbers, since the frame renderers draw in is the published frame of §2
 * (the model frame negates Z, and toRender negates it back).
 */
const wire = (x: number, y: number, z: number): number[] => [x, y, z]

/** A fetch answering from `relay` by `d`, counting what it is asked. */
const relayOf = (relay: Record<string, unknown> = {}): { fetch: FetchRef; asked: string[] } => {
  const asked: string[] = []
  const fetch: FetchRef = async (r) => {
    asked.push(refKey(r))
    return relay[r[1].split(':').pop() as string] ?? null
  }
  return { fetch, asked }
}

describe('an object that places nothing', () => {
  it('is one node, the root at rest, counted as itself, and asks nothing', async () => {
    const s = read({ vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], colors: [229, 229, 229], faces: [[0, 1, 2]] })
    const { fetch, asked } = relayOf()
    const scene = await resolveScene(s, fetch)
    expect(scene.nodes).toHaveLength(1)
    expect(scene.nodes[0]).toMatchObject({ model: s, parent: -1, depth: 0, part: null, ref: null })
    expect(scene.nodes[0].matrix).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
    expect(scene.nodes[0].path).toEqual([])
    expect(scene.counts).toEqual({ vertices: 3, faces: 1, placements: 0, drawn: 0, placeholders: 0, locked: 0, cut: 0 })
    expect(scene.bounds).toEqual({ min: [0, 0, 0], max: [1, 1, 0] })
    expect(asked).toEqual([])
  })
})

describe('the spec\'s own examples', () => {
  it('Appendix A, two glass tetras: one carried object placed twice, the second three units along X and a quarter turn about Y', async () => {
    const address = `33331:${KEY1}:5e0a3c91d27f4b68`
    const tetra = {
      v: 2, name: 'glass tetra', unit: 0, mode: 'solid',
      vertices: [[0, 0, 0], [2, 0, 0], [1, 0, 2], [1, 2, 1]],
      colors: [238, 235, 239, 225],
      faces: [[0, 1, 2], [0, 3, 1], [1, 3, 2], [0, 2, 3]],
      opacity: 40, constrain: 'off',
    }
    const root = fromPayload({
      v: 2, name: 'two glass tetras', unit: 0, mode: 'solid',
      vertices: [], colors: [], faces: [],
      refs: [['a', address]],
      parts: [[0, 0, 0, 0, 0, 0, 0, 0], [0, 360, 0, 0, 0, 90, 0, 0]],
      objects: { [address]: tetra },
    }, 'root')!
    expect(root).not.toBeNull()
    const { fetch, asked } = relayOf()
    // As a public object signed by key 1: its table counts under that key.
    const scene = await resolveScene({ ...root, author: KEY1 }, fetch)
    // Drawn from the table, and no relay is asked for the address.
    expect(asked).toEqual([])
    expect(scene.nodes.map((n) => [n.parent, n.depth, n.carried ?? false])).toEqual([[-1, 0, false], [0, 1, true], [0, 1, true]])
    expect(scene.counts).toEqual({ vertices: 8, faces: 8, placements: 2, drawn: 2, placeholders: 0, locked: 0, cut: 0 })
    const [, first, second] = scene.nodes
    // Each keeps its own opacity: forty percent, whatever the parent's.
    expect(drawnOpacity(first.model!)).toBeCloseTo(0.4)
    expect(drawnOpacity(second.model!)).toBeCloseTo(0.4)
    // The first stands at the origin as written.
    expect(placedVertices(first.model!, first.matrix)).toEqual([wire(0, 0, 0), wire(2, 0, 0), wire(1, 0, 2), wire(1, 2, 1)])
    // The second: a quarter turn about Y (right handed, §2: x' = z, z' = -x), then 3 units along X.
    expect(placedVertices(second.model!, second.matrix)).toEqual([wire(3, 0, 0), wire(3, 0, -2), wire(5, 0, -1), wire(4, 2, -1)])
  })

  it('§1.10, the flooded cistern: two carried objects, the water half a unit above the floor, each keeping its own fields', async () => {
    const pk = KEY1
    const floor = `33331:${pk}:a7c2e9f04b1d3e68`
    const water = `33331:${pk}:0d4b8f1e2c97a356`
    const root = fromPayload({
      v: 2, name: 'Flooded cistern', unit: 0, mode: 'solid',
      vertices: [], colors: [], faces: [],
      refs: [['a', floor], ['a', water]],
      parts: [[0, 0, 0, 0, 0, 0, 0, 0], [1, 0, 60, 0, 0, 0, 0, 0]],
      objects: {
        [water]: { v: 2, name: 'Water', unit: 0, mode: 'solid', vertices: [[0, 0, 0], [2, 0, 0], [2, 0, 2], [0, 0, 2]], colors: [239, 239, 239, 239], faces: [[0, 2, 1], [0, 3, 2]], opacity: 40, constrain: 'off' },
        [floor]: { v: 2, name: 'Cistern floor', unit: 0, mode: 'solid', vertices: [[0, 0, 0], [2, 0, 0], [2, 0, 2], [0, 0, 2]], colors: [207, 207, 207, 207], faces: [[0, 2, 1], [0, 3, 2]], constrain: 'all' },
      },
    }, 'root')!
    const { fetch, asked } = relayOf()
    const scene = await resolveScene(root, fetch, { author: pk })
    expect(asked).toEqual([])
    const [, f, w] = scene.nodes
    expect(f.model!.name).toBe('Cistern floor')
    expect(w.model!.name).toBe('Water')
    expect(drawnOpacity(f.model!)).toBe(1)
    expect(drawnOpacity(w.model!)).toBeCloseTo(0.4)
    expect(placedVertices(w.model!, w.matrix)[0]).toEqual([0, 0.5, 0])
    expect(scene.bounds).toEqual({ min: [0, 0, 0], max: [2, 0.5, 2] })
    expect(scene.counts).toMatchObject({ vertices: 8, faces: 4, drawn: 2 })
  })
})

describe('placements nest', () => {
  it('composes each level\'s place, step included, and links each node to the one that places it', async () => {
    const { fetch } = relayOf({
      // A child one unit along X at double scale, itself placing a grandchild one of its units along X.
      child: payload({ name: 'child', refs: [addr('grand')], parts: [[0, 120, 0, 0, 0, 0, 0, 0]] }),
      grand: payload({ name: 'grand', vertices: [[0, 0, 0]] }),
    })
    const root = read({ vertices: [], colors: [], refs: [addr('child')], parts: [[0, 120, 0, 0, 0, 0, 0, 1]] })
    const scene = await resolveScene(root, fetch)
    expect(scene.nodes.map((n) => [n.model?.name, n.parent, n.depth])).toEqual([['t', -1, 0], ['child', 0, 1], ['grand', 1, 2]])
    const grand = scene.nodes[2]
    // 1 unit, then 1 of the child's units, which are 2 of the root's: 3.
    expect(placedVertices(grand.model!, grand.matrix)).toEqual([[3, 0, 0]])
    // `matrix` is the parent's matrix times the node's own `local`.
    expect(apply(grand.matrix, [0, 0, 0])).toEqual(apply(scene.nodes[1].matrix, apply(grand.local, [0, 0, 0])))
    expect(scene.nodes.map((n) => n.path)).toEqual([[], [0], [0, 0]])
  })

  it('counts a part placed many times once per placement', async () => {
    const { fetch, asked } = relayOf({ tile: payload({ vertices: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], colors: [229, 229, 229, 229], faces: [[0, 2, 1], [0, 3, 2]] }) })
    const root = read({ refs: [addr('tile')], parts: [0, 1, 2].map((i) => [0, i * 120, 0, 0, 0, 0, 0, 0]) })
    const scene = await resolveScene(root, fetch)
    expect(asked).toHaveLength(1)
    expect(scene.counts).toEqual({ vertices: 1 + 3 * 4, faces: 3 * 2, placements: 3, drawn: 3, placeholders: 0, locked: 0, cut: 0 })
  })
})

describe('what cannot be drawn is a placeholder, never a rejection', () => {
  it('keeps a node for each missing placement, where it would stand, and the parent draws', async () => {
    const { fetch } = relayOf({ broken: { v: 3 } })
    const root = read({ refs: [addr('gone'), addr('broken')], parts: [[0, 240, 0, 0, 0, 0, 0, 0], [1, 0, 0, 0, 0, 0, 0, 0]] })
    const scene = await resolveScene(root, fetch)
    expect(scene.nodes.map((n) => n.missing)).toEqual([undefined, 'unreachable', 'invalid'])
    expect(scene.nodes[1].model).toBeNull()
    // The placeholder's cube stands at its placement, one of the parent's units.
    expect(apply(scene.nodes[1].matrix, [0, 0, 0])).toEqual([2, 0, 0])
    expect(scene.counts).toEqual({ vertices: 1, faces: 0, placements: 2, drawn: 0, placeholders: 2, locked: 0, cut: 0 })
  })

  it('a loop and a level past the depth bound are nodes too', async () => {
    const relay: Record<string, unknown> = {}
    for (let i = 1; i <= MAX_PART_DEPTH + 1; i++) relay[`l${i}`] = payload({ refs: [addr(`l${i + 1}`), addr('root')], parts: [[0, 0, 0, 0, 0, 0, 0, 0], [1, 0, 0, 0, 0, 0, 0, 0]] })
    const { fetch } = relayOf(relay)
    const root = read({ refs: [addr('l1')], parts: [[0, 0, 0, 0, 0, 0, 0, 0]] })
    const scene = await resolveScene(root, fetch, addr('root'))
    expect(scene.nodes.filter((n) => n.missing === 'deep')).toHaveLength(1)
    expect(scene.nodes.filter((n) => n.missing === 'cycle')).toHaveLength(MAX_PART_DEPTH)
    expect(Math.max(...scene.nodes.map((n) => n.depth))).toBe(MAX_PART_DEPTH + 1)
    // Parents always come before their children.
    scene.nodes.forEach((n, i) => expect(n.parent).toBeLessThan(i))
  })
})

describe('a part found but not opened is locked', () => {
  it('is a placeholder that says so, with what the fetch said, fetched once however often it is placed', async () => {
    const preview = { image: 'https://example.com/thumb.png' }
    const asked: string[] = []
    const fetch: FetchRef = async (r) => {
      asked.push(r[1])
      return r[1].endsWith(':paid') ? new Locked(preview) : payload({ name: 'open' })
    }
    const root = read({ refs: [addr('paid'), addr('open')], parts: [[0, 0, 0, 0, 0, 0, 0, 0], [0, 240, 0, 0, 0, 0, 0, 0], [1, 0, 120, 0, 0, 0, 0, 0]] })
    const placed = await resolveParts(root, fetch)
    expect(placed.map((p) => p.missing)).toEqual(['locked', 'locked', undefined])
    expect(placed[0].locked?.preview).toBe(preview)
    expect(placed[0].model).toBeNull()
    expect(asked).toHaveLength(2)
    const scene = assembleScene(root, placed)
    expect(scene.counts).toEqual({ vertices: 2, faces: 0, placements: 3, drawn: 1, placeholders: 2, locked: 2, cut: 0 })
    expect(scene.nodes[2].locked?.preview).toBe(preview)
    expect(apply(scene.nodes[2].matrix, [0, 0, 0])).toEqual([2, 0, 0])
  })

  it('a Locked with no preview is still locked', async () => {
    const root = read({ refs: [addr('sealed')], parts: [[0, 0, 0, 0, 0, 0, 0, 0]] })
    const placed = await resolveParts(root, async () => new Locked())
    expect(placed[0].missing).toBe('locked')
    expect(placed[0].locked?.preview).toBeUndefined()
  })

  it('a part that opens later is drawn like any other: the fetch answers with its payload instead', async () => {
    let key = false
    const fetch: FetchRef = async () => (key ? payload({ name: 'bought' }) : new Locked())
    const root = read({ refs: [addr('paid')], parts: [[0, 0, 0, 0, 0, 0, 0, 0]] })
    expect((await resolveScene(root, fetch)).counts.locked).toBe(1)
    key = true
    const opened = await resolveScene(root, fetch)
    expect(opened.counts).toMatchObject({ locked: 0, drawn: 1 })
    expect(opened.nodes[1].model?.name).toBe('bought')
  })
})

describe('review of #40', () => {
  it('a stranger\'s absurd step never turns a placeholder, or the bounds, into infinity', async () => {
    const { fetch } = relayOf({ huge: payload({ name: 'huge' }) })
    const root = read({ refs: [addr('gone'), addr('huge')], parts: [[0, 240, 0, 0, 0, 0, 0, 5000], [1, 0, 0, 0, 0, 0, 0, 90]] })
    const scene = await resolveScene(root, fetch)
    expect(scene.nodes.map((n) => n.missing)).toEqual([undefined, 'unreachable', 'scale'])
    for (const n of scene.nodes) expect(n.matrix.every(Number.isFinite)).toBe(true)
    // Each placeholder is one of the root's units, where it stands.
    expect(apply(scene.nodes[1].matrix, [0.5, 0.5, 0.5])).toEqual([2.5, 0.5, 0.5])
    expect(apply(scene.nodes[2].matrix, [0.5, 0, 0])).toEqual([0.5, 0, 0])
    expect(scene.bounds).toEqual({ min: [-0.5, -0.5, -0.5], max: [2.5, 0.5, 0.5] })
    expect(placedBounds(root, await resolveParts(root, fetch))).toEqual(scene.bounds)
  })

  it('a Locked inside a Fetched is locked', async () => {
    const root = read({ refs: [['e', 'cd'.repeat(32)]], parts: [[0, 0, 0, 0, 0, 0, 0, 0]] })
    const placed = await resolveParts(root, async () => new Fetched(new Locked('pic'), PK))
    expect(placed[0].missing).toBe('locked')
    expect(placed[0].locked?.preview).toBe('pic')
  })

  it('a Locked deep beneath a carried object is a node there, with its path', async () => {
    const mid = `33331:${PK}:mid`
    const root = fromPayload({
      v: 2, name: 'r', unit: 0, mode: 'solid', vertices: [], colors: [], faces: [],
      refs: [['a', mid]], parts: [[0, 0, 0, 0, 0, 0, 0, 0]],
      objects: { [mid]: payload({ refs: [addr('open'), addr('paid')], parts: [[0, 0, 0, 0, 0, 0, 0, 0], [1, 0, 0, 0, 0, 0, 0, 0]] }) },
    }, 'r')!
    const scene = await resolveScene(root, async (r) => (r[1].endsWith(':paid') ? new Locked() : payload()), { author: PK })
    const locked = scene.nodes.find((n) => n.missing === 'locked')!
    expect(locked.path).toEqual([0, 1])
    expect(locked.depth).toBe(2)
    expect(scene.counts).toMatchObject({ drawn: 2, locked: 1 })
  })

  it('counts the placeholders a budget leaves as cut', async () => {
    const { fetch } = relayOf({ tile: payload() })
    const root = read({ refs: [addr('tile')], parts: [0, 1, 2, 3].map(() => [0, 0, 0, 0, 0, 0, 0, 0]) })
    const scene = assembleScene(root, await resolveParts(root, fetch, { budget: { left: 2 } }))
    expect(scene.counts).toMatchObject({ drawn: 2, placeholders: 1, cut: 1, placements: 3 })
  })

  it('turns about X by a turn that is not a quarter, as partMatrix does', async () => {
    const { fetch } = relayOf({ rod: payload({ vertices: [[0, 1, 0]] }) })
    const root = read({ vertices: [], colors: [], refs: [addr('rod')], parts: [[0, 0, 0, 0, 30, 0, 0, 0]] })
    const scene = await resolveScene(root, fetch)
    const [x, y, z] = placedVertices(scene.nodes[1].model!, scene.nodes[1].matrix)[0]
    // About +X, right handed: +Y turns toward +Z.
    expect(x).toBe(0)
    expect(y).toBeCloseTo(Math.cos(Math.PI / 6))
    expect(z).toBeCloseTo(Math.sin(Math.PI / 6))
  })
})
